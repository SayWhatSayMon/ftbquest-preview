'use strict';
// Toleranter SNBT-Parser für FTB-Quests-Dateien (ohne Abhängigkeiten).
// - Kommas, Zeilenumbrüche und Leerraum trennen Elemente gleichwertig
// - Zahlen mit Suffix (0.0d, 1b, 5L, 2.5f) werden zu JS-Zahlen
// - Compounds bekommen unsichtbare Eigenschaften _s/_e (Start/Ende als Zeichen-Offset)
// - Kommentare (// und /* */) werden überlesen, damit auch JSON5 meist funktioniert

class SnbtError extends Error {}

const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[bBsSlLfFdD]?$/;
const BARE_RE = /[A-Za-z0-9_+\-.]/;

function parse(text) {
  const n = text.length;
  let i = 0;

  const fail = (msg) => {
    let line = 1;
    for (let k = 0; k < i && k < n; k++) if (text.charCodeAt(k) === 10) line++;
    throw new SnbtError(`${msg} (Zeile ${line})`);
  };

  const skip = () => {
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ',' || c === '﻿') i++;
      else if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++;
      } else if (c === '/' && text[i + 1] === '*') {
        const e = text.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
      } else break;
    }
  };

  const readString = () => {
    const q = text[i++];
    let out = '';
    while (i < n) {
      const c = text[i++];
      if (c === q) return out;
      if (c === '\\') {
        const e = text[i++];
        switch (e) {
          case 'n': out += '\n'; break;
          case 't': out += '\t'; break;
          case 'r': out += '\r'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'u': out += String.fromCharCode(parseInt(text.substr(i, 4), 16) || 0); i += 4; break;
          default: out += e;
        }
      } else out += c;
    }
    fail('Nicht geschlossener String');
  };

  const readBare = () => {
    const s = i;
    while (i < n && BARE_RE.test(text[i])) i++;
    if (s === i) fail(i >= n ? 'Unerwartetes Dateiende' : `Unerwartetes Zeichen "${text[i]}"`);
    return text.slice(s, i);
  };

  const value = () => {
    skip();
    const c = text[i];
    if (c === '{') return compound();
    if (c === '[') return list();
    if (c === '"' || c === "'") return readString();
    const t = readBare();
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (NUM_RE.test(t)) return parseFloat(t);
    return t;
  };

  const compound = () => {
    const start = i++;
    const o = Object.create(null);
    for (;;) {
      skip();
      if (i >= n) fail('Unerwartetes Dateiende, "}" fehlt');
      if (text[i] === '}') { i++; break; }
      const key = text[i] === '"' || text[i] === "'" ? readString() : readBare();
      skip();
      if (text[i] !== ':' && text[i] !== '=') fail(`":" nach "${key}" erwartet`);
      i++;
      o[key] = value();
    }
    Object.defineProperty(o, '_s', { value: start });
    Object.defineProperty(o, '_e', { value: i });
    return o;
  };

  const list = () => {
    i++;
    skip();
    if (/^[BIL];/.test(text.substr(i, 2))) i += 2; // typisierte Arrays [I; 1, 2]
    const a = [];
    for (;;) {
      skip();
      if (i >= n) fail('Unerwartetes Dateiende, "]" fehlt');
      if (text[i] === ']') { i++; break; }
      a.push(value());
    }
    return a;
  };

  skip();
  const v = value();
  skip();
  if (i < n) fail('Unerwarteter Inhalt nach dem Wurzelelement');
  return v;
}

module.exports = { parse, SnbtError };
