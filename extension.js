'use strict';
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const { QuestIndex, findRoot, classify } = require('./src/index');

let panel;          // Vorschau-Fenster
let index;          // Index mit Cache
let shown = null;   // { root, rel, abs } = Kapitel, das gerade angezeigt wird
let ready = false;  // Webview hat "ready" gemeldet
let timer;
const watchers = new Map();

const locale = () => vscode.workspace.getConfiguration('ftbqPreview').get('locale', 'en_us');
const post = (msg) => { if (panel && ready) panel.webview.postMessage(msg); };
const message = (text) => post({ type: 'message', text });

function webviewHtml(webview, extUri) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const uri = (f) => webview.asWebviewUri(vscode.Uri.joinPath(extUri, 'media', f));
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<link rel="stylesheet" href="${uri('preview.css')}">
</head><body>
<canvas id="c"></canvas>
<div id="info"></div>
<div id="tools"><button id="fit" title="Alles einpassen (F)">Einpassen</button><button id="zin">+</button><button id="zout">−</button></div>
<div id="banner" hidden></div>
<div id="tip" hidden></div>
<script nonce="${nonce}" src="${uri('preview.js')}"></script>
</body></html>`;
}

// ---------- Anzeige ----------

async function showDocument(doc) {
  if (!panel) return;
  const root = findRoot(doc.fileName);
  if (!root) { shown = null; message('Kein FTB-Quests-Ordner gefunden (erwartet: Ordner mit chapters/).'); return; }
  const c = classify(root, doc.fileName);
  if (c.kind === 'chapter') {
    shown = { root, rel: c.rel, abs: doc.fileName };
    await refresh();
  } else if (!(shown && shown.root === root)) {
    message('Das ist keine Kapitel-Datei (chapters/*.snbt).');
  }
}

async function refresh() {
  if (!panel || !shown) return;
  const { root, rel } = shown;
  const first = !index.roots.has(root) || index.roots.get(root).needsScan;
  if (first) message('Indexiere Quests …');
  await index.ensure(root);
  watch(root);

  // Ungespeicherte Editor-Inhalte über den Cache legen
  let error = '';
  for (const d of vscode.workspace.textDocuments) {
    if (!d.isDirty || d.languageId === 'git-commit') continue;
    const c = classify(root, d.fileName);
    if (c.kind === 'chapter') {
      const r = index.updateChapterFromText(root, c.rel, d.getText());
      if (!r.ok && c.rel === rel) error = r.error;
    } else if (c.kind === 'lang') index.updateLangFromText(root, c.rel, d.getText());
  }
  if (!error) error = index.fileError(root, rel);

  const v = index.chapterView(root, rel, locale());
  if (!v) { message(error ? `SNBT-Fehler: ${error}` : 'Kapitel konnte nicht gelesen werden.'); return; }
  const s = v.stats || { parsed: 0, cached: 0 };
  panel.title = `Quests: ${v.chapterTitle}`;
  post({
    type: 'chapter', fileKey: shown.abs, error, ...v,
    indexInfo: `Index: ${s.chapters} Kapitel (${s.cached} aus Cache, ${s.parsed} neu gelesen)`,
  });
}

function schedule(ms = 150) {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch(console.error), ms);
}

function watch(root) {
  if (watchers.has(root)) return;
  const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*.snbt'));
  const stale = () => { index.markStale(root); schedule(300); };
  w.onDidChange(stale); w.onDidCreate(stale); w.onDidDelete(stale);
  watchers.set(root, w);
}

async function openAt(abs, line) {
  const doc = await vscode.workspace.openTextDocument(abs);
  const visible = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath === doc.uri.fsPath);
  const range = new vscode.Range(line, 0, line, 0);
  await vscode.window.showTextDocument(doc, {
    viewColumn: visible ? visible.viewColumn : vscode.ViewColumn.One,
    selection: range,
  });
  const ed = vscode.window.activeTextEditor;
  if (ed) ed.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

// ---------- Aktivierung ----------

function openPreview(context) {
  const ed = vscode.window.activeTextEditor;
  if (panel) panel.reveal(vscode.ViewColumn.Beside, true);
  else {
    ready = false;
    panel = vscode.window.createWebviewPanel('ftbqPreview', 'Quest-Vorschau', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] });
    panel.webview.html = webviewHtml(panel.webview, context.extensionUri);
    panel.onDidDispose(() => { panel = undefined; shown = null; ready = false; }, null, context.subscriptions);
    panel.webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') {
        ready = true;
        const e = vscode.window.activeTextEditor;
        if (e) await showDocument(e.document);
      } else if (m.type === 'goto' && shown) {
        await openAt(shown.abs, m.line);
      } else if (m.type === 'openQuest' && shown) {
        const loc = index.locate(shown.root, m.id);
        if (loc) await openAt(loc.abs, loc.line);
      }
    }, null, context.subscriptions);
  }
  if (ed && ready) showDocument(ed.document);
}

function activate(context) {
  index = new QuestIndex(path.join(context.globalStorageUri.fsPath, 'index-cache.json'));

  context.subscriptions.push(
    vscode.commands.registerCommand('ftbqPreview.open', () => openPreview(context)),

    vscode.commands.registerCommand('ftbqPreview.reindex', async () => {
      const root = shown ? shown.root : (vscode.window.activeTextEditor && findRoot(vscode.window.activeTextEditor.document.fileName));
      if (!root) { vscode.window.showWarningMessage('Kein FTB-Quests-Ordner gefunden.'); return; }
      const s = await index.ensure(root, true);
      vscode.window.showInformationMessage(`Quest-Index neu aufgebaut: ${s.chapters} Kapitel, ${s.parsed} gelesen, ${s.errors} Fehler.`);
      schedule(0);
    }),

    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!shown || e.document.uri.scheme !== 'file') return;
      const rel = path.relative(shown.root, e.document.fileName);
      if (!rel.startsWith('..')) schedule();
    }),

    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed && ed.document.fileName.endsWith('.snbt')) showDocument(ed.document);
    }),

    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (shown && e.textEditor.document.fileName === shown.abs) {
        post({ type: 'select', line: e.selections[0].active.line });
      }
    }),

    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('ftbqPreview')) schedule(0); }),
    { dispose() { index.flush(); for (const w of watchers.values()) w.dispose(); watchers.clear(); } }
  );
}

function deactivate() { if (index) index.flush(); }

module.exports = { activate, deactivate };
