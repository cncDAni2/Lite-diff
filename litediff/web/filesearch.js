// Fájlkereső: fzf-for-js illesztés a fájlnévre, három szintre sorolva.
// 1. egybefüggő („its” → its.py), 2. szóelejes („imtse” → IMage_Transfer_SEttings, CamelCase is),
// 3. szétszórt („its” → confIguraTionS.py). Szinten belül az fzf pontszáma, utána a rövidebb név dönt.
(function (root) {
  'use strict';

  const SEP = /[_\-.\s]/;
  const isDigit = c => c >= '0' && c <= '9';
  const isUpper = c => c !== c.toLowerCase();
  const isLower = c => c !== c.toUpperCase();

  // szakasz eleje: a név eleje, elválasztó után, CamelCase váltás, betű ⇄ szám váltás
  function isBoundary(name, i) {
    if (i === 0) return true;
    const prev = name[i - 1], cur = name[i];
    if (SEP.test(prev)) return true;
    if (SEP.test(cur)) return false;
    if (isUpper(cur) && isLower(prev)) return true;
    if (isDigit(cur) !== isDigit(prev)) return true;
    // „HTTPServer”: az „S” kezdi a „Server”-t
    return isUpper(prev) && isUpper(cur) && i + 1 < name.length && isLower(name[i + 1]);
  }

  function range(start, len) {
    const out = [];
    for (let i = 0; i < len; i++) out.push(start + i);
    return out;
  }

  // egy keresőszó szintje és a kiemelendő pozíciók
  function classify(name, token, positions) {
    const lower = name.toLowerCase();
    const first = lower.indexOf(token);
    if (first >= 0) {
      let at = first;   // ha több helyen is szerepel, a szakasz elején kezdődőt emeljük ki
      for (let i = first; i >= 0; i = lower.indexOf(token, i + 1)) if (isBoundary(name, i)) { at = i; break; }
      return { tier: 1, positions: range(at, token.length) };
    }
    const sorted = [...positions].sort((a, b) => a - b);
    const wordy = sorted.every((p, k) => isBoundary(name, p) || (k > 0 && sorted[k - 1] === p - 1));
    // ha a kiterjesztés is kell hozzá (profile-images.ts → I…TS), a tisztán a névben illeszkedők mögé kerül
    const dot = name.lastIndexOf('.');
    const usesExt = dot > 0 && sorted[sorted.length - 1] > dot;
    return { tier: (wordy ? 2 : 3) + (usesExt ? 0.5 : 0), positions: sorted };
  }

  // items: a lista; getName: elem → fájlnév; Fzf: az fzf-for-js osztálya.
  // Visszaad egy find(query) függvényt: [{ item, tier, score, positions: Set }], rendezve.
  // Több szó (szóközzel): mindegyiknek illeszkednie kell; a szint a leggyengébb, a pontszám összeadódik.
  function createSearcher(items, getName, Fzf) {
    const fzf = new Fzf(items, { selector: getName, casing: 'case-insensitive' });
    return function find(query) {
      const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (!tokens.length) return [];
      let acc = null;
      for (const token of tokens) {
        const next = new Map();
        for (const r of fzf.find(token)) {
          const prev = acc ? acc.get(r.item) : null;
          if (acc && !prev) continue;
          const c = classify(getName(r.item), token, r.positions);
          const positions = new Set(prev ? prev.positions : []);
          for (const p of c.positions) positions.add(p);
          next.set(r.item, {
            item: r.item,
            tier: Math.max(c.tier, prev ? prev.tier : 0),
            score: r.score + (prev ? prev.score : 0),
            positions,
          });
        }
        acc = next;
      }
      return [...acc.values()].sort((a, b) =>
        a.tier - b.tier || b.score - a.score ||
        getName(a.item).length - getName(b.item).length ||
        getName(a.item).localeCompare(getName(b.item)));
    };
  }

  const api = { createSearcher, isBoundary, classify };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.liteSearch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
