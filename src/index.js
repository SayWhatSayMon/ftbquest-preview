'use strict';
// Index über ein komplettes FTB-Quests-Verzeichnis (config/ftbquests/quests).
// Ziel: Beim Öffnen einer einzelnen Kapiteldatei kommt alles Übrige (Titel aus Lang-Dateien,
// Quests anderer Kapitel für Kapitel-übergreifende Abhängigkeiten) aus dem Cache.
//
// Cache-Stufen:
//  1. Arbeitsspeicher: geparste Zusammenfassungen pro Datei
//  2. Platte (JSON): überlebt VSCode-Neustarts, gültig solange mtime und Größe der Datei gleich bleiben
//  3. Ungespeicherte Editor-Inhalte überlagern den Cache (updateChapterFromText), ohne ihn zu verfälschen

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { parse } = require('./snbt');

const CACHE_VERSION = 1;

// ---------- Hilfsfunktionen ----------

const asArray = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const str = (v) => (typeof v === 'string' ? v : '');

function itemId(v) {
  if (typeof v === 'string') {
    const m = /^(?:\d+x\s+)?([a-z0-9_.-]+:[a-z0-9_./-]+)/i.exec(v.trim());
    return m ? m[1] : '';
  }
  if (isObj(v)) return itemId(v.id);
  return '';
}

function taskItem(tasks) {
  for (const t of asArray(tasks)) if (isObj(t)) { const id = itemId(t.item); if (id) return id; }
  return '';
}

function deps(q) {
  const out = [];
  for (const d of asArray(q.dependencies)) if (typeof d === 'string') out.push(d);
  if (typeof q.dependency === 'string') out.push(q.dependency);
  return out;
}

const prettify = (s) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const prettyItem = (id) => prettify(id.includes(':') ? id.split(':')[1].split('/').pop() : id);

function lineTable(text) {
  const t = [0];
  for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 10) t.push(k + 1);
  return t;
}
function lineOf(tbl, off) {
  let lo = 0, hi = tbl.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tbl[mid] <= off) lo = mid; else hi = mid - 1;
  }
  return lo;
}

// ---------- Zusammenfassungen (das, was gecacht wird) ----------

function summarizeChapter(text) {
  const obj = parse(text);
  if (!isObj(obj)) throw new Error('Wurzelelement ist kein Compound');
  const tbl = lineTable(text);
  const quests = [];
  for (const q of asArray(obj.quests)) {
    if (!isObj(q)) continue;
    quests.push({
      id: str(q.id),
      x: num(q.x), y: num(q.y),
      size: num(q.size, 1),
      shape: str(q.shape),
      title: str(q.title),
      icon: itemId(q.icon) || taskItem(q.tasks),
      deps: deps(q),
      l0: lineOf(tbl, q._s), l1: lineOf(tbl, Math.max(q._s, q._e - 1)),
    });
  }
  const links = [];
  for (const l of asArray(obj.quest_links)) {
    if (!isObj(l)) continue;
    links.push({
      id: str(l.id), linkOf: str(l.linked_quest),
      x: num(l.x), y: num(l.y), size: num(l.size, 1), shape: str(l.shape),
      l0: lineOf(tbl, l._s), l1: lineOf(tbl, Math.max(l._s, l._e - 1)),
    });
  }
  return { id: str(obj.id), title: str(obj.title), icon: itemId(obj.icon), quests, links };
}

// Aus Lang-Dateien interessieren nur Titel (klein halten = schneller Cache)
function summarizeLang(text) {
  const obj = parse(text);
  const out = {};
  if (!isObj(obj)) return out;
  for (const k of Object.keys(obj)) {
    if (/^(?:quest|chapter)\.[^.]+\.title$/.test(k) && typeof obj[k] === 'string') out[k] = obj[k];
  }
  return out;
}

// ---------- Pfade ----------

function findRoot(filePath) {
  let dir = path.dirname(filePath);
  for (let i = 0; i < 6; i++) {
    try {
      if (fs.statSync(path.join(dir, 'chapters')).isDirectory()) return dir;
    } catch { /* weiter nach oben */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function classify(root, abs) {
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return { kind: 'outside', rel };
  if (rel.startsWith('chapters/') && rel.endsWith('.snbt')) return { kind: 'chapter', rel };
  if (rel.startsWith('lang/') && rel.endsWith('.snbt')) return { kind: 'lang', rel };
  return { kind: 'other', rel };
}

async function listLang(root) {
  const out = [];
  const walk = async (dirRel) => {
    let ents = [];
    try { ents = await fsp.readdir(path.join(root, dirRel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = dirRel + '/' + e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.name.endsWith('.snbt')) out.push(r);
    }
  };
  await walk('lang');
  return out;
}

// ---------- Index ----------

class QuestIndex {
  constructor(cacheFile) {
    this.cacheFile = cacheFile;
    this.roots = new Map();
    this.disk = null;
    this._timer = null;
  }

  _loadDisk() {
    if (this.disk) return;
    this.disk = { version: CACHE_VERSION, roots: {} };
    try {
      const j = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (j && j.version === CACHE_VERSION && j.roots) this.disk = j;
    } catch { /* kein/defekter Cache: neu aufbauen */ }
  }

  _state(root) {
    let R = this.roots.get(root);
    if (!R) {
      R = { files: new Map(), lang: new Map(), needsScan: true, questMap: null, langMerged: new Map(), stats: null };
      this.roots.set(root, R);
    }
    return R;
  }

  _scheduleSave() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 1500);
  }

  flush() {
    clearTimeout(this._timer);
    if (!this.disk) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(this.cacheFile, JSON.stringify(this.disk));
    } catch { /* Cache ist nur eine Beschleunigung */ }
  }

  async _loadOne(dmap, mmap, root, rel, stats, fn) {
    const abs = path.join(root, rel);
    let st;
    try { st = await fsp.stat(abs); } catch { mmap.delete(rel); delete dmap[rel]; return; }
    const mem = mmap.get(rel);
    if (mem && mem.m === st.mtimeMs && mem.s === st.size) { stats.cached++; return; }
    const d = dmap[rel];
    if (d && d.m === st.mtimeMs && d.s === st.size) {
      mmap.set(rel, { m: d.m, s: d.s, data: d.data });
      stats.cached++;
      return;
    }
    try {
      const data = fn(await fsp.readFile(abs, 'utf8'));
      mmap.set(rel, { m: st.mtimeMs, s: st.size, data });
      dmap[rel] = { m: st.mtimeMs, s: st.size, data };
      stats.parsed++;
    } catch (e) {
      mmap.set(rel, { m: st.mtimeMs, s: st.size, data: null, error: String(e.message || e) });
      delete dmap[rel];
      stats.errors++;
    }
  }

  // Liest (bzw. prüft) alle Kapitel- und Lang-Dateien. Wiederholte Aufrufe sind billig,
  // solange keine Dateiänderung gemeldet wurde (markStale).
  async ensure(root, force = false) {
    const R = this._state(root);
    if (!R.needsScan && !force) return R.stats;
    this._loadDisk();
    const D = (this.disk.roots[root] = this.disk.roots[root] || { files: {}, lang: {} });
    if (force) { D.files = {}; D.lang = {}; R.files.clear(); R.lang.clear(); }
    const stats = { parsed: 0, cached: 0, errors: 0, chapters: 0 };

    let names = [];
    try { names = (await fsp.readdir(path.join(root, 'chapters'))).filter((n) => n.endsWith('.snbt')); } catch { /* leer */ }
    const chRels = names.map((n) => 'chapters/' + n);
    await Promise.all(chRels.map((rel) => this._loadOne(D.files, R.files, root, rel, stats, summarizeChapter)));
    for (const k of [...R.files.keys()]) if (!chRels.includes(k)) { R.files.delete(k); delete D.files[k]; }

    const lRels = await listLang(root);
    await Promise.all(lRels.map((rel) => this._loadOne(D.lang, R.lang, root, rel, stats, summarizeLang)));
    for (const k of [...R.lang.keys()]) if (!lRels.includes(k)) { R.lang.delete(k); delete D.lang[k]; }

    stats.chapters = chRels.length;
    R.stats = stats;
    R.needsScan = false;
    R.questMap = null;
    R.langMerged.clear();
    this._scheduleSave();
    return stats;
  }

  markStale(root) {
    const R = this.roots.get(root);
    if (R) R.needsScan = true;
  }

  // Ungespeicherten Editor-Inhalt überlagern (wird nie auf Platte gecacht)
  updateChapterFromText(root, rel, text) {
    const R = this._state(root);
    try {
      R.files.set(rel, { m: null, s: null, data: summarizeChapter(text) });
      R.questMap = null;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }

  updateLangFromText(root, rel, text) {
    const R = this._state(root);
    try {
      R.lang.set(rel, { m: null, s: null, data: summarizeLang(text) });
      R.langMerged.clear();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }

  fileError(root, rel) {
    const f = this._state(root).files.get(rel);
    return f && f.error ? f.error : '';
  }

  _lang(R, locale) {
    let m = R.langMerged.get(locale);
    if (m) return m;
    m = {};
    const take = (loc) => {
      for (const [rel, e] of R.lang) {
        if (e.data && (rel === `lang/${loc}.snbt` || rel.startsWith(`lang/${loc}/`))) Object.assign(m, e.data);
      }
    };
    take('en_us');
    if (locale !== 'en_us') take(locale);
    R.langMerged.set(locale, m);
    return m;
  }

  _qmap(R) {
    if (R.questMap) return R.questMap;
    const m = new Map();
    for (const [rel, f] of R.files) {
      if (!f.data) continue;
      for (const q of f.data.quests) m.set(q.id, { rel, q, ch: f.data });
    }
    R.questMap = m;
    return m;
  }

  locate(root, id) {
    const hit = this._qmap(this._state(root)).get(id);
    return hit ? { abs: path.join(root, hit.rel), line: hit.q.l0 } : null;
  }

  // Alles, was die Vorschau für ein Kapitel braucht.
  chapterView(root, rel, locale) {
    const R = this._state(root);
    const f = R.files.get(rel);
    if (!f || !f.data) return null;
    const lang = this._lang(R, locale);
    const qmap = this._qmap(R);
    const ch = f.data;

    const chapterTitle = (c, r) =>
      lang[`chapter.${c.id}.title`] || c.title || prettify(path.posix.basename(r, '.snbt'));
    const questTitle = (q) =>
      lang[`quest.${q.id}.title`] || q.title || (q.icon ? prettyItem(q.icon) : '') || q.id;

    const localIds = new Set([...ch.quests.map((q) => q.id), ...ch.links.map((l) => l.id)]);
    const quests = [];
    const ghosts = [];
    let edges = 0;

    // Platz für Geister (Quests aus anderen Kapiteln): Hindernisse sind alle Quests und Links dieses Kapitels
    const obstacles = [...ch.quests, ...ch.links].map((q) => ({ x: q.x, y: q.y, hw: 0.4 * q.size + 0.2, hh: 0.4 * q.size + 0.2 }));
    const OFFSETS = [[0, -1.1], [0, 1.1], [0, -1.6], [0, 1.6], [-1.2, -1.1], [1.2, -1.1], [-1.2, 1.1], [1.2, 1.1], [0, -2.2], [0, 2.2]];
    const overlaps = (a, b) => Math.abs(a.x - b.x) < a.hw + b.hw && Math.abs(a.y - b.y) < a.hh + b.hh;
    const place = (qx, qy, label) => {
      // Pillenbreite wächst mit dem Text (Näherung bei Standard-Zoom, ca. 56 px pro Feld)
      const hw = (Math.min(label.length * 6, 220) / 2 + 8) / 56, hh = 0.22;
      let box = null;
      for (const [dx, dy] of OFFSETS) {
        box = { x: qx + dx, y: qy + dy, hw: hw + 0.1, hh: hh + 0.1 };
        if (!obstacles.some((o) => overlaps(box, o))) break;
      }
      obstacles.push(box);
      return box;
    };

    for (const q of ch.quests) {
      const depKeys = [];
      for (const d of q.deps) {
        if (localIds.has(d)) { depKeys.push(d); edges++; continue; }
        const key = `g:${q.id}:${d}`;
        const hit = qmap.get(d);
        const label = hit ? `${chapterTitle(hit.ch, hit.rel)} · ${questTitle(hit.q)}` : `unbekannte Quest ${d}`;
        const box = place(q.x, q.y, label);
        ghosts.push({ key, refId: d, missing: !hit, x: box.x, y: box.y, label });
        depKeys.push(key);
        edges++;
      }
      quests.push({
        id: q.id, x: q.x, y: q.y, size: q.size, shape: q.shape,
        title: questTitle(q), icon: q.icon, deps: depKeys, l0: q.l0, l1: q.l1, link: false,
      });
    }
    for (const l of ch.links) {
      const hit = qmap.get(l.linkOf);
      quests.push({
        id: l.id, x: l.x, y: l.y, size: l.size, shape: l.shape,
        title: hit ? questTitle(hit.q) : `Link auf ${l.linkOf}`,
        icon: hit ? hit.q.icon : '', deps: [], l0: l.l0, l1: l.l1, link: true,
      });
    }
    return { chapterTitle: chapterTitle(ch, rel), quests, ghosts, edges, stats: R.stats };
  }
}

module.exports = { QuestIndex, findRoot, classify };
