// Live card scanner: camera -> OCR of the card's name and number -> free card databases -> prices and links.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (typeof n === 'number' && isFinite(n)) ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const P = window.CardParse, L = window.CardLookup;
  const GRADES = ['', 'PSA 10', 'PSA 9', 'BGS 9.5', 'CGC 10', 'TAG 10'];
  const HKEY = 'cardscan.history.v1', GKEY = 'cardscan.game';

  // Where each game prints its name, as fractions of the card (x, y, w, h).
  const BANDS = {
    top: [0.04, 0.025, 0.80, 0.10],
    mid: [0.06, 0.50, 0.88, 0.18],
    low: [0.00, 0.68, 1.00, 0.32]
  };

  const video = $('video'), guide = $('guide');
  const card = document.createElement('canvas'); card.width = 240; card.height = 335;
  const cctx = card.getContext('2d', { willReadFrequently: true });
  const tiny = document.createElement('canvas'); tiny.width = 24; tiny.height = 34;
  const tctx = tiny.getContext('2d', { willReadFrequently: true });

  let worker = null, scanning = false, busy = false, prevTiny = null;
  let steady = 0, lastSnap = 0, prevTop = '', ignoreId = '', ignoreUntil = 0;
  const lookCache = new Map();
  let current = null, currentList = [], currentThumb = '', lastRead = '';

  // ---------- Camera ----------
  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      showStart('The camera only works when this page is opened over https, for example from GitHub Pages.', false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
      try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
      video.srcObject = stream;
      await video.play().catch(() => {});
      $('startBox').hidden = true;
      setGuide('Loading the card reader…');
      await loadOCR();
      resume();
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      showStart(denied ? 'Camera access is off. In Safari, tap aA in the address bar, then Website Settings, and allow Camera.' : 'Couldn’t start the camera. ' + (e?.message || ''), true);
    }
  }
  function showStart(msg, button) {
    $('startMsg').textContent = msg;
    $('startBtn').hidden = !button;
    $('startBox').hidden = false;
    setGuide('Camera off');
  }

  async function loadOCR() {
    if (worker) return;
    worker = await Tesseract.createWorker('eng', 1, {
      logger: m => { if (m.status && typeof m.progress === 'number' && m.progress < 1 && !scanning) setGuide(`Loading the card reader… ${Math.round(m.progress * 100)}%`); }
    });
  }

  // ---------- Frame capture ----------
  // Where the on-screen frame sits in the video's own pixels.
  function guideRect() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const vr = video.getBoundingClientRect(), gr = guide.getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh);
    const offX = (vr.width - vw * scale) / 2, offY = (vr.height - vh * scale) / 2;
    let sx = (gr.left - vr.left - offX) / scale, sy = (gr.top - vr.top - offY) / scale;
    let sw = gr.width / scale, sh = gr.height / scale;
    sx = Math.max(0, sx); sy = Math.max(0, sy);
    sw = Math.min(sw, vw - sx); sh = Math.min(sh, vh - sy);
    return sw > 20 && sh > 20 ? { sx, sy, sw, sh } : null;
  }

  // Small copy of the frame, only used to tell whether the card is still.
  function grabCard() {
    const r = guideRect();
    if (!r) return false;
    cctx.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, card.width, card.height);
    return true;
  }

  function frameCheck() {
    tctx.drawImage(card, 0, 0, tiny.width, tiny.height);
    const d = tctx.getImageData(0, 0, tiny.width, tiny.height).data;
    let sum = 0, diff = 0;
    const g = new Float32Array(tiny.width * tiny.height);
    for (let i = 0; i < g.length; i++) { g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3; sum += g[i]; if (prevTiny) diff += Math.abs(g[i] - prevTiny[i]); }
    const moving = prevTiny ? diff / g.length > 20 : true;
    prevTiny = g;
    return { dark: sum / g.length < 35, moving };
  }

  // A sharp still of the card at the camera's full resolution, like a photo.
  function grabStill() {
    const r = guideRect();
    if (!r) return null;
    const scale = Math.min(2, Math.max(1, 1400 / r.sh));
    const color = document.createElement('canvas');
    color.width = Math.round(r.sw * scale); color.height = Math.round(r.sh * scale);
    color.getContext('2d').drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, color.width, color.height);
    const gray = document.createElement('canvas');
    gray.width = color.width; gray.height = color.height;
    const x = gray.getContext('2d');
    x.filter = 'grayscale(1) contrast(1.3)';
    x.drawImage(color, 0, 0);
    return { gray, color };
  }

  // The snapped card, frozen in the frame with a scanning line while it reads.
  function showShot(src) {
    let url = '';
    try { url = fit(src, 700).toDataURL('image/jpeg', 0.85); } catch {}
    if (!url) return;
    $('shotImg').src = url;
    $('shot').hidden = false;
    $('shot').classList.add('scanning');
  }
  function shotDone(keep) {
    $('shot').classList.remove('scanning');
    if (!keep) $('shot').hidden = true;
  }

  function cut(src, band, scale) {
    const [x, y, w, h] = band;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * w * scale)); c.height = Math.max(1, Math.round(src.height * h * scale));
    c.getContext('2d').drawImage(src, src.width * x, src.height * y, src.width * w, src.height * h, 0, 0, c.width, c.height);
    return c;
  }
  function fit(src, maxSide) {
    const k = Math.min(1, maxSide / Math.max(src.width, src.height));
    if (k === 1) return src;
    const c = document.createElement('canvas');
    c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  async function ocr(canvas, psm) {
    await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
    const { data } = await worker.recognize(canvas);
    return data;
  }

  // Read a still: the whole card for any text, then the strips where names and numbers sit.
  // whole = a photo where the card's position isn't known.
  async function readStill(src, whole) {
    const game = $('game').value;
    const all = await ocr(fit(src, whole ? 1800 : 1400), 3);
    let text = all.text || '';
    // The card's name is usually the biggest text on it.
    const big = (all.lines || [])
      .filter(l => (l.confidence ?? 100) > 35)
      .map(l => ({ n: P.extractName(l.text || ''), h: (l.bbox?.y1 ?? 0) - (l.bbox?.y0 ?? 0) }))
      .filter(l => l.n.length >= 3 && !/^[A-Z]{1,4}$/.test(l.n) && l.n.split(' ').length <= 5)
      .sort((a, b) => b.h - a.h)
      .slice(0, 4).map(l => l.n);
    const names = [];
    if (!whole) {
      const low = (await ocr(cut(src, BANDS.low, 1.5), 11)).text || '';
      text += '\n' + low;
      const c0 = P.extractCodes(low);
      if (game === 'onepiece' || c0.onepiece) names.push(P.extractName(low.replace(/\b(OP|ST|EB|PRB)\d{2}-\d{3}\b/g, '')));
      if (game !== 'riftbound' && game !== 'other') {
        const band = game === 'lorcana' ? BANDS.mid : BANDS.top;
        names.push(P.extractName((await ocr(cut(src, band, 1), 7)).text || ''));
      }
    }
    names.push(...big);
    const seen = new Set();
    const candidates = names.filter(n => n && n.length >= 3 && !seen.has(P.norm(n)) && seen.add(P.norm(n)));
    return { candidates, codes: P.extractCodes(text), text, lines: big };
  }

  // Look the card up by its printed code and by each name the reader found, then rank everything.
  // A code match only counts as sure when the name on the card agrees with it, because one
  // misread digit in the code points at a different card.
  async function cachedResolve(q) {
    const key = JSON.stringify([q.game, P.norm(q.name), q.codes]);
    let res = lookCache.get(key);
    if (!res) { res = await L.resolve(q); if (!res.errors.length) lookCache.set(key, res); }
    return res;
  }
  const hasCode = c => !!(c.ygo || c.onepiece || c.digimon || c.riftbound || (c.mtgSet && c.mtgNumber));

  async function lookupCandidates(cands, codes, game) {
    const names = cands.slice(0, 4);
    const pool = new Map(), errors = [];
    const add = (cards, score) => {
      for (const c0 of cards) {
        const c = { ...c0, _score: score ? score(c0) : (c0._score ?? 0) };
        const prev = pool.get(c.id);
        if (!prev || c._score > prev._score) pool.set(c.id, c);
      }
    };
    const agree = c => names.length ? Math.max(...names.map(n => P.nameScore(n, c.name))) : 1;

    if (hasCode(codes)) {
      const r = await cachedResolve({ name: '', codes, game });
      errors.push(...r.errors);
      if (r.cards.length) {
        add(r.cards, c => agree(c) + 0.05);
        const top = [...pool.values()].sort((x, y) => y._score - x._score)[0];
        if (top._score >= 0.75) return { cards: [...pool.values()].sort((x, y) => y._score - x._score), confident: true, errors };
      }
    }
    // Names only from here (keep n/total, which only nudges the ranking).
    const soft = codes.fraction ? { fraction: codes.fraction } : {};
    let confident = false;
    for (const name of names) {
      const r = await cachedResolve({ name, codes: soft, game });
      errors.push(...r.errors);
      add(r.cards);
      if (r.confident && r.cards.length) { confident = true; break; }
    }
    const cards = [...pool.values()].sort((x, y) => y._score - x._score);
    if (confident && cards[1] && cards[1]._score > cards[0]._score - 0.05 && cards[1].name !== cards[0].name) confident = false;
    return { cards: cards.slice(0, 8), confident, errors };
  }

  // ---------- Scan loop ----------
  // Watches a small copy of the video. Once the card is still, it snaps a full-size still and reads that.
  function resume() {
    scanning = true; steady = 0; prevTiny = null; prevTop = ''; shotDone(false); lastSnap = Date.now() - 800;
    $('pauseBtn').textContent = 'Pause';
    guide.classList.remove('found');
    setGuide('Hold one card inside the frame');
    if (!busy) loop();
  }
  function pause(msg) {
    scanning = false;
    $('pauseBtn').textContent = 'Resume';
    if (msg) setGuide(msg);
  }
  function setGuide(t) { $('guideText').textContent = t; }

  async function loop() {
    if (!scanning || busy) return;
    busy = true;
    try { await scanOnce(); } catch (e) { $('readout').textContent = 'Reader error: ' + (e?.message || e); }
    busy = false;
    if (scanning) setTimeout(loop, 120);
  }

  async function scanOnce() {
    if (document.hidden || !worker || !grabCard()) { await sleep(400); return; }
    const { dark, moving } = frameCheck();
    if (dark) { steady = 0; setGuide('Too dark, find more light'); await sleep(300); return; }
    steady = moving ? 0 : steady + 1;
    const since = Date.now() - lastSnap;
    // Snap once it's been still for a moment, or every few seconds anyway.
    if ((steady >= 2 && since > 1500) || since > 4000) { await snap(false); return; }
    if (moving) setGuide('Hold still for a moment…');
  }

  async function snap(manual) {
    if (!worker) { setGuide('The card reader is still loading'); return; }
    lastSnap = Date.now();
    const shot = grabStill();
    if (!shot) return;
    flash();
    showShot(shot.color);
    guide.classList.add('busy'); setGuide('Got it, scanning…');
    const thumb = thumbOf(shot.color);
    let r;
    try { r = await readStill(shot.gray, false); } catch (e) { shotDone(false); throw e; } finally { guide.classList.remove('busy'); lastSnap = Date.now(); }
    const ok = await handleRead(r, manual, thumb);
    shotDone(!!ok);
    lastSnap = Date.now();
  }

  function flash() {
    const f = $('flash'); f.classList.add('on');
    requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove('on')));
  }

  async function handleRead({ candidates, codes, text = '', lines = [] }, manual, thumb) {
    if (!scanning && !manual) return;
    const game = $('game').value;
    // Riftbound: match against the full card list on the phone first.
    const rb = riftboundLocal(text, lines, codes, game);
    if (rb) {
      const bits = [codes.riftbound && `${codes.riftbound.set.toUpperCase()} ${codes.riftbound.number}/${codes.riftbound.total}`, candidates[0] && `“${candidates[0]}”`].filter(Boolean);
      $('readout').textContent = 'Read: ' + (bits.join(' · ') || 'card text');
      const top = rb.cards[0];
      if (!manual && top.id === ignoreId && Date.now() < ignoreUntil) { setGuide('Show the next card'); return; }
      prevTop = top.id; currentThumb = thumb; lastRead = bits.join(' · ');
      found(top, rb.cards, !rb.confident);
      addTcgLink(top);
      return true;
    }
    const bits = [candidates[0] && `“${candidates[0]}”`, codes.ygo, codes.onepiece, codes.digimon,
      codes.riftbound && `${codes.riftbound.set.toUpperCase()} ${codes.riftbound.number}/${codes.riftbound.total}`,
      !codes.riftbound && codes.fraction && `${codes.fraction.number}/${codes.fraction.total}`,
      codes.mtgSet && `${codes.mtgSet.toUpperCase()} ${codes.mtgNumber || ''}`].filter(Boolean);
    $('readout').textContent = bits.length ? 'Read: ' + bits.join(' · ') : 'Couldn’t read any text. Move closer, add light, or tilt away from glare.';
    if (!bits.length) {
      if (manual) failSheet('Couldn’t read any text on that picture. Try more light, fill the frame with the card, or type the name.');
      else setGuide('Can’t read it yet, trying again…');
      return;
    }
    setGuide('Looking it up…');
    const res = await lookupCandidates(candidates, codes, game);
    if (!scanning && !manual) return;
    const top = res.cards[0];
    if (!top) {
      const msg = res.errors.length ? 'Can’t reach the card databases right now' : 'No match yet';
      if (manual) failSheet(res.errors.length ? 'Couldn’t reach the card databases. Check your connection.' : `No match for what I read (${bits.join(' · ')}). Try picking the game, or type the name.`);
      else setGuide(msg + ', trying again…');
      return;
    }
    if (!manual && top.id === ignoreId && Date.now() < ignoreUntil) { setGuide('Show the next card'); return; }
    // One snap per card: show what it found and stop snapping until Scan next card.
    prevTop = top.id;
    currentThumb = thumb; lastRead = bits.join(' · ');
    found(top, res.cards, !res.confident);
    return true;
  }

  // Use the on-phone Riftbound list when the game is Riftbound, or on Auto when a Riftbound
  // number was read or the name fits a Riftbound card very well.
  function riftboundLocal(text, lines, codes, game) {
    if (!window.RiftboundLocal || (game !== 'riftbound' && game !== 'auto')) return null;
    const code = codes.riftbound ? { set: codes.riftbound.set, number: codes.riftbound.number, total: codes.riftbound.total } : null;
    const r = RiftboundLocal.match({ text, lines, code });
    if (!r.cards.length) return null;
    if (game === 'auto' && !(code && r.cards[0]._score >= 1) && !(r.confident && r.score >= 0.92)) return null;
    return r;
  }
  // The card list has no TCGplayer product ids, so ask Riftcodex for the exact listing in the background.
  function addTcgLink(c) {
    if (!c.rbCode || c.tcgId || c._tcgTried) return;
    c._tcgTried = true;
    const [set, number] = c.rbCode.split('-');
    L._internal.riftboundByCode({ set, number }).then(list => {
      const hit = list.find(x => x.tcgId && P.nameScore(c.name.split(',')[0], x.name) >= 0.8);
      if (!hit) return;
      c.tcgId = hit.tcgId; c.tcgUrl = hit.tcgUrl;
      if (current === c) show(c, currentList, true);
    }).catch(() => {});
  }

  function failSheet(msg) {
    pause('Paused. Tap Resume to scan');
    $('result').innerHTML = `<p class="err">${esc(msg)}</p>`;
    $('choices').innerHTML = ''; $('sheet').hidden = false;
  }

  function found(c, list, unsure) {
    pause();
    guide.classList.add('found');
    setGuide(c.name);
    try { navigator.vibrate?.(60); } catch {}
    show(c, list);
    if (unsure && list.length > 1) showChoices(list.slice(1), 'Not right? Other matches');
  }

  function thumbOf(src) {
    const t = document.createElement('canvas'); t.width = 90; t.height = 126;
    t.getContext('2d').drawImage(src, 0, 0, t.width, t.height);
    try { return t.toDataURL('image/jpeg', 0.7); } catch { return ''; }
  }

  // ---------- A photo from the camera roll or the camera app ----------
  async function readPhoto(file) {
    pause('Reading your photo…');
    $('sheet').hidden = true; document.body.classList.remove('has-result');
    try {
      if (!worker) { setGuide('Loading the card reader…'); await loadOCR(); }
      const url = URL.createObjectURL(file);
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('Couldn’t open that picture')); i.src = url; });
      const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.3)'; x.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const color = document.createElement('canvas'); color.width = c.width; color.height = c.height;
      color.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      showShot(color);
      setGuide('Scanning your photo…');
      const r = await readStill(c, true);
      shotDone(!!(await handleRead(r, true, thumbOf(color))));
    } catch (e) {
      shotDone(false);
      failSheet('Couldn’t read that photo. ' + (e?.message || ''));
    }
  }

  // ---------- Prices from your own price helper (worker.js) ----------
  const HELPER = String(window.CARDSCAN_CONFIG?.priceHelper || '').replace(/\/+$/, '');
  const helperCache = new Map();
  function helperGet(path) {
    if (!HELPER || !/^https:\/\//.test(HELPER)) return Promise.reject(new Error('No price helper'));
    if (!helperCache.has(path)) {
      const p = fetch(HELPER + path).then(r => r.ok ? r.json() : r.json().catch(() => ({})).then(b => { throw new Error(b.error || 'HTTP ' + r.status); }));
      helperCache.set(path, p);
      p.catch(() => helperCache.delete(path));
    }
    return helperCache.get(path);
  }

  function loadHelperPrices(c) {
    if (!HELPER) return;
    if (c.game === 'Riftbound' && c.tcgId && !(c.prices || []).length && !c._helperTried) {
      c._helperTried = true;
      helperGet('/tcg/' + encodeURIComponent(c.tcgId)).then(d => {
        const prices = (d.prices || []).map(p => ({ label: p.printing || 'Normal', market: p.market ?? p.median ?? null, low: p.low ?? null }));
        if (!prices.length) return;
        c.prices = prices;
        c.priceNote = 'TCGplayer prices via TCG API' + (d.prices[0]?.asOf ? ', as of ' + d.prices[0].asOf : '');
        if (current === c) show(c, currentList, true);
      }).catch(() => {});
    }
    const box = $('ebayBox');
    if (!box) return;
    helperGet('/ebay?q=' + encodeURIComponent(L.ebayQuery(c))).then(d => {
      if (current !== c || !$('ebayBox')) return;
      $('ebayBox').innerHTML = renderGraded(d.items || []);
    }).catch(e => {
      if (current === c && $('ebayBox')) $('ebayBox').innerHTML = `<p class="note">Couldn’t load graded prices right now (${esc(e.message)}).</p>`;
    });
  }

  function renderGraded(items) {
    if (!items.length) return '<p class="note">No graded copies listed on eBay right now.</p>';
    const groups = new Map();
    for (const it of items) {
      const g = it.grade || 'Other graded';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(it);
    }
    const order = g => { const i = GRADES.indexOf(g); return i > 0 ? i : 50 + (g === 'Other graded' ? 50 : 0); };
    const rows = [...groups.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[1].length - b[1].length).slice(0, 8).map(([g, list]) => {
      list.sort((a, b) => a.price - b.price);
      const mid = list[Math.floor((list.length - 1) / 2)].price;
      return `<a class="grade" href="${esc(list[0].url)}" target="_blank" rel="noopener"><b>${esc(g)}</b><span>from ${money(list[0].price)}${list.length > 2 ? ' · typical ' + money(mid) : ''} · ${list.length} listed</span></a>`;
    }).join('');
    return `<div class="grades">${rows}</div><p class="note">Asking prices on eBay right now, not sold prices. Tap a grade to open its cheapest listing.</p>`;
  }

  // ---------- Prices through the user's own Claude page ----------
  const CLAUDE_PAGE = (window.CARDSCAN_CONFIG && window.CARDSCAN_CONFIG.claudePage) || '';
  function claudeText(c) {
    const where = [c.game, c.set, c.number ? '#' + c.number : ''].filter(Boolean).join(', ');
    return where ? `${c.name} (${where})` : c.name;
  }
  function copyForClaude(c) {
    const text = claudeText(c);
    const done = ok => { const n = $('claudeNote'); if (n) n.textContent = ok ? `Copied “${text}”. Paste it into the search box on your Claude page.` : `Type “${text}” into the search box on your Claude page.`; };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(() => done(true), () => done(oldCopy(text))); }
      else done(oldCopy(text));
    } catch (e) { done(false); }
  }
  function oldCopy(text) {
    try {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy'); t.remove(); return ok;
    } catch (e) { return false; }
  }

  // ---------- Result ----------
  function show(c, list = [c], quiet = false) {
    current = c; currentList = list;
    const sold = !!$('soldToggle')?.checked;
    const img = c.image ? `<img src="${esc(c.image)}" alt="${esc(c.name)}" referrerpolicy="no-referrer">` : (currentThumb ? `<img src="${esc(currentThumb)}" alt="">` : '<img alt="">');
    const tags = [c.game, c.rarity].filter(Boolean).map(t => `<span class="tag">${esc(t)}</span>`).join('');
    const sub = [c.set, c.number ? '#' + c.number : ''].filter(Boolean).join(' · ');
    const prices = (c.prices || []).slice(0, 6).map(p => `<div class="stat"><b>${money(p.market ?? p.low)}</b><span>${esc(p.label)}${p.market != null && p.low != null ? ' · low ' + money(p.low) : p.market == null ? ' · lowest' : ' · market'}</span></div>`).join('');
    $('result').innerHTML = `
      <div class="card">${img}<div>${tags}<p class="name">${esc(c.name)}</p><p class="sub">${esc(sub)}</p></div></div>
      ${prices ? `<div class="prices">${prices}</div>` : ''}
      <p class="note">${esc(c.priceNote || '')}</p>
      ${lastRead ? `<p class="note">I read: ${esc(lastRead)}</p>` : ''}
      <a class="btn alt" href="${esc(c.tcgUrl)}" target="_blank" rel="noopener">See listings on TCGplayer</a>
      ${CLAUDE_PAGE ? `<a class="btn claude" id="claudeBtn" href="${esc(CLAUDE_PAGE)}" target="_blank" rel="noopener">Get prices with Claude</a><p class="note" id="claudeNote">Copies the card's name and opens your Claude card scanner. Paste it into the search box there.</p>` : ''}
      <h3>Graded copies on eBay</h3>
      ${HELPER ? '<div id="ebayBox"><p class="note">Loading graded prices…</p></div><p class="note">Or search eBay yourself:</p>' : ''}
      <label class="toggle"><input type="checkbox" id="soldToggle" ${sold ? 'checked' : ''}> Sold listings</label>
      <div class="chips">${GRADES.map(g => `<a href="${esc(L.ebayGraded(c, g, sold))}" target="_blank" rel="noopener">${esc(g || 'All graded')}</a>`).join('')}</div>
      <div class="row"><button class="btn hot" id="nextBtn">Scan next card</button><button class="btn alt" id="wrongBtn">Not this card</button></div>`;
    if (!quiet) $('choices').innerHTML = '';
    $('sheet').hidden = false;
    $('soldToggle').addEventListener('change', () => show(current, currentList, true));
    $('nextBtn').addEventListener('click', nextCard);
    if ($('claudeBtn')) $('claudeBtn').addEventListener('click', () => copyForClaude(c));
    $('wrongBtn').addEventListener('click', () => showChoices(currentList.filter(x => x !== current), 'Other matches'));
    document.body.classList.add('has-result');
    loadHelperPrices(c);
    if (quiet) { saveHistory(c); return; }
    $('sheet').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    saveHistory(c);
  }

  function showChoices(list, title) {
    const items = list.slice(0, 8).map((c, i) => `<button data-i="${i}">${c.image ? `<img src="${esc(c.image)}" alt="" referrerpolicy="no-referrer">` : '<img alt="">'}<div><b>${esc(c.name)}</b><span>${esc([c.game, c.set, c.number].filter(Boolean).join(' · '))}</span></div></button>`).join('');
    $('choices').innerHTML = `<h3>${esc(title)}</h3>${items || '<p class="note">No other matches. Try typing the name above, or pick the game first.</p>'}`;
    $('choices').querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => show(list[+b.dataset.i], [list[+b.dataset.i], ...currentList.filter(x => x !== list[+b.dataset.i])])));
    $('sheet').hidden = false;
  }

  function nextCard() {
    if (current) { ignoreId = current.id; ignoreUntil = Date.now() + 5000; }
    $('sheet').hidden = true;
    document.body.classList.remove('has-result');
    window.scrollTo({ top: 0 });
    resume();
  }

  // ---------- Typed search ----------
  async function typedSearch(q) {
    q = q.trim(); if (!q) return;
    pause('Searching…');
    const codes = P.extractCodes(q.toUpperCase());
    const name = q.replace(/\b[A-Z0-9]{2,5}-[A-Z]{0,2}\d{2,3}\b/gi, '').replace(/\b\d+\s*\/\s*\d+\b/, '').trim();
    let res = null;
    const g = $('game').value;
    if (window.RiftboundLocal && (g === 'riftbound' || g === 'auto')) {
      const rb = RiftboundLocal.match({ text: name, lines: [name], code: codes.riftbound || null });
      if (rb.cards.length && (g === 'riftbound' || (rb.confident && rb.score >= 0.92))) res = { cards: rb.cards, confident: rb.confident, errors: [] };
    }
    if (!res) res = await L.resolve({ name, codes, game: g });
    if (!res.cards.length) {
      $('result').innerHTML = `<p class="err">${res.errors.length ? 'Couldn’t reach the card databases. Check your connection.' : 'No match. Check the spelling, or pick the game.'}</p>`;
      $('choices').innerHTML = ''; $('sheet').hidden = false;
      setGuide('Paused'); return;
    }
    currentThumb = ''; lastRead = ''; shotDone(false);
    show(res.cards[0], res.cards);
    addTcgLink(res.cards[0]);
    if (res.cards.length > 1 && !res.confident) showChoices(res.cards.slice(1), 'Did you mean');
    setGuide('Paused. Tap Resume to scan');
  }

  // ---------- History ----------
  function loadHistory() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } }
  function saveHistory(c) {
    try {
      const keep = { ...c }; delete keep._score;
      const h = loadHistory().filter(x => x.card.id !== c.id);
      h.unshift({ card: keep, thumb: c.image ? '' : currentThumb, at: Date.now() });
      localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 30)));
    } catch {}
    renderHistory();
  }
  function renderHistory() {
    const h = loadHistory();
    $('history').hidden = !h.length;
    $('histList').innerHTML = h.map((x, i) => {
      const src = x.card.image || (/^data:image\/jpeg;base64,/.test(x.thumb || '') ? x.thumb : '');
      const p = (x.card.prices || [])[0];
      return `<button data-i="${i}">${src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer">` : '<img alt="">'}<div><b>${esc(x.card.name)}</b><span>${esc([x.card.game, x.card.number, p ? money(p.market ?? p.low) : ''].filter(Boolean).join(' · '))}</span></div></button>`;
    }).join('');
  }
  $('histList').addEventListener('click', e => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    const x = loadHistory()[+b.dataset.i]; if (!x) return;
    pause('Paused. Tap Resume to scan');
    currentThumb = x.thumb || ''; lastRead = ''; shotDone(false);
    show(x.card, [x.card]);
  });

  // ---------- Wiring ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try { const g = localStorage.getItem(GKEY); if (g) $('game').value = g; } catch {}
  $('game').addEventListener('change', () => { try { localStorage.setItem(GKEY, $('game').value); } catch {} prevTop = ''; });
  $('snapBtn').addEventListener('click', () => { if (busy) { setGuide('Reading, one moment…'); return; } { busy = true; snap(true).catch(e => failSheet('Reader error: ' + (e?.message || e))).finally(() => { busy = false; if (scanning) loop(); }); } });
  $('photo').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readPhoto(f); });
  $('startBtn').addEventListener('click', startCamera);
  $('pauseBtn').addEventListener('click', () => scanning ? pause('Paused') : ( $('sheet').hidden = true, document.body.classList.remove('has-result'), resume()));
  $('searchForm').addEventListener('submit', e => { e.preventDefault(); $('q').blur(); typedSearch($('q').value); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && scanning && !busy) loop(); });
  renderHistory();
  if (typeof Tesseract === 'undefined') showStart('The card reader didn’t load. Check your connection and reload the page.', false);
  else startCamera();
})();
