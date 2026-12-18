// Riftbound matching that runs on the phone, against the full card list in riftbound-data.js.
// Every Riftbound name is known ahead of time, so instead of trusting one line of OCR text,
// it looks for each real card name anywhere in what was read and keeps the best fit.
(function (root) {
  const D = root.RIFTBOUND_DATA;
  // Letters only, with the digits OCR most often puts in place of letters turned back.
  const LET = { 0: 'o', 1: 'l', 5: 's', 8: 'b', '|': 'l' };
  const flat = s => String(s || '').toLowerCase().normalize('NFD').replace(/[01358|]/g, ch => LET[ch] || ch).replace(/[^a-z]/g, '');

  let cards = null, names = null;
  function load() {
    if (cards || !D) return;
    cards = D.cards.map(([set, num, total, name, sub, rar, img]) => ({ set, num, total, name, sub, rar, img }));
    const byName = new Map();
    for (const c of cards) {
      const k = flat(c.name) + '|' + flat(c.sub);
      if (!byName.has(k)) byName.set(k, { name: c.name, sub: c.sub, n: flat(c.name), s: flat(c.sub), cards: [] });
      byName.get(k).cards.push(c);
    }
    names = [...byName.values()];
  }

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
  const fit = (pat, text) => pat.length ? 1 - bestIn(pat, text) / pat.length : 0;

  // Short names like "Buff" or "Gold" turn up inside rules text, so they need more to go on.
  const shortCut = n => n.length < 5 ? 0.22 : n.length < 7 ? 0.1 : n.length < 9 ? 0.04 : 0;

  function scoreName(e, all, lines) {
    let s = fit(e.n, all) - shortCut(e.n);
    // A big title line that is the name and little else.
    for (const l of lines) {
      const whole = 1 - lev(e.n, l) / Math.max(e.n.length, l.length);
      if (whole + 0.03 > s) s = whole + 0.03;
    }
    if (e.s) {
      // The subtitle is printed next to the name, and it is what tells champions' cards apart.
      const sub = fit(e.s, all) - shortCut(e.s) / 2;
      s = (s * e.n.length + sub * e.s.length * 0.8) / (e.n.length + e.s.length * 0.8);
      if (sub < 0.6) s -= 0.04;
    }
    return s;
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

  // How well a printed number agrees with a card's number (digits that match, in place).
  function numAgree(code, c) {
    if (!code) return 0;
    let s = 0;
    if (code.set && code.set.toLowerCase() === c.set) s += 0.4;
    const a = String(code.number || ''), b = c.num.replace(/[^0-9]/g, '').padStart(3, '0');
    if (a && a === b) s += 0.5;
    else if (a.length === b.length) s += 0.15 * [...a].filter((x, i) => x === b[i]).length;
    if (code.total && String(code.total).replace(/^0+/, '') === c.total.replace(/^0+/, '')) s += 0.1;
    return s;
  }

  function toCard(c, score) {
    const full = c.sub ? `${c.name}, ${c.sub}` : c.name;
    const n = c.num.replace(/-star$/i, '*').toUpperCase();
    return {
      game: 'Riftbound', name: full, set: (D.sets && D.sets[c.set]) || c.set.toUpperCase(), setCode: c.set.toUpperCase(),
      number: c.total ? `${n}/${c.total}` : n, rarity: { C: 'Common', U: 'Uncommon', R: 'Rare', E: 'Epic', S: 'Showcase' }[c.rar] || '',
      image: c.img ? D.img + c.img : null, prices: [],
      priceNote: 'Checking TCGplayer prices…',
      tcgUrl: 'https://www.tcgplayer.com/search/all/product?q=' + encodeURIComponent(`${c.name} Riftbound`),
      tcgId: null, rbCode: `${c.set}-${c.num}`,
      source: 'Riftbound card list', id: `rb:${c.set}-${c.num}-${c.total}`, _score: score
    };
  }

  // text: everything OCR read on the card. lines: the tallest lines (likely the title).
  // code: the printed set code and number if one was read, like { set: 'OGN', number: '270', total: '298' }.
  function match({ text, lines = [], code, sig }) {
    load();
    if (!cards) return { cards: [], confident: false };
    const all = flat(text);
    const ls = lines.map(flat).filter(l => l.length >= 3);
    if (all.length < 3 && !ls.length && !code) return { cards: [], confident: false };

    const scored = names.map(e => ({ e, s: scoreName(e, all, ls) })).sort((a, b) => b.s - a.s);
    const best = scored[0];

    // The card the printed number points at, if it exists.
    let coded = null;
    if (code) {
      const num = String(code.number).padStart(3, '0'), set = String(code.set).toLowerCase();
      // "228*/219" is the signed printing, listed as 228-star.
      const nums = code.star ? [num + '-star', num] : [num];
      for (const n of nums) if ((coded = cards.find(c => c.set === set && c.num === n))) break;
    }
    if (coded) {
      const e = scored.find(x => x.e.cards.includes(coded));
      // The number and the name agree: sure.
      if (e && e.s >= 0.7) return { cards: [toCard(coded, 1.2), ...others(e.e, coded)], confident: true };
    }

    if (!best || best.s < 0.6) return { cards: [], confident: false };
    // Pick the printing: the one the number agrees with most, else the plain (non-showcase) one.
    const pick = list => [...list].sort((a, b) => numAgree(code, b) - numAgree(code, a) || (a.rar === 'S') - (b.rar === 'S') || a.num.length - b.num.length || a.num.localeCompare(b.num))[0];
    const out = [];
    for (const { e, s } of scored.slice(0, 6)) {
      if (s < best.s - 0.2) break;
      // No number to go by: for a card with several printings, the art in the snap picks one.
      const c = (e === best.e && artPick(e.cards, sig, code)) || pick(e.cards);
      out.push(toCard(c, s + numAgree(code, c) * 0.1));
      if (e === best.e) out.push(...others(e, c));
    }
    const second = scored.find(x => x.e !== best.e);
    const margin = second ? best.s - second.s : 1;
    const confident = best.s >= 0.82 && margin >= 0.08;
    return { cards: out.slice(0, 8), confident, score: best.s };
  }

  // ---------- The art: a tiny colour grid of each printing, saved by a GitHub Action ----------
  // riftbound-art.json holds, for every card with more than one printing, a 6x8 grid of its
  // colours. The snap's own grid is compared with them to tell regular, alternate and
  // overnumbered art apart when the small number can't be read.
  let art = null, artLoading = null;
  function loadArt(fetchFn) {
    const f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (artLoading || !f) return artLoading;
    artLoading = f('riftbound-art.json').then(r => r.ok ? r.json() : null).then(d => {
      if (!d || !d.sig) return null;
      const out = new Map();
      for (const [k, v] of Object.entries(d.sig)) out.set(k, normSig(decode(v)));
      art = out;
      return art;
    }).catch(() => { artLoading = null; return null; });
    return artLoading;
  }
  const decode = b64 => typeof atob === 'function'
    ? Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))
    : Uint8Array.from(Buffer.from(b64, 'base64'));
  // Each colour channel to mean 0 and spread 1, so lighting and white balance matter less.
  function normSig(raw) {
    const n = raw.length / 3, out = new Float32Array(raw.length);
    for (let ch = 0; ch < 3; ch++) {
      let m = 0; for (let i = 0; i < n; i++) m += raw[i * 3 + ch]; m /= n;
      let v = 0; for (let i = 0; i < n; i++) v += (raw[i * 3 + ch] - m) ** 2;
      const sd = Math.sqrt(v / n) || 1;
      for (let i = 0; i < n; i++) out[i * 3 + ch] = (raw[i * 3 + ch] - m) / sd;
    }
    return out;
  }
  const sigDist = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; };
  const artKey = c => String(c.img || '').slice(0, 12);

  function artPick(list, sig, code) {
    if (!art || !sig || list.length < 2) return null;
    const s = normSig(sig);
    const have = list.filter(c => art.has(artKey(c)));
    if (have.length < 2) return null;
    const ranked = have.map(c => ({ c, d: sigDist(s, art.get(artKey(c))) })).sort((a, b) => a.d - b.d);
    const best = ranked[0];
    // Printings with the same art (the signed one beside the plain overnumbered one) count as one.
    const same = x => sigDist(art.get(artKey(x.c)), art.get(artKey(best.c))) < 0.25 || x.c.num.replace('-star', '') === best.c.num.replace('-star', '');
    const rival = ranked.find(x => !same(x));
    if (rival && best.d > rival.d * 0.8) return null;
    // Between same-art printings, the signed one only when the star was read.
    const twins = ranked.filter(same).map(x => x.c);
    return twins.find(c => /-star$/.test(c.num) === !!(code && code.star)) || best.c;
  }

  // Other printings of the same card (showcase, alternate art), for the "Not right?" list.
  function others(e, chosen) {
    return e.cards.filter(c => c !== chosen).slice(0, 5).map(c => toCard(c, 0.5));
  }

  const api = { match, loadArt, _fit: fit, _flat: flat, _normSig: normSig, _sigDist: sigDist };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.RiftboundLocal = api;
})(typeof window !== 'undefined' ? window : globalThis);
