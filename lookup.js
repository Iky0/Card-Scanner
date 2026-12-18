// Card lookups against free databases that browsers may call directly.
// Each source returns cards in one shape:
// {game, name, set, number, rarity, image, prices:[{label, market, low}], tcgUrl, priceNote, source, id}
(function (root) {
  const P = root.CardParse || (typeof require !== 'undefined' ? require('./parse.js') : null);
  const cache = new Map();
  let fetchFn = (typeof fetch !== 'undefined') ? fetch.bind(root) : null;

  async function getJSON(url) {
    if (cache.has(url)) return cache.get(url);
    const p = (async () => {
      // Give up after 10 seconds so a database that never answers can't stall the scanner.
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), 10000) : null;
      let r;
      try { r = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: ctl ? ctl.signal : undefined }); }
      catch (e) { throw new Error(ctl && ctl.signal.aborted ? 'Timed out' : (e && e.message) || 'Network error'); }
      finally { if (timer) clearTimeout(timer); }
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })();
    cache.set(url, p);
    p.catch(() => cache.delete(url));
    return p;
  }

  const num = v => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; };
  const https = u => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);
  const tcgSearch = q => 'https://www.tcgplayer.com/search/all/product?q=' + encodeURIComponent(q) + '&view=grid';

  // ---------- Magic: The Gathering (Scryfall) ----------
  function fromScryfall(c) {
    const img = c.image_uris?.normal || c.card_faces?.[0]?.image_uris?.normal;
    const pr = c.prices || {};
    const prices = [['Normal', pr.usd], ['Foil', pr.usd_foil], ['Etched', pr.usd_etched]]
      .filter(([, v]) => num(v)).map(([label, v]) => ({ label, market: num(v), low: null }));
    return {
      game: 'Magic', name: c.name, set: c.set_name, setCode: (c.set || '').toUpperCase(), number: c.collector_number,
      rarity: c.rarity, image: https(img), prices, priceNote: 'TCGplayer market prices via Scryfall, updated daily',
      tcgUrl: https(c.purchase_uris?.tcgplayer) || tcgSearch(`${c.name} ${c.set_name}`), source: 'Scryfall', id: 'mtg:' + c.id
    };
  }
  async function magicByName(name) {
    const c = await getJSON('https://api.scryfall.com/cards/named?fuzzy=' + encodeURIComponent(name));
    return c && c.object === 'card' ? [fromScryfall(c)] : [];
  }
  async function magicBySetNumber(set, number) {
    const c = await getJSON(`https://api.scryfall.com/cards/${encodeURIComponent(set)}/${encodeURIComponent(number)}`);
    return c && c.object === 'card' ? [fromScryfall(c)] : [];
  }

  // ---------- Pokémon (TCGdex) ----------
  function fromTcgdex(c) {
    const tp = c.pricing?.tcgplayer || {};
    const prices = Object.entries(tp)
      .filter(([, v]) => v && typeof v === 'object' && (num(v.marketPrice) || num(v.lowPrice)))
      .map(([k, v]) => ({ label: k.replace(/-/g, ' ').replace(/^\w/, x => x.toUpperCase()), market: num(v.marketPrice), low: num(v.lowPrice) }));
    const total = c.set?.cardCount?.official;
    return {
      game: 'Pokémon', name: c.name, set: c.set?.name, setCode: c.set?.id, number: c.localId + (total ? '/' + total : ''),
      rarity: c.rarity, image: c.image ? https(c.image + '/high.webp') : null, prices,
      priceNote: prices.length ? 'TCGplayer prices via TCGdex' : 'No TCGplayer price on file',
      tcgUrl: tcgSearch(`${c.name} ${c.localId}${total ? '/' + total : ''}`), source: 'TCGdex', id: 'pkm:' + c.id,
      _total: total, _localId: c.localId
    };
  }
  async function pokemon(name, fraction) {
    if (!name) return [];
    const word = name; // TCGdex matches names that contain this text
    let list = await getJSON('https://api.tcgdex.net/v2/en/cards?name=' + encodeURIComponent(word) + '&pagination:itemsPerPage=250');
    // OCR often gets a letter wrong, so retry with the start of the first word.
    const stem = name.split(' ')[0].slice(0, 4);
    if ((!Array.isArray(list) || !list.length) && stem.length >= 4 && stem !== name) {
      list = await getJSON('https://api.tcgdex.net/v2/en/cards?name=' + encodeURIComponent(stem) + '&pagination:itemsPerPage=250');
    }
    // TCG Pocket cards (series "tcgp", sets like A1a or P-A) are digital only and have no TCGplayer listing.
    const pocket = c => /\/tcgp\//i.test(c.image || '') || /^(?:[AB]\d+[a-z]?|P-[A-Z])-/.test(c.id || '');
    if (Array.isArray(list)) list = list.filter(c => !pocket(c));
    if (!Array.isArray(list) || !list.length) return [];
    let pool = list;
    if (fraction) {
      const n = parseInt(fraction.number, 10);
      const exact = list.filter(c => c.localId === fraction.number || (!isNaN(n) && parseInt(c.localId, 10) === n));
      if (exact.length) pool = exact;
    }
    pool = pool
      .map(c => ({ c, s: P.nameScore(name, c.name) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, fraction ? 8 : 4);
    const full = (await Promise.all(pool.map(({ c }) => getJSON('https://api.tcgdex.net/v2/en/cards/' + encodeURIComponent(c.id)).catch(() => null))))
      .filter(c => c && c.set?.serie?.id !== 'tcgp' && !pocket(c)).map(fromTcgdex);
    if (fraction) {
      const tot = String(fraction.total).replace(/^0+/, '');
      const hit = full.filter(c => String(c._total || '') === tot);
      if (hit.length) return hit;
    }
    return full;
  }

  // ---------- Yu-Gi-Oh! (YGOPRODeck) ----------
  function fromYgo(c, set) {
    const s = set || c.card_sets?.[0] || {};
    const prices = [];
    if (num(s.set_price)) prices.push({ label: `${s.set_code || 'This printing'}${s.set_rarity ? ' ' + s.set_rarity : ''}`, market: num(s.set_price), low: null });
    const tp = num(c.card_prices?.[0]?.tcgplayer_price);
    if (tp) prices.push({ label: 'Cheapest printing', market: null, low: tp });
    return {
      game: 'Yu-Gi-Oh!', name: c.name, set: s.set_name, setCode: s.set_code, number: s.set_code, rarity: s.set_rarity,
      image: null, prices, priceNote: 'TCGplayer prices via YGOPRODeck',
      tcgUrl: tcgSearch(s.set_code ? `${c.name} ${s.set_code}` : c.name), source: 'YGOPRODeck', id: 'ygo:' + c.id + ':' + (s.set_code || '')
    };
  }
  async function ygoBySetCode(code) {
    const info = await getJSON('https://db.ygoprodeck.com/api/v7/cardsetsinfo.php?setcode=' + encodeURIComponent(code));
    if (!info || info.error || !info.name) return [];
    const data = await getJSON('https://db.ygoprodeck.com/api/v7/cardinfo.php?name=' + encodeURIComponent(info.name)).catch(() => null);
    const card = data?.data?.[0] || { id: info.id, name: info.name };
    return [fromYgo(card, info)];
  }
  async function ygoByName(name) {
    const data = await getJSON('https://db.ygoprodeck.com/api/v7/cardinfo.php?fname=' + encodeURIComponent(name) + '&num=8&offset=0');
    return (data?.data || []).map(c => fromYgo(c));
  }

  // ---------- Disney Lorcana (Lorcast) ----------
  function fromLorcast(c) {
    const pr = c.prices || {};
    const prices = [['Normal', pr.usd], ['Foil', pr.usd_foil]].filter(([, v]) => num(v)).map(([label, v]) => ({ label, market: num(v), low: null }));
    const name = c.version ? `${c.name} - ${c.version}` : c.name;
    return {
      game: 'Lorcana', name, set: c.set?.name, setCode: c.set?.code, number: c.collector_number, rarity: c.rarity,
      image: https(c.image_uris?.digital?.normal), prices, priceNote: 'TCGplayer prices via Lorcast',
      tcgUrl: c.tcgplayer_id ? `https://www.tcgplayer.com/product/${encodeURIComponent(c.tcgplayer_id)}` : tcgSearch(name),
      source: 'Lorcast', id: 'lor:' + c.id
    };
  }
  async function lorcana(name, fraction) {
    // Search by the character's name; the version after " - " picks the card from what comes back.
    const base = String(name).split(/\s[-–—]\s/)[0];
    const data = await getJSON('https://api.lorcast.com/v0/cards/search?q=' + encodeURIComponent(base));
    let list = (data?.results || []).map(fromLorcast);
    if (base !== name) list.sort((a, b) => P.nameScore(name, b.name) - P.nameScore(name, a.name));
    if (fraction) {
      const hit = list.filter(c => parseInt(c.number, 10) === parseInt(fraction.number, 10));
      if (hit.length) list = hit;
    }
    return list.slice(0, 8);
  }

  // ---------- One Piece (OPTCG API, best effort) ----------
  async function onePiece(code) {
    const kind = /^ST/.test(code) ? 'decks' : 'sets';
    const data = await getJSON(`https://optcgapi.com/api/${kind}/card/${encodeURIComponent(code)}/`);
    const list = Array.isArray(data) ? data : data ? [data] : [];
    return list.filter(c => c && c.card_name).map(c => ({
      game: 'One Piece', name: c.card_name, set: c.set_name, setCode: c.set_id, number: c.card_set_id || code, rarity: c.rarity,
      image: https(c.card_image), prices: num(c.market_price) ? [{ label: c.card_set_id || code, market: num(c.market_price), low: null }] : [],
      priceNote: 'Market price via OPTCG API', tcgUrl: tcgSearch(`${c.card_name} ${code}`), source: 'OPTCG API', id: 'op:' + (c.card_image_id || code)
    }));
  }

  // ---------- Riftbound (Riftcodex, no prices) ----------
  const listOf = d => Array.isArray(d) ? d : (d && (d.items || d.data || d.cards || d.results)) || (d && d.name ? [d] : []);
  function fromRiftcodex(c) {
    const n = c.collector_number != null ? String(c.collector_number).padStart(3, '0') : '';
    const setCode = (c.set?.set_id || '').toUpperCase();
    return {
      game: 'Riftbound', name: c.name, set: c.set?.label, setCode, number: n, rarity: c.classification?.rarity,
      image: https(c.media?.image_url), prices: [],
      priceNote: 'No free price source for Riftbound yet. The TCGplayer button opens its listing.',
      tcgUrl: c.tcgplayer_id ? `https://www.tcgplayer.com/product/${encodeURIComponent(c.tcgplayer_id)}` : tcgSearch(`${c.name} Riftbound`),
      tcgId: c.tcgplayer_id ? String(c.tcgplayer_id) : null,
      source: 'Riftcodex', id: 'rb:' + (c.id || c.riftbound_id || c.name)
    };
  }
  async function riftboundByCode(code) {
    const d = await getJSON(`https://api.riftcodex.com/cards/riftbound/${encodeURIComponent(code.set + '-' + code.number)}`);
    return listOf(d).filter(c => c && c.name).map(fromRiftcodex).slice(0, 4);
  }
  async function riftboundByName(name) {
    const d = await getJSON('https://api.riftcodex.com/cards/name?fuzzy=' + encodeURIComponent(name) + '&size=20');
    return listOf(d).filter(c => c && c.name).map(fromRiftcodex);
  }

  // A result with only links, for games or cards no free database covers.
  function linkOnly(game, name, code) {
    const q = [name, code].filter(Boolean).join(' ');
    return { game, name: name || code, set: '', number: code || '', rarity: '', image: null, prices: [], priceNote: 'No free price source for this game. Use the links.', tcgUrl: tcgSearch(q), source: '', id: 'link:' + q };
  }

  const safe = p => p.catch(e => { safe.errors.push(e && e.message || String(e)); return []; });
  safe.errors = [];

  // Turn what OCR read into a ranked list of cards. game: 'auto' or a game key.
  async function resolve({ name, codes = {}, game = 'auto' }) {
    safe.errors = [];
    const want = g => game === 'auto' || game === g;
    const sure = []; // matched by a printed code
    if (codes.ygo && want('ygo')) sure.push(...await safe(ygoBySetCode(codes.ygo)));
    if (!sure.length && codes.onepiece && want('onepiece')) {
      const r = await safe(onePiece(codes.onepiece));
      sure.push(...(r.length ? r : [linkOnly('One Piece', name, codes.onepiece)]));
    }
    if (!sure.length && codes.digimon && want('digimon')) sure.push(linkOnly('Digimon', name, codes.digimon));
    if (!sure.length && codes.riftbound && want('riftbound')) sure.push(...await safe(riftboundByCode(codes.riftbound)));
    if (!sure.length && codes.mtgSet && codes.mtgNumber && want('mtg')) sure.push(...await safe(magicBySetNumber(codes.mtgSet, codes.mtgNumber)));
    if (sure.length) return { cards: sure, confident: true, errors: safe.errors };

    if (!name || name.length < 3) return { cards: [], confident: false, errors: safe.errors };
    const jobs = [];
    if (want('pokemon')) jobs.push(safe(pokemon(name, codes.fraction)));
    if (want('mtg')) jobs.push(safe(magicByName(name)));
    if (want('ygo')) jobs.push(safe(ygoByName(name)));
    if (want('lorcana')) jobs.push(safe(lorcana(name, codes.fraction)));
    if (want('riftbound')) jobs.push(safe(riftboundByName(name)));
    const all = (await Promise.all(jobs)).flat();
    for (const c of all) {
      c._score = P.nameScore(name, c.name);
      // A matching collector number is strong evidence.
      if (codes.fraction && (c.game === 'Pokémon' || c.game === 'Lorcana' || c.game === 'Riftbound')) {
        const n = parseInt(codes.fraction.number, 10);
        if (parseInt(c._localId ?? c.number, 10) === n) c._score += 0.15;
        if (c._total && String(c._total) === String(codes.fraction.total).replace(/^0+/, '')) c._score += 0.1;
      }
    }
    all.sort((a, b) => b._score - a._score);
    const top = all[0];
    const confident = !!top && (top._score >= 1.05 || (top._score >= 0.9 && (!all[1] || all[1]._score < top._score - 0.05 || all[1].name === top.name)));
    if (!all.length && game !== 'auto') {
      const label = { pokemon: 'Pokémon', mtg: 'Magic', ygo: 'Yu-Gi-Oh!', lorcana: 'Lorcana', riftbound: 'Riftbound', onepiece: 'One Piece', digimon: 'Digimon', other: 'Other' }[game];
      if (game === 'onepiece' || game === 'digimon' || game === 'other') return { cards: [linkOnly(label, name, '')], confident: false, errors: safe.errors };
    }
    return { cards: all.slice(0, 8), confident, errors: safe.errors };
  }

  function ebayQuery(card) {
    return [card.name, card.set, card.number && card.number !== card.setCode ? card.number : card.setCode, card.game === 'Riftbound' ? 'Riftbound' : ''].filter(Boolean).join(' ');
  }
  function ebayGraded(card, grade, sold) {
    const base = [card.name, card.set, card.number && card.number !== card.setCode ? card.number : card.setCode, card.game === 'Riftbound' ? 'Riftbound' : ''].filter(Boolean).join(' ');
    let u = 'https://www.ebay.com/sch/183454/i.html?_nkw=' + encodeURIComponent([base, grade].filter(Boolean).join(' ')) + '&LH_ItemCondition=2750';
    if (sold) u += '&LH_Sold=1&LH_Complete=1';
    return u;
  }

  const api = { resolve, ebayGraded, ebayQuery, tcgSearch, linkOnly, setFetch: f => { fetchFn = f; cache.clear(); }, _internal: { riftboundByCode, riftboundByName, pokemon, magicByName, ygoBySetCode, ygoByName, lorcana, onePiece } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardLookup = api;
})(typeof window !== 'undefined' ? window : globalThis);
