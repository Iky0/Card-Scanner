// Name checking that runs on the phone: compares what OCR read against every real card name
// for the game, so a misread letter or two still lands on the right card.
// Pokémon also checks the printed number and set size ("025/165") against the full card list.
(function (root) {
  // Letters and digits only, with the digits OCR most often puts in place of letters turned back.
  const LET = { 0: 'o', 1: 'l', 5: 's', 8: 'b', '|': 'l', '$': 's' };
  const flat = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[01358|$]/g, ch => LET[ch] || ch).replace(/[^a-z0-9]/g, '');

  // Edit distance of the best-matching stretch of text (Sellers' approximate substring search).
  function bestIn(pat, text) {
    const m = pat.length;
    if (!m || !text) return m;
    let prev = new Array(m + 1), cur = new Array(m + 1), best = m;
    for (let i = 0; i <= m; i++) prev[i] = i;
    for (let j = 1; j <= text.length; j++) {
      cur[0] = 0;
      const t = text.charCodeAt(j - 1);
      for (let i = 1; i <= m; i++) {
        const cost = pat.charCodeAt(i - 1) === t ? 0 : 1;
        cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + cost);
      }
      if (cur[m] < best) best = cur[m];
      const tmp = prev; prev = cur; cur = tmp;
    }
    return best;
  }
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m || !n) return Math.max(m, n);
    let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      const t = prev; prev = cur; cur = t;
    }
    return prev[n];
  }
  // Short names turn up inside longer words, so they need more to go on.
  const shortCut = n => n.length < 4 ? 0.3 : n.length < 5 ? 0.18 : n.length < 7 ? 0.08 : n.length < 9 ? 0.03 : 0;

  // A name list ready for matching: each entry keeps its flattened form and its letter pairs.
  function makeIndex(names) {
    const list = [];
    const seen = new Map();
    names.forEach((name, i) => {
      const n = flat(name);
      if (n.length < 2) return;
      if (seen.has(n)) { seen.get(n).ids.push(i); return; }
      const e = { name, n, ids: [i], pairs: pairsOf(n) };
      seen.set(n, e); list.push(e);
    });
    return list;
  }
  function pairsOf(s) { const p = new Set(); for (let i = 0; i < s.length - 1; i++) p.add(s.slice(i, i + 2)); return p; }

  // Score every name against the strips where the name is printed.
  // focus: text from the name strip and the biggest lines, best first.
  // pen: how much a name loses for each part of the read line it leaves unexplained,
  // so "Acerola's Mischief" beats "Acerola" when the whole line was read.
  function rank(index, focus, limit = 8, pen = 0.3) {
    const fs = focus.map(flat).filter(f => f.length >= 3);
    if (!fs.length) return [];
    const fpairs = new Set(); fs.forEach(f => pairsOf(f).forEach(p => fpairs.add(p)));
    const out = [];
    for (const e of index) {
      // Skip names that share too few letter pairs with what was read (keeps big lists fast).
      let hit = 0; for (const p of e.pairs) if (fpairs.has(p)) hit++;
      if (e.pairs.size && hit / e.pairs.size < 0.34) continue;
      let s = 0;
      fs.forEach((f, k) => {
        const w = k === 0 ? 0.02 : 0; // the name strip itself counts a bit more
        const cov = Math.min(1, e.n.length / f.length);
        const part = 1 - bestIn(e.n, f) / e.n.length - shortCut(e.n) - pen * (1 - cov);
        const whole = 1 - lev(e.n, f) / Math.max(e.n.length, f.length) + 0.04;
        s = Math.max(s, part + w, whole + w);
      });
      // Between equally good fits, the longer name explains more of what was read ("Charizard ex" over "Charizard").
      s += Math.min(e.n.length, 30) * 0.0015;
      out.push({ e, s });
    }
    out.sort((a, b) => b.s - a.s);
    return out.slice(0, limit);
  }

  // ---------- Pokémon: names plus every card's number and set size ----------
  let pkm = null;
  function pokemonData() {
    if (pkm) return pkm;
    const D = root.POKEMON_DATA;
    if (!D) return null;
    const index = makeIndex(D.names);
    const byName = new Map(); index.forEach(e => e.ids.forEach(i => byName.set(i, e)));
    const byNum = new Map(); // "25|165" -> cards
    const cards = D.cards.map(([ni, si, num]) => {
      const set = D.sets[si];
      const c = { ni, set, num, total: set[2] };
      const k = numKey(num) + '|' + set[2];
      if (!byNum.has(k)) byNum.set(k, []);
      byNum.get(k).push(c);
      return c;
    });
    pkm = { D, index, byName, byNum, cards };
    return pkm;
  }
  // "025" -> "25", "TG05" -> "tg5", "SV001" -> "sv1"
  const numKey = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(^|[a-z])0+(\d)/g, '$1$2');

  function pkmCard(c, score) {
    const D = pkm.D, [setId, setName, total, , img] = c.set;
    const name = D.names[c.ni];
    const image = img === 1 ? `https://images.pokemontcg.io/${setId}/${encodeURIComponent(c.num)}_hires.png`
      : img === 2 ? `https://images.scrydex.com/pokemon/${setId}-${encodeURIComponent(c.num)}/large` : null;
    const shown = /^\d+$/.test(c.num) && total ? `${c.num}/${total}` : c.num;
    return {
      game: 'Pokémon', name, set: setName, setCode: setId, number: shown, rarity: '', image, prices: [],
      priceNote: 'Couldn’t get a price for this printing right now. Tap Get prices with Claude.',
      tcgUrl: 'https://www.tcgplayer.com/search/all/product?q=' + encodeURIComponent(`${name} ${shown}`) + '&view=grid',
      source: 'Pokémon card list', id: `pkl:${setId}-${c.num}`, _score: score, _local: true,
      _localId: c.num, _total: total
    };
  }

  // Frame words printed beside a Pokémon's name, and the HP.
  const PKM_NOISE = /\bevolves?\s+from\b.*$|\b(basic|stage\s*[12il]?|trainer|item|supporter|stadium|pok[eé]mon\s+tool|ace\s+spec|tera|put\s+.*\s+on\s+the\s+.*)\b|\bH\s*P\s*[0-9OoIl|]{2,3}\b|\b[0-9OoIl|]{2,3}\s*H\s*P\b|\b\d+\b/gim;
  const cleanPkm = s => String(s || '').replace(PKM_NOISE, ' ');
  // "Pikachu" and "Pikachu ex" are different cards with very different prices; when both fit, ask.
  const variantOf = (a, b) => a !== b && (a.startsWith(b) || b.startsWith(a));

  // fraction: { number, total } as read off the card, or null.
  function pokemon({ focus = [], fraction = null }) {
    const P = pokemonData();
    if (!P) return null;
    focus = focus.map(cleanPkm);
    const ranked = rank(P.index, focus, 12, 0.4);
    const best = ranked[0];
    // Cards the printed number points at.
    let numbered = [];
    if (fraction && fraction.number && fraction.total) {
      const tot = String(parseInt(String(fraction.total).replace(/\D/g, ''), 10) || '');
      numbered = P.byNum.get(numKey(fraction.number) + '|' + tot) || [];
      // "TG05/TG30": the total has letters, so look the number up in any set.
      if (!numbered.length && /[a-z]/i.test(fraction.total)) numbered = P.cards.filter(c => numKey(c.num) === numKey(fraction.number));
    }
    if (numbered.length) {
      // The name on the card agrees with one of the cards that number points at: sure.
      const scored = numbered.map(c => {
        const e = P.byName.get(c.ni);
        const r = rank([e], focus, 1, 0.4)[0];
        return { c, s: r ? r.s : 0 };
      }).sort((a, b) => b.s - a.s);
      const top = scored[0];
      // A rough name that only fits one of the numbered cards still points the right way, unsure.
      if (top.s >= 0.6 || (top.s >= 0.45 && (!best || best.s < 0.62)) || (!best && numbered.length === 1)) {
        const same = scored.filter(x => P.D.names[x.c.ni] === P.D.names[top.c.ni]);
        return {
          name: P.D.names[top.c.ni], fraction, confident: top.s >= 0.6,
          cards: same.map((x, i) => pkmCard(x.c, 1.2 - i * 0.01)), score: top.s
        };
      }
    }
    if (!best || best.s < 0.62) return null;
    const second = ranked.find(x => x.e !== best.e);
    const margin = second ? best.s - second.s : 1;
    const variant = ranked.some(x => x.e !== best.e && x.s >= best.s - 0.15 && variantOf(x.e.n, best.e.n));
    // Name only: the printings of that name, newest first.
    const printings = P.cards.filter(c => best.e.ids.includes(c.ni)).reverse().slice(0, 6);
    return {
      name: best.e.name, fraction: null, confident: best.s >= 0.84 && margin >= 0.06 && !variant,
      cards: printings.map((c, i) => pkmCard(c, best.s - i * 0.01)), score: best.s,
      others: ranked.slice(1, 5).filter(x => x.s >= best.s - 0.15).map(x => x.e.name)
    };
  }

  // ---------- Other games: name lists loaded when first needed ----------
  const lists = new Map();
  // Where each game's name list comes from. Magic uses Scryfall's list of every card name;
  // the rest come from names/<game>.json, saved weekly by a GitHub Action (see README).
  function nameList(game, fetchFn) {
    if (lists.has(game)) return lists.get(game);
    const f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.resolve(null);
    const url = game === 'mtg' ? 'https://api.scryfall.com/catalog/card-names' : `names/${game}.json`;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctl) setTimeout(() => ctl.abort(), 20000);
    const p = f(url, { headers: { Accept: 'application/json' }, signal: ctl ? ctl.signal : undefined }).then(r => r.ok ? r.json() : null).then(d => {
      if (!d) return null;
      // Older lists may still carry a code after the name ("Trafalgar Law - OP10-119").
      const names = (game === 'mtg' ? d.data : d.names).map(n => String(n).replace(/\s+-\s+[A-Z]{1,4}\d{0,2}-?\d{2,3}[A-Z]?$/, ''));
      if (!Array.isArray(names) || !names.length) return null;
      // Double-faced Magic cards: match each face on its own.
      const all = game === 'mtg' ? names.flatMap(n => n.includes(' // ') ? [n, ...n.split(' // ')] : [n]) : names;
      const codes = new Map();
      // Digimon codes come with the rarity after them ("BT27-054 C"); the card's own print may not show it.
      for (const [code, i] of d.codes || []) { codes.set(codeKey(code), names[i]); codes.set(codeKey(String(code).replace(/\s+[A-Z]{1,3}$/, '')), names[i]); }
      return { index: makeIndex(all), codes, names };
    }).catch(() => null);
    p.then(v => { if (!v) lists.delete(game); });
    lists.set(game, p);
    return p;
  }
  const codeKey = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  // Returns { name, confident, score, others, codeName } or null.
  async function other(game, { focus = [], code = '' }, fetchFn) {
    const L = await nameList(game, fetchFn);
    if (!L) return null;
    const codeName = code ? L.codes.get(codeKey(code)) || null : null;
    const ranked = rank(L.index, focus, 8);
    const best = ranked[0];
    if (codeName) {
      // The printed code and the name agree: sure.
      const e = L.index.find(x => x.name === codeName);
      const r = e ? rank([e], focus, 1)[0] : null;
      // The printed code and the name agree, and no other name fits clearly better: sure.
      if (r && r.s >= 0.6 && (!best || best.e === e || r.s >= best.s - 0.1)) return { name: codeName, confident: true, score: r.s, codeName, others: [] };
      if (!best || best.s < 0.62) return { name: codeName, confident: false, score: 0.5, codeName, others: [] };
    }
    if (!best || best.s < 0.62) return null;
    const second = ranked.find(x => x.e !== best.e);
    const margin = second ? best.s - second.s : 1;
    const variant = ranked.some(x => x.e !== best.e && x.s >= best.s - 0.15 && variantOf(x.e.n, best.e.n));
    return {
      name: best.e.name, confident: best.s >= 0.84 && margin >= 0.06 && !variant && (!codeName || codeName === best.e.name), score: best.s, codeName,
      others: [codeName, ...ranked.slice(1, 5).filter(x => x.s >= best.s - 0.15).map(x => x.e.name)].filter((n, i, a) => n && n !== best.e.name && a.indexOf(n) === i)
    };
  }

  const api = { pokemon, other, rank, makeIndex, flat, numKey, _pokemonData: pokemonData, _lists: lists };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CardNames = api;
})(typeof window !== 'undefined' ? window : globalThis);
