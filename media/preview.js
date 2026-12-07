/* Vorschau-Canvas: Quests, Abhängigkeitslinien, Pan (Ziehen), Zoom (Mausrad), Klick -> Code */
(function () {
  const vscode = acquireVsCodeApi();
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  const tip = document.getElementById('tip');
  const info = document.getElementById('info');
  const banner = document.getElementById('banner');

  const ACCENT = '#ff9900';
  const QUEST_DIAMETER = 0.8;     // Weltmaß: 1.0 = ein Rasterfeld
  const MIN_K = 8, MAX_K = 260;

  let nodes = [];                 // Quests + Geister
  const byKey = new Map();
  let edges = [];                 // [vonKey, nachKey, kapitelübergreifend]
  let emptyText = 'Öffne eine Kapitel-Datei (chapters/*.snbt) und klicke das Vorschau-Symbol.';
  let view = { k: 56, tx: 0, ty: 0 };   // Bildschirm = Welt * k + t
  let W = 0, H = 0, dpr = 1;
  let hover = null, selected = null, lastFile = null;
  let drag = null, raf = 0;

  // ---------- Hilfen ----------
  const css = (v, fb) => getComputedStyle(document.body).getPropertyValue(v).trim() || fb;
  const hue = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; };
  const itemName = (id) => id.split(':').pop().replace(/[_/]+/g, ' ');
  const toScreen = (x, y) => [x * view.k + view.tx, y * view.k + view.ty];

  function requestDraw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    requestDraw();
  }

  function fit() {
    if (!nodes.length) { view = { k: 56, tx: W / 2, ty: H / 2 }; requestDraw(); return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
      const rx = n.kind === 'ghost' ? 1.3 : QUEST_DIAMETER * n.size / 2;
      const ry = n.kind === 'ghost' ? 0.3 : QUEST_DIAMETER * n.size / 2;
      x0 = Math.min(x0, n.x - rx); x1 = Math.max(x1, n.x + rx);
      y0 = Math.min(y0, n.y - ry); y1 = Math.max(y1, n.y + ry + 0.5);
    }
    const bw = x1 - x0 + 1.5, bh = y1 - y0 + 1.5;
    view.k = Math.max(MIN_K, Math.min(W / bw, H / bh, 90));
    view.tx = W / 2 - ((x0 + x1) / 2) * view.k;
    view.ty = H / 2 - ((y0 + y1) / 2) * view.k;
    requestDraw();
  }

  function zoomAt(px, py, f) {
    const k = Math.max(MIN_K, Math.min(MAX_K, view.k * f));
    const wx = (px - view.tx) / view.k, wy = (py - view.ty) / view.k;
    view.k = k; view.tx = px - wx * k; view.ty = py - wy * k;
    requestDraw();
  }

  // ---------- Zeichnen ----------
  function shapePath(shape, cx, cy, r) {
    ctx.beginPath();
    const poly = (n, rot) => {
      for (let i = 0; i < n; i++) {
        const a = rot + (i * 2 * Math.PI) / n;
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
    };
    switch (shape) {
      case 'square': ctx.rect(cx - r * 0.9, cy - r * 0.9, r * 1.8, r * 1.8); break;
      case 'rsquare': ctx.roundRect(cx - r * 0.9, cy - r * 0.9, r * 1.8, r * 1.8, r * 0.4); break;
      case 'diamond': poly(4, 0); break;
      case 'pentagon': poly(5, -Math.PI / 2); break;
      case 'hexagon': poly(6, 0); break;
      case 'octagon': poly(8, Math.PI / 8); break;
      default: ctx.arc(cx, cy, r, 0, Math.PI * 2);
    }
  }

  const nodeRadius = (n) => (QUEST_DIAMETER * n.size * view.k) / 2;

  // Abstand vom Mittelpunkt bis zum Rand in Richtung (ux,uy); Pillen sind Rechtecke
  function edgeDist(n, ux, uy, pad) {
    if (n.kind !== 'ghost') return nodeRadius(n) + pad;
    return Math.min(n.hw / Math.max(Math.abs(ux), 1e-6), n.hh / Math.max(Math.abs(uy), 1e-6)) + 1;
  }

  function trimmed(a, b, na, nb) {
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    const ra = edgeDist(na, ux, uy, 2), rb = edgeDist(nb, -ux, -uy, 3);
    return [a[0] + ux * ra, a[1] + uy * ra, b[0] - ux * rb, b[1] - uy * rb, ux, uy, d, ra + rb];
  }

  function draw() {
    const bg = css('--vscode-editor-background', '#1e1e1e');
    const fg = css('--vscode-editor-foreground', '#cccccc');
    const panel = css('--vscode-editorWidget-background', '#252526');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Raster-Punkte
    const step = view.k;
    if (step > 14) {
      ctx.fillStyle = fg; ctx.globalAlpha = 0.12;
      const sx = ((view.tx % step) + step) % step, sy = ((view.ty % step) + step) % step;
      for (let x = sx; x < W; x += step) for (let y = sy; y < H; y += step) ctx.fillRect(x - 1, y - 1, 2, 2);
      ctx.globalAlpha = 1;
    }

    if (!nodes.length) {
      ctx.fillStyle = fg; ctx.globalAlpha = 0.6; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(emptyText, W / 2, H / 2); ctx.globalAlpha = 1; return;
    }

    // Geister vermessen (Pillenbreite), damit Kanten am Rand ansetzen
    ctx.font = '11px sans-serif';
    for (const n of nodes) if (n.kind === 'ghost') {
      n.hw = Math.min(ctx.measureText(n.label).width, 220) / 2 + 8; n.hh = 11;
    }

    // Kanten
    for (const [fromKey, toKey, cross] of edges) {
      const a = byKey.get(fromKey), b = byKey.get(toKey);
      if (!a || !b) continue;
      const pa = toScreen(a.x, a.y), pb = toScreen(b.x, b.y);
      const [x0, y0, x1, y1, ux, uy, d, gap] = trimmed(pa, pb, a, b);
      if (d <= gap) continue;
      const hot = hover === fromKey || hover === toKey || selected === fromKey || selected === toKey;
      ctx.strokeStyle = hot ? ACCENT : fg; ctx.fillStyle = ctx.strokeStyle;
      ctx.globalAlpha = hot ? 1 : 0.5; ctx.lineWidth = hot ? 2.5 : 1.5;
      ctx.setLineDash(cross ? [6, 4] : []);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
      const s = Math.max(6, Math.min(11, view.k * 0.16));
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - ux * s - uy * s * 0.5, y1 - uy * s + ux * s * 0.5);
      ctx.lineTo(x1 - ux * s + uy * s * 0.5, y1 - uy * s - ux * s * 0.5);
      ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Geister
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const n of nodes) if (n.kind === 'ghost') {
      const [x, y] = toScreen(n.x, n.y);
      n.sbox = [x - n.hw, y - n.hh, n.hw * 2, n.hh * 2];
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = n.missing ? '#f14c4c' : fg; ctx.globalAlpha = hover === n.key ? 1 : 0.6;
      ctx.fillStyle = panel; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.roundRect(x - n.hw, y - n.hh, n.hw * 2, n.hh * 2, 10); ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = fg; ctx.font = '11px sans-serif';
      let t = n.label; while (t.length > 4 && ctx.measureText(t).width > n.hw * 2 - 12) t = t.slice(0, -2);
      ctx.fillText(t === n.label ? t : t + '…', x, y + 0.5);
      ctx.globalAlpha = 1;
    }

    // Quests
    for (const n of nodes) {
      if (n.kind === 'ghost') continue;
      const [x, y] = toScreen(n.x, n.y);
      const r = nodeRadius(n);
      if (x < -r - 40 || y < -r - 40 || x > W + r + 40 || y > H + r + 60) continue;
      const sel = selected === n.key, hov = hover === n.key;
      shapePath(n.shape, x, y, r);
      ctx.fillStyle = sel ? ACCENT : panel; ctx.fill();
      ctx.lineWidth = sel || hov ? 3 : 2;
      ctx.strokeStyle = sel ? '#ffffff' : ACCENT;
      if (n.link) ctx.setLineDash([5, 3]);
      ctx.stroke(); ctx.setLineDash([]);
      if (n.icon) {   // Platzhalter-Icon, bis echte Texturen angebunden sind
        const s = r * 0.95;
        ctx.fillStyle = `hsl(${hue(n.icon)} 45% 42%)`;
        ctx.beginPath(); ctx.roundRect(x - s / 2, y - s / 2, s, s, s * 0.18); ctx.fill();
        if (s > 14) {
          ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(s * 0.55)}px sans-serif`;
          ctx.fillText(itemName(n.icon).charAt(0).toUpperCase(), x, y + 1);
        }
      }
      if (view.k >= 34) {
        const fs = Math.max(10, Math.min(15, view.k * 0.2));
        ctx.font = `${fs}px sans-serif`;
        let t = n.title; const maxW = view.k * 2.6;
        while (t.length > 3 && ctx.measureText(t).width > maxW) t = t.slice(0, -2);
        if (t !== n.title) t += '…';
        ctx.lineWidth = 4; ctx.strokeStyle = bg; ctx.lineJoin = 'round';
        ctx.strokeText(t, x, y + r + fs * 0.9 + 3);
        ctx.fillStyle = fg; ctx.fillText(t, x, y + r + fs * 0.9 + 3);
      }
    }
  }

  // ---------- Treffer / Tooltip ----------
  function hitTest(px, py) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.kind === 'ghost') {
        const b = n.sbox;
        if (b && px >= b[0] && px <= b[0] + b[2] && py >= b[1] && py <= b[1] + b[3]) return n;
      } else {
        const [x, y] = toScreen(n.x, n.y);
        if (Math.hypot(px - x, py - y) <= nodeRadius(n) + 3) return n;
      }
    }
    return null;
  }

  function showTip(n, e) {
    if (!n) { tip.hidden = true; return; }
    tip.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = n.kind === 'ghost' ? n.label : n.title;
    tip.appendChild(b);
    const lines = [];
    if (n.kind !== 'ghost') {
      if (n.icon) lines.push(n.icon);
      lines.push(`ID ${n.id}${n.link ? ' (Quest-Link)' : ''}`);
      lines.push(`Position ${n.x}, ${n.y}`);
      if (n.deps && n.deps.length) lines.push(`${n.deps.length} Abhängigkeit(en)`);
    } else lines.push(n.missing ? 'Quest nicht gefunden' : 'Anderes Kapitel – Klick öffnet es');
    for (const l of lines) { tip.appendChild(document.createElement('br')); const s = document.createElement('small'); s.textContent = l; tip.appendChild(s); }
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(W - w - 8, e.clientX + 14) + 'px';
    tip.style.top = Math.min(H - h - 8, e.clientY + 14) + 'px';
  }

  // ---------- Eingaben ----------
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; canvas.classList.add('dragging'); tip.hidden = true; }
      if (drag.moved) { view.tx = drag.tx + dx; view.ty = drag.ty + dy; requestDraw(); }
      return;
    }
    const [px, py] = pos(e);
    const n = hitTest(px, py);
    const key = n ? n.key : null;
    if (key !== hover) { hover = key; requestDraw(); }
    canvas.style.cursor = n ? 'pointer' : '';
    showTip(n, e);
  });
  canvas.addEventListener('pointerup', (e) => {
    const was = drag; drag = null; canvas.classList.remove('dragging');
    if (!was || was.moved) return;
    const [px, py] = pos(e);
    const n = hitTest(px, py);
    if (!n) { selected = null; requestDraw(); return; }
    if (n.kind === 'ghost') { if (!n.missing) vscode.postMessage({ type: 'openQuest', id: n.refId }); return; }
    selected = n.key; requestDraw();
    vscode.postMessage({ type: 'goto', line: n.l0 });
  });
  canvas.addEventListener('pointerleave', () => { if (!drag) { hover = null; tip.hidden = true; requestDraw(); } });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [px, py] = pos(e);
    zoomAt(px, py, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { const [px, py] = pos(e); if (!hitTest(px, py)) fit(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === '0') fit(); });
  document.getElementById('fit').onclick = fit;
  document.getElementById('zin').onclick = () => zoomAt(W / 2, H / 2, 1.3);
  document.getElementById('zout').onclick = () => zoomAt(W / 2, H / 2, 1 / 1.3);
  window.addEventListener('resize', resize);

  // ---------- Nachrichten von der Erweiterung ----------
  function ensureVisible(n) {
    const [x, y] = toScreen(n.x, n.y);
    if (x < 40 || y < 40 || x > W - 40 || y > H - 40) {
      view.tx += W / 2 - x; view.ty += H / 2 - y;
    }
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'message') {
      nodes = []; edges = []; byKey.clear(); emptyText = m.text; info.textContent = ''; banner.hidden = true;
      requestDraw();
    } else if (m.type === 'chapter') {
      nodes = []; byKey.clear(); edges = [];
      for (const q of m.quests) nodes.push({ ...q, key: q.id, kind: q.link ? 'link' : 'quest' });
      for (const g of m.ghosts) nodes.push({ key: g.key, x: g.x, y: g.y, kind: 'ghost', size: 1, label: g.label, refId: g.refId, missing: g.missing });
      for (const n of nodes) byKey.set(n.key, n);
      for (const q of m.quests) for (const d of q.deps) edges.push([d, q.id, d.startsWith('g:')]);
      if (selected && !byKey.has(selected)) selected = null;
      if (m.fileKey !== lastFile) { lastFile = m.fileKey; selected = null; fit(); }
      info.innerHTML = '';
      const t = document.createElement('div'); t.style.fontWeight = 'bold'; t.textContent = m.chapterTitle; info.appendChild(t);
      const s = document.createElement('div');
      s.textContent = `${m.quests.length} Quests · ${m.edges} Verbindungen · ${m.indexInfo}`; info.appendChild(s);
      banner.hidden = !m.error;
      banner.textContent = m.error ? `SNBT-Fehler: ${m.error} – zeige letzten gültigen Stand` : '';
      requestDraw();
    } else if (m.type === 'select') {
      let best = null;
      for (const n of nodes) if (n.kind !== 'ghost' && m.line >= n.l0 && m.line <= n.l1) {
        if (!best || n.l1 - n.l0 < best.l1 - best.l0) best = n;
      }
      selected = best ? best.key : null;
      if (best) ensureVisible(best);
      requestDraw();
    }
  });

  resize();
  fit();
  vscode.postMessage({ type: 'ready' });
})();
