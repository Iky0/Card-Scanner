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
  const card = document.createElement('canvas'); card.width = 720; card.height = 1006;
  const cctx = card.getContext('2d', { willReadFrequently: true });
  const tiny = document.createElement('canvas'); tiny.width = 24; tiny.height = 34;
  const tctx = tiny.getContext('2d', { willReadFrequently: true });

  let worker = null, scanning = false, busy = false, prevTiny = null;
  let lastKey = '', lastRes = null, streak = { id: '', n: 0 }, ignoreId = '', ignoreUntil = 0;
  let current = null, currentList = [], currentThumb = '';

  // ---------- Camera ----------
  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      showStart('The camera only works when this page is opened over https, for example from GitHub Pages.', false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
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
  function grabCard() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return false;
    const vr = video.getBoundingClientRect(), gr = guide.getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh);
    const offX = (vr.width - vw * scale) / 2, offY = (vr.height - vh * scale) / 2;
    const sx = (gr.left - vr.left - offX) / scale, sy = (gr.top - vr.top - offY) / scale;
    const sw = gr.width / scale, sh = gr.height / scale;
    cctx.filter = 'grayscale(1) contrast(1.25)';
    cctx.drawImage(video, sx, sy, sw, sh, 0, 0, card.width, card.height);
    cctx.filter = 'none';
    return true;
  }

  // Skip frames while the card is moving or the picture is too dark.
  function frameCheck() {
    tctx.drawImage(card, 0, 0, tiny.width, tiny.height);
    const d = tctx.getImageData(0, 0, tiny.width, tiny.height).data;
    let sum = 0, diff = 0;
    const g = new Float32Array(tiny.width * tiny.height);
    for (let i = 0; i < g.length; i++) { g[i] = d[i * 4]; sum += g[i]; if (prevTiny) diff += Math.abs(g[i] - prevTiny[i]); }
    const moving = prevTiny ? diff / g.length > 14 : true;
    prevTiny = g;
    return { dark: sum / g.length < 35, moving };
  }

  function bandCanvas(band, scale) {
    const [x, y, w, h] = band;
    const c = document.createElement('canvas');
    c.width = Math.round(card.width * w * scale); c.height = Math.round(card.height * h * scale);
    c.getContext('2d').drawImage(card, card.width * x, card.height * y, card.width * w, card.height * h, 0, 0, c.width, c.height);
    return c;
  }

  async function ocr(canvas, psm) {
    await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
    const { data } = await worker.recognize(canvas);
    return data.text || '';
  }

  // ---------- Scan loop ----------
  function resume() {
    scanning = true; streak = { id: '', n: 0 }; prevTiny = null;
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
    if (scanning) setTimeout(loop, 250);
  }

  async function scanOnce() {
    if (document.hidden || !worker || !grabCard()) { await sleep(400); return; }
    const { dark, moving } = frameCheck();
    if (dark) { setGuide('Too dark, find more light'); await sleep(300); return; }
    if (moving) { setGuide('Hold steady…'); await sleep(150); return; }
    guide.classList.add('busy'); setGuide('Reading…');
    const game = $('game').value;
    const nameBand = game === 'lorcana' ? BANDS.mid : BANDS.top;
    const lowText = await ocr(bandCanvas(BANDS.low, 2), 11);
    const codes = P.extractCodes(lowText);
    let name = '';
    if (game === 'onepiece' || codes.onepiece) name = P.extractName(lowText.replace(/\b(OP|ST|EB|PRB)\d{2}-\d{3}\b/g, ''));
    else name = P.extractName(await ocr(bandCanvas(nameBand, 1.5), 7));
    guide.classList.remove('busy');
    if (!scanning) return;
    const bits = [name && `“${name}”`, codes.ygo, codes.onepiece, codes.digimon, codes.fraction && `${codes.fraction.number}/${codes.fraction.total}`, codes.mtgSet && `${codes.mtgSet.toUpperCase()} ${codes.mtgNumber || ''}`].filter(Boolean);
    $('readout').textContent = bits.length ? 'Read: ' + bits.join(' · ') : 'Can’t read text yet. Move closer or tilt away from glare.';
    if (!bits.length) { setGuide('Hold one card inside the frame'); return; }

    const key = JSON.stringify([game, P.norm(name), codes]);
    let res = lastRes;
    if (key !== lastKey) {
      setGuide('Looking it up…');
      res = await L.resolve({ name, codes, game });
      lastKey = key; lastRes = res;
    }
    if (!scanning) return;
    const top = res.cards[0];
    if (!top) {
      setGuide(res.errors.length ? 'Can’t reach the card databases right now' : 'Not found yet, keep it steady');
      return;
    }
    if (top.id === ignoreId && Date.now() < ignoreUntil) { setGuide('Show the next card'); return; }
    streak = streak.id === top.id ? { id: top.id, n: streak.n + 1 } : { id: top.id, n: 1 };
    const isCode = !!(codes.ygo || codes.onepiece || codes.digimon || (codes.mtgSet && codes.mtgNumber));
    if (res.confident && (isCode || streak.n >= 2)) found(top, res.cards);
    else setGuide(`Is it ${top.name}? Hold steady…`);
  }

  function found(c, list) {
    pause();
    guide.classList.add('found');
    setGuide(c.name);
    try { navigator.vibrate?.(60); } catch {}
    currentThumb = thumbFromCard();
    show(c, list);
  }

  function thumbFromCard() {
    const t = document.createElement('canvas'); t.width = 90; t.height = 126;
    t.getContext('2d').drawImage(card, 0, 0, t.width, t.height);
    try { return t.toDataURL('image/jpeg', 0.7); } catch { return ''; }
  }

  // ---------- Result ----------
  function show(c, list = [c]) {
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
      <a class="btn" href="${esc(c.tcgUrl)}" target="_blank" rel="noopener">Open on TCGplayer</a>
      <h3>Graded copies on eBay</h3>
      <label class="toggle"><input type="checkbox" id="soldToggle" ${sold ? 'checked' : ''}> Sold listings</label>
      <div class="chips">${GRADES.map(g => `<a href="${esc(L.ebayGraded(c, g, sold))}" target="_blank" rel="noopener">${esc(g || 'All graded')}</a>`).join('')}</div>
      <div class="row"><button class="btn hot" id="nextBtn">Scan next card</button><button class="btn alt" id="wrongBtn">Not this card</button></div>`;
    $('choices').innerHTML = '';
    $('sheet').hidden = false;
    $('soldToggle').addEventListener('change', () => show(current, currentList));
    $('nextBtn').addEventListener('click', nextCard);
    $('wrongBtn').addEventListener('click', () => showChoices(currentList.filter(x => x !== current), 'Other matches'));
    document.body.classList.add('has-result');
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
    lastKey = ''; lastRes = null;
    resume();
  }

  // ---------- Typed search ----------
  async function typedSearch(q) {
    q = q.trim(); if (!q) return;
    pause('Searching…');
    const codes = P.extractCodes(q.toUpperCase());
    const name = q.replace(/\b[A-Z0-9]{2,5}-[A-Z]{0,2}\d{2,3}\b/gi, '').replace(/\b\d+\s*\/\s*\d+\b/, '').trim();
    const res = await L.resolve({ name, codes, game: $('game').value });
    if (!res.cards.length) {
      $('result').innerHTML = `<p class="err">${res.errors.length ? 'Couldn’t reach the card databases. Check your connection.' : 'No match. Check the spelling, or pick the game.'}</p>`;
      $('choices').innerHTML = ''; $('sheet').hidden = false;
      setGuide('Paused'); return;
    }
    currentThumb = '';
    show(res.cards[0], res.cards);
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
    currentThumb = x.thumb || '';
    show(x.card, [x.card]);
  });

  // ---------- Wiring ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try { const g = localStorage.getItem(GKEY); if (g) $('game').value = g; } catch {}
  $('game').addEventListener('change', () => { try { localStorage.setItem(GKEY, $('game').value); } catch {} lastKey = ''; streak = { id: '', n: 0 }; });
  $('startBtn').addEventListener('click', startCamera);
  $('pauseBtn').addEventListener('click', () => scanning ? pause('Paused') : ( $('sheet').hidden = true, document.body.classList.remove('has-result'), resume()));
  $('searchForm').addEventListener('submit', e => { e.preventDefault(); $('q').blur(); typedSearch($('q').value); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && scanning && !busy) loop(); });
  renderHistory();
  if (typeof Tesseract === 'undefined') showStart('The card reader didn’t load. Check your connection and reload the page.', false);
  else startCamera();
})();
