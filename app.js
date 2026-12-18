// Live card scanner: camera -> OCR of the card's name and number -> free card databases -> prices and links.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (typeof n === 'number' && isFinite(n)) ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const P = window.CardParse, L = window.CardLookup;
  const GRADES = ['', 'PSA 10', 'PSA 9', 'BGS 9.5', 'CGC 10', 'TAG 10'];
  const HKEY = 'cardscan.history.v1', GKEY = 'cardscan.game', LKEY = 'cardscan.list.v1';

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
  let lastAdded = null; // the card the last scan added to the list, so a correction can swap it

  // ---------- Camera ----------
  let stream = null, opening = null, restarts = 0, darkSince = 0;
  async function openStream() {
    if (opening) return opening;
    opening = (async () => {
      try { stream?.getTracks().forEach(t => t.stop()); } catch {}
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
      const track = stream.getVideoTracks()[0];
      try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
      track.addEventListener('ended', () => { if (scanning) ensureCamera(); });
      video.srcObject = stream;
      await video.play().catch(() => {});
      await framesReady(3000);
    })();
    try { await opening; } finally { opening = null; }
  }
  // Wait until the video is showing real frames.
  async function framesReady(ms) {
    const t0 = Date.now();
    while ((!video.videoWidth || video.readyState < 2) && Date.now() - t0 < ms) await sleep(100);
    return !!video.videoWidth && video.readyState >= 2;
  }
  // iPhone Safari can stop or freeze the camera while the result sheet is open, which leaves a
  // black frame. Before scanning again, check the camera is live and restart it if not.
  async function ensureCamera() {
    if (!navigator.mediaDevices?.getUserMedia || $('startBox').hidden === false && !stream) return;
    const track = stream && stream.getVideoTracks()[0];
    try {
      if (!track || track.readyState === 'ended' || track.muted) { await openStream(); return; }
      if (video.srcObject !== stream) video.srcObject = stream;
      if (video.paused || video.ended) await video.play().catch(() => {});
      if (!(await framesReady(1500))) await openStream();
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      showStart(denied ? 'Camera access is off. In Safari, tap aA in the address bar, then Website Settings, and allow Camera.' : 'The camera stopped. Tap Start camera.', true);
    }
  }

  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      showStart('The camera only works when this page is opened over https, for example from GitHub Pages.', false);
      return;
    }
    try {
      await openStream();
      $('startBox').hidden = true;
      setGuide('Loading the card reader…');
      if (window.RiftboundLocal) RiftboundLocal.loadArt();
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
  // A strip of the card made easier to read: stretched contrast, and for small print
  // black-and-white with dark text on white, plus a white margin (the reader likes one).
  function cleanStrip(src, band, wantH, bw) {
    const bh = src.height * band[3], bwid = src.width * band[2];
    const scale = Math.max(1, Math.min(3, wantH / bh, (bw ? 3400 : 2200) / bwid));
    const c = cut(src, band, scale);
    const x = c.getContext('2d', { willReadFrequently: true });
    const im = x.getImageData(0, 0, c.width, c.height), d = im.data, n = d.length / 4;
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) hist[d[i * 4]]++;
    // For a plain strip, stretch so the darkest 2% are black and the lightest 2% white.
    let lo = 0, hi = 255, acc = 0;
    for (; lo < 255 && (acc += hist[lo]) < n * 0.02; lo++);
    acc = 0; for (; hi > 0 && (acc += hist[hi]) < n * 0.02; hi--);
    // (Black and white works from the plain grey: stretching first would also stretch the grain.)
    const k = bw ? 1 : 255 / Math.max(1, hi - lo), base = bw ? 0 : lo;
    const v = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) v[i] = (d[i * 4] - base) * k;
    if (bw) {
      // Black and white by comparing each pixel with its neighbourhood (Bradley's method),
      // which copes with glare and shadow across the strip, unlike one threshold for all of it.
      const W = c.width, H = c.height, r = Math.max(4, Math.round(H * 0.3));
      const I = new Float64Array((W + 1) * (H + 1));
      for (let y = 0; y < H; y++) {
        let row = 0;
        for (let xx = 0; xx < W; xx++) { row += v[y * W + xx]; I[(y + 1) * (W + 1) + xx + 1] = I[y * (W + 1) + xx + 1] + row; }
      }
      const out = new Uint8ClampedArray(n);
      let dark = 0;
      for (let y = 0; y < H; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
        for (let xx = 0; xx < W; xx++) {
          const x0 = Math.max(0, xx - r), x1 = Math.min(W, xx + r + 1);
          const sum = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
          const black = v[y * W + xx] * (y1 - y0) * (x1 - x0) <= sum * 0.85;
          out[y * W + xx] = black ? 0 : 255; if (black) dark++;
        }
      }
      if (dark > n * 0.5) for (let i = 0; i < n; i++) out[i] = 255 - out[i]; // light text on a dark strip
      v.set(out);
    }
    for (let i = 0; i < n; i++) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v[i]; d[i * 4 + 3] = 255; }
    x.putImageData(im, 0, 0);
    const pad = Math.round(c.height * 0.25);
    const out = document.createElement('canvas');
    out.width = c.width + pad * 2; out.height = c.height + pad * 2;
    const o = out.getContext('2d'); o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height); o.drawImage(c, pad, pad);
    return out;
  }
  // Where each game prints its name and its number or code (x, y, w, h as parts of the card).
  const NAME_BAND = {
    pokemon: [0.05, 0.025, 0.66, 0.075], mtg: [0.05, 0.035, 0.72, 0.07], ygo: [0.05, 0.03, 0.78, 0.085],
    lorcana: BANDS.mid, onepiece: [0.06, 0.80, 0.88, 0.10], digimon: [0.10, 0.80, 0.80, 0.10]
  };
  const CODE_BAND = {
    pokemon: [0.00, 0.875, 1.00, 0.11], ygo: [0.45, 0.70, 0.55, 0.08], onepiece: [0.40, 0.87, 0.60, 0.13],
    mtg: [0.00, 0.88, 0.65, 0.12], lorcana: [0.00, 0.90, 0.60, 0.10], riftbound: [0.00, 0.88, 0.65, 0.12]
  };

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

  // Where the card sits in a still, as parts of it, or null when its edges can't be found
  // (or it fills the still already).
  function cardBox(src) {
    const F = window.CardFind;
    if (!F) return null;
    try {
      const k = Math.min(1, 480 / src.height);
      const s = document.createElement('canvas');
      s.width = Math.max(1, Math.round(src.width * k)); s.height = Math.max(1, Math.round(src.height * k));
      const x = s.getContext('2d', { willReadFrequently: true });
      x.drawImage(src, 0, 0, s.width, s.height);
      const d = x.getImageData(0, 0, s.width, s.height).data, n = s.width * s.height;
      const g = new Uint8Array(n);
      for (let i = 0; i < n; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
      const r = F.find(g, s.width, s.height);
      if (!r) return null;
      const m = 0.01, x0 = Math.max(0, r.x - m), y0 = Math.max(0, r.y - m);
      return { x: x0, y: y0, w: Math.min(1 - x0, r.w + 2 * m), h: Math.min(1 - y0, r.h + 2 * m) };
    } catch { return null; }
  }
  function cropTo(src, b) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * b.w)); c.height = Math.max(1, Math.round(src.height * b.h));
    c.getContext('2d').drawImage(src, src.width * b.x, src.height * b.y, src.width * b.w, src.height * b.h, 0, 0, c.width, c.height);
    return c;
  }
  // 6 x 8 average colours of the card (red, green, blue for each cell), as tools/riftbound_art.py makes them.
  function colourGrid(src) {
    try {
      const W = 60, H = 80, c = document.createElement('canvas');
      c.width = W; c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      x.drawImage(src, 0, 0, W, H);
      const d = x.getImageData(0, 0, W, H).data, out = new Uint8Array(6 * 8 * 3);
      for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 6; gx++) {
        const acc = [0, 0, 0];
        for (let y = gy * 10; y < gy * 10 + 10; y++) for (let xx = gx * 10; xx < gx * 10 + 10; xx++) {
          const i = (y * W + xx) * 4; acc[0] += d[i]; acc[1] += d[i + 1]; acc[2] += d[i + 2];
        }
        for (let ch = 0; ch < 3; ch++) out[(gy * 6 + gx) * 3 + ch] = Math.round(acc[ch] / 100);
      }
      return out;
    } catch { return null; }
  }

  // Read a still: the whole card for any text, then the strips where names and numbers sit.
  // whole = a photo where the card's position isn't known.
  async function readStill(src, whole, color) {
    const game = $('game').value;
    // Find the card's own edges and read from it alone, so the name bar and the number are
    // where the strips expect them even when the card is held smaller than the frame.
    const box = cardBox(src);
    if (box) { src = cropTo(src, box); if (color) color = cropTo(color, box); whole = false; }
    // A tiny colour grid of the card, to tell printings with different art apart.
    const sig = color && (box || !whole) ? colourGrid(color) : null;
    const all = await ocr(fit(src, whole ? 1800 : 1400), 3);
    let text = all.text || '';
    // On Auto, work out the game from the card's own text, fresh on every scan.
    const guess = game === 'auto' ? (P.detectGame(text).game || 'auto') : game;
    // The card's name is usually the biggest text on it.
    const bigLines = (all.lines || [])
      .filter(l => (l.confidence ?? 100) > 35 && !/evolves\s+from/i.test(l.text || ''))
      .map(l => ({ raw: (l.text || '').trim(), n: P.extractName(l.text || ''), h: (l.bbox?.y1 ?? 0) - (l.bbox?.y0 ?? 0) }))
      .filter(l => l.n.length >= 3 && !/^[A-Z]{1,4}$/.test(l.n) && l.n.split(' ').length <= 5)
      .sort((a, b) => b.h - a.h)
      .slice(0, 4);
    const big = bigLines.map(l => l.n), bigRaw = bigLines.map(l => l.raw);
    // On a Pokémon card the name sits on the line with the HP; attack names don't, so that line comes first.
    const hpLine = (all.lines || []).map(l => (l.text || '').trim())
      .map(t => t.match(/^(.*?)\b(?:H\s*P\s*[0-9OoIl|]{2,3}|[0-9OoIl|]{2,3}\s*H\s*P)\b/))
      .map(m => m && m[1].replace(/\b(basic|stage\s*[12il]?)\b/gi, ' ').replace(/[^A-Za-zÀ-ÿ' .-]/g, ' ').replace(/\s+/g, ' ').trim())
      .find(t => t && t.length >= 3) || '';
    const names = [];
    // Text from the strips where the name is printed, for checking against the game's card list.
    const focus = [];
    let codeText = '';
    if (!whole) {
      // The number or code, read big and in black and white.
      codeText = (await ocr(cleanStrip(src, CODE_BAND[guess] || [0.00, 0.865, 1.00, 0.125], 160, true), 11)).text || '';
      text += '\n' + codeText;
      // Games with the name low on the card, or not worked out yet: the whole lower part too.
      if (!NAME_BAND[guess] || guess === 'onepiece' || guess === 'digimon') {
        const low = (await ocr(cut(src, BANDS.low, 1.5), 11)).text || '';
        text += '\n' + low;
        const c0 = P.extractCodes(low);
        if (guess === 'onepiece' || c0.onepiece) names.push(P.extractName(low.replace(/\b(OP|ST|EB|PRB)\d{2}-\d{3}\b/g, '')));
      }
      if (guess !== 'riftbound' && guess !== 'other') {
        const band = NAME_BAND[guess] || BANDS.top;
        let nameText = ((await ocr(cleanStrip(src, band, 150, false), 7)).text || '').trim();
        // Nothing useful: try again in black and white.
        if ((nameText.match(/[A-Za-z]/g) || []).length < 3) nameText = ((await ocr(cleanStrip(src, band, 150, true), 7)).text || '').trim();
        if (nameText) focus.push(nameText.replace(/\s+/g, ' '));
        names.push(P.extractName(nameText));
      }
    }
    if (hpLine) { focus.splice(focus.length ? 1 : 0, 0, hpLine); names.unshift(hpLine); }
    // Big lines that look like attacks ("Poison Jab 30") count less than the name bar, so they go last.
    const attack = t => /\b\d{2,3}\s*[+x×]?\s*$/.test(t) && !/\bH\s*P\b/i.test(t);
    focus.push(...bigRaw.filter(t => !attack(t)), ...bigRaw.filter(attack));
    names.push(...big);
    const seen = new Set();
    const candidates = names.filter(n => n && n.length >= 3 && !seen.has(P.norm(n)) && seen.add(P.norm(n)));
    const codes = P.extractCodes(text);
    const detected = game === 'auto' ? P.detectGame(text, codes).game : '';
    return { candidates, codes, text, lines: big, detected, focus, codeText, sig };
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
    restarts = 0; darkSince = 0; lastRead = '';
    $('readout').textContent = '';
    setPaused(false);
    guide.classList.remove('found', 'busy');
    // A read that got stuck (a lookup that never answered) shouldn't block scanning forever.
    if (busy && Date.now() - busySince > 20000) busy = false;
    setGuide('Starting the camera…');
    ensureCamera().then(() => {
      if (!scanning) return;
      setGuide('Hold one card inside the frame');
      if (!busy) loop();
    });
  }
  function pause(msg) {
    scanning = false;
    setPaused(true);
    if (msg) setGuide(msg);
  }
  const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.5" height="14" rx="1"/><rect x="14" y="5" width="3.5" height="14" rx="1"/></svg>';
  const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a.8.8 0 0 0 1.2.7l10.4-6.5a.8.8 0 0 0 0-1.4L9.2 4.8A.8.8 0 0 0 8 5.5z"/></svg>';
  function setPaused(p) {
    const b = $('pauseBtn');
    b.innerHTML = p ? PLAY_SVG : PAUSE_SVG;
    b.setAttribute('aria-label', p ? 'Resume scanning' : 'Pause');
    document.body.classList.toggle('paused', p);
  }
  function setGuide(t) { $('guideText').textContent = t; }

  let busySince = 0;
  async function loop() {
    if (!scanning || busy) return;
    busy = true; busySince = Date.now();
    try { await scanOnce(); } catch (e) { $('readout').textContent = 'Reader error: ' + (e?.message || e); }
    busy = false;
    if (scanning) setTimeout(loop, 120);
  }

  async function scanOnce() {
    if (document.hidden || !worker || !grabCard()) { await sleep(400); return; }
    const { dark, moving } = frameCheck();
    if (dark) {
      steady = 0;
      // A black frame that stays black is usually a frozen camera, not a dark room: restart it (twice at most).
      if (!darkSince) darkSince = Date.now();
      if (Date.now() - darkSince > 2500 && restarts < 2) { restarts++; darkSince = 0; setGuide('Restarting the camera…'); await openStream().catch(() => {}); return; }
      setGuide('Too dark, find more light'); await sleep(300); return;
    }
    darkSince = 0;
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
    try { r = await readStill(shot.gray, false, shot.color); } catch (e) { shotDone(false); throw e; } finally { guide.classList.remove('busy'); lastSnap = Date.now(); }
    const ok = await handleRead(r, manual, thumb);
    shotDone(!!ok);
    lastSnap = Date.now();
  }

  function flash() {
    const f = $('flash'); f.classList.add('on');
    requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove('on')));
  }

  async function handleRead({ candidates, codes, text = '', lines = [], detected = '', focus = [], codeText = '', sig = null }, manual, thumb) {
    if (!scanning && !manual) return;
    const picked = $('game').value;
    // On Auto, use the game this card's text points to; if that finds nothing, try every game.
    const game = picked === 'auto' && detected ? detected : picked;
    // Riftbound: match against the full card list on the phone first.
    // Even when the text looked like another game, a Riftbound number that agrees with the name wins.
    // The Riftbound art grids (first scan only downloads them; don't wait long).
    if (sig && window.RiftboundLocal && (game === 'riftbound' || picked === 'auto')) await Promise.race([RiftboundLocal.loadArt(), sleep(3000)]);
    const rb = riftboundLocal(text, lines, codes, game, false, sig) || (picked === 'auto' && game !== 'auto' && game !== 'riftbound' ? riftboundLocal(text, lines, codes, 'auto', true, sig) : null);
    const GAME = { pokemon: 'Pokémon', mtg: 'Magic', ygo: 'Yu-Gi-Oh!', lorcana: 'Lorcana', riftbound: 'Riftbound', onepiece: 'One Piece', digimon: 'Digimon' };
    const looks = picked === 'auto' && detected ? ` · looks like ${GAME[detected] || detected}` : '';
    if (rb) {
      const bits = [codes.riftbound && `${codes.riftbound.set.toUpperCase()} ${codes.riftbound.number}/${codes.riftbound.total}`, candidates[0] && `“${candidates[0]}”`].filter(Boolean);
      $('readout').textContent = 'Read: ' + (bits.join(' · ') || 'card text') + (picked === 'auto' ? ' · Riftbound' : '');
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
    $('readout').textContent = bits.length ? 'Read: ' + bits.join(' · ') + looks : 'Couldn’t read any text. Move closer, add light, or tilt away from glare.';
    if (!bits.length) {
      if (manual) failSheet('Couldn’t read any text on that picture. Try more light, fill the frame with the card, or type the name.');
      else setGuide('Can’t read it yet, trying again…');
      return;
    }
    setGuide('Looking it up…');
    // Check the name (and for Pokémon the number) against the game's full card list first,
    // so the lookups start from a real card name instead of the raw reading.
    const local = await localNames(game, focus.length ? focus : candidates, codes, codeText, text);
    let lookGame = game, lookCodes = codes, lookNames = candidates;
    if (local) {
      lookGame = local.game;
      lookNames = [local.name, ...(local.others || []).slice(0, 2), ...candidates];
      if (local.fraction) lookCodes = { ...codes, fraction: local.fraction };
      bits.push(`checked: ${local.name}${local.fraction ? ' ' + local.fraction.number + '/' + local.fraction.total : ''}`);
      $('readout').textContent = 'Read: ' + bits.join(' · ') + looks;
    }
    let res = await lookupCandidates(lookNames, lookCodes, lookGame);
    if (!res.cards.length && lookGame !== picked) res = await lookupCandidates(lookNames, lookCodes, picked);
    if (local) {
      const agrees = res.cards[0] && P.nameScore(local.name, res.cards[0].name) >= 0.95;
      if (agrees && local.confident) res.confident = true;
      // The databases didn't answer or found something else: use the card list's own entry.
      if (!agrees && local.cards && local.cards.length) {
        const same = res.cards.filter(c => P.nameScore(local.name, c.name) >= 0.95);
        res = same.length ? { ...res, cards: [...same, ...res.cards.filter(c => !same.includes(c))], confident: res.confident || local.confident }
          : { ...res, cards: [...local.cards, ...res.cards], confident: local.confident };
      }
      if (!res.cards.length && local.confident) res = { cards: [L.linkOnly(GAME[local.game] || local.game, local.name, local.code || '')], confident: true, errors: res.errors };
    }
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

  // The game's full card list, on the phone. Returns { game, name, confident, fraction, cards, others, code } or null.
  async function localNames(game, focus, codes, codeText = '', text = '') {
    const N = window.CardNames;
    if (!N || !focus.length) return null;
    try {
      if (game === 'pokemon' || (game === 'auto' && !codes.riftbound)) {
        // Try each way the small number could be read; keep the one that's a real card with this name.
        let r = null;
        const guesses = [...P.fractionGuesses(codeText), ...P.fractionGuesses(text)];
        for (const g of guesses) {
          const x = N.pokemon({ focus, fraction: g });
          if (x && x.fraction && x.confident) { r = x; break; }
        }
        if (!r) r = N.pokemon({ focus, fraction: null });
        // The name is sure but no number matched exactly ("051/088" read as "os1/008"):
        // put first the printing of that name whose number is closest to what was read.
        if (r && !r.fraction && r.confident && guesses.length) r = closestPrinting(r, guesses);
        // On Auto, only when the card list is sure, since the card may be from another game.
        if (!r || (game === 'auto' && !(r.confident && (r.fraction || r.score >= 0.9)))) return null;
        return { ...r, game: 'pokemon' };
      }
      if (['mtg', 'ygo', 'lorcana', 'onepiece', 'digimon'].includes(game)) {
        const code = codes.ygo || codes.onepiece || codes.digimon ||
          (game === 'lorcana' && codes.fraction ? `${codes.fraction.number}/${codes.fraction.total}` : '') || '';
        // The first time, the game's list has to download; don't wait on it for long.
        const r = await Promise.race([N.other(game, { focus, code }), sleep(5000).then(() => null)]);
        return r ? { ...r, game, code } : null;
      }
    } catch {}
    return null;
  }

  function closestPrinting(r, guesses) {
    const dist = (a, b) => {
      a = String(a); b = String(b);
      const m = Array.from({ length: a.length + 1 }, (_, i) => [i]);
      for (let j = 1; j <= b.length; j++) m[0][j] = j;
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
        m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      return m[a.length][b.length];
    };
    const pad = v => String(v).replace(/^0+(?=\d)/, '').padStart(3, '0');
    const scored = r.cards.map(c => {
      const own = pad(c._localId) + '/' + pad(c._total || '');
      return { c, d: Math.min(...guesses.map(g => dist(own, pad(g.number) + '/' + pad(g.total)))) };
    }).sort((a, b) => a.d - b.d);
    const [a, b] = scored;
    // Only when one printing is clearly closest and no more than two digits off.
    if (!a || a.d > 2 || (b && b.d <= a.d)) return r;
    const [n, t] = a.c.number.split('/');
    return { ...r, cards: [a.c, ...scored.slice(1).map(x => x.c)], fraction: { number: n, total: t || '' } };
  }

  // Use the on-phone Riftbound list when the game is Riftbound, or on Auto when a Riftbound
  // number was read or the name fits a Riftbound card very well.
  function riftboundLocal(text, lines, codes, game, codeOnly, sig) {
    if (!window.RiftboundLocal || (game !== 'riftbound' && game !== 'auto')) return null;
    const code = codes.riftbound ? { set: codes.riftbound.set, number: codes.riftbound.number, total: codes.riftbound.total, star: !!codes.riftbound.star } : null;
    const r = RiftboundLocal.match({ text, lines, code, sig });
    if (!r.cards.length) return null;
    if (game === 'auto' && !(code && r.cards[0]._score >= 1) && (codeOnly || !(r.confident && r.score >= 0.88))) return null;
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
    pause('Paused · tap to scan');
    $('result').innerHTML = `<p class="err">${esc(msg)}</p><div class="actions"><button class="btn" id="nextBtn">Try again</button></div>`;
    $('nextBtn').addEventListener('click', nextCard);
    $('choices').innerHTML = ''; $('sheet').hidden = false;
  }

  function found(c, list, unsure) {
    pause();
    guide.classList.add('found');
    setGuide(c.name);
    try { navigator.vibrate?.(60); } catch {}
    addToList(c, 1); lastAdded = c.id;
    if (!qtyOf(c.id)) addToList(c, 1);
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
      const r = await readStill(c, true, color);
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
    const done = ok => { const n = $('claudeNote'); if (n) n.textContent = ok ? `Copied “${text}”. Paste it on your Claude page.` : `Type “${text}” on your Claude page.`; };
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
    const keepOpen = quiet && current === c && !!document.querySelector('#result details.more[open]');
    current = c; currentList = list;
    const sold = !!$('soldToggle')?.checked;
    const img = c.image ? `<img src="${esc(c.image)}" alt="${esc(c.name)}" referrerpolicy="no-referrer">` : (currentThumb ? `<img src="${esc(currentThumb)}" alt="">` : '<img alt="">');
    const where = [c.game, c.set, c.number ? '#' + c.number : ''].filter(Boolean).join(' · ');
    const ps = (c.prices || []).filter(p => (p.market ?? p.low) != null);
    const main = ps[0];
    const ask = CLAUDE_PAGE ? `<a class="askClaude" href="${esc(CLAUDE_PAGE)}" target="_blank" rel="noopener">Ask Claude</a>` : '';
    const price = main ? `<p class="price">${money(main.market ?? main.low)}</p>` : `<p class="price none">No price yet${ask ? ' · ' + ask : ''}</p>`;
    const others = ps.slice(1, 4).map(p => `${esc(p.label)} ${money(p.market ?? p.low)}`).join(' · ');
    const altLine = main && (ps.length > 1 || (main.label && main.label !== 'Normal')) ? `<p class="alt-prices">${esc(main.label || '')}${others ? ' · ' + others : ''}</p>` : '';
    $('result').innerHTML = `
      <div class="card">${img}<div><p class="game">${esc(where)}</p><p class="name">${esc(c.name)}</p>${price}${altLine}</div></div>
      <p class="note" id="claudeNote"></p>
      ${qtyBlock(c)}
      <div class="actions"><button class="btn" id="nextBtn">Scan next card</button><button class="link" id="wrongBtn">Wrong card?</button></div>
      <details class="more"><summary>Listings and graded</summary>
        <div class="links"><a class="btn line" href="${esc(c.tcgUrl)}" target="_blank" rel="noopener">TCGplayer</a>${CLAUDE_PAGE ? `<a class="btn line askClaude" href="${esc(CLAUDE_PAGE)}" target="_blank" rel="noopener">Ask Claude</a>` : ''}</div>
        ${!main && c.priceNote ? `<p class="note">${esc(c.priceNote)}</p>` : ''}
        <h3>Graded on eBay</h3>
        ${HELPER ? '<div id="ebayBox"><p class="note">Loading graded prices…</p></div>' : ''}
        <label class="toggle"><input type="checkbox" id="soldToggle" ${sold ? 'checked' : ''}> Sold listings</label>
        <div class="chips">${GRADES.map(g => `<a href="${esc(L.ebayGraded(c, g, sold))}" target="_blank" rel="noopener">${esc(g || 'All')}</a>`).join('')}</div>
        ${lastRead ? `<p class="note">Read: ${esc(lastRead)}</p>` : ''}
      </details>`;
    if (keepOpen) document.querySelector('#result details.more').open = true;
    if (!quiet) $('choices').innerHTML = '';
    $('sheet').hidden = false;
    $('soldToggle').addEventListener('change', () => show(current, currentList, true));
    $('nextBtn').addEventListener('click', nextCard);
    $('result').querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => { addToList(c, +b.dataset.q); show(c, currentList, true); }));
    $('result').querySelectorAll('.askClaude').forEach(a => a.addEventListener('click', () => copyForClaude(c)));
    $('wrongBtn').addEventListener('click', () => showChoices(currentList.filter(x => x !== current), 'Other matches'));
    document.body.classList.add('has-result');
    loadHelperPrices(c);
    loadRbPrices(c);
    if (quiet) { saveHistory(c); return; }
    $('sheet').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    saveHistory(c);
  }

  function showChoices(list, title) {
    const items = list.slice(0, 8).map((c, i) => `<button data-i="${i}">${c.image ? `<img src="${esc(c.image)}" alt="" referrerpolicy="no-referrer">` : '<img alt="">'}<div><b>${esc(c.name)}</b><span>${esc([c.game, c.set, c.number].filter(Boolean).join(' · '))}</span></div></button>`).join('');
    $('choices').innerHTML = `<h3>${esc(title)}</h3>${items || '<p class="note">No other matches. Type the name from the ⋯ menu.</p>'}`;
    $('choices').querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => {
      const pick = list[+b.dataset.i];
      // The scan added the wrong card to the list: move that count to the one picked.
      if (lastAdded && lastAdded !== pick.id) { addToList({ id: lastAdded }, -1); addToList(pick, 1); lastAdded = pick.id; }
      show(pick, [pick, ...currentList.filter(x => x !== pick)]);
    }));
    $('sheet').hidden = false;
  }

  function nextCard() {
    lastAdded = null;
    if (current) { ignoreId = current.id; ignoreUntil = Date.now() + 2500; }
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
    currentThumb = ''; lastRead = ''; shotDone(false); lastAdded = null;
    show(res.cards[0], res.cards);
    addTcgLink(res.cards[0]);
    if (res.cards.length > 1 && !res.confident) showChoices(res.cards.slice(1), 'Did you mean');
    setGuide('Paused · tap to scan');
  }

  // ---------- Riftbound prices (saved daily into riftbound-prices.json by a GitHub Action) ----------
  let rbIndex = null;
  const numKey = v => String(v || '').split('/')[0].toLowerCase().replace(/\*/g, 'star').replace(/[^a-z0-9]/g, '').replace(/(^|[a-z])0+(\d)/g, '$1$2');
  const flatName = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
  function rbPrices() {
    if (!rbIndex) rbIndex = fetch('riftbound-prices.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => {
      if (!d || !Array.isArray(d.products)) return null;
      const sets = (window.RIFTBOUND_DATA && window.RIFTBOUND_DATA.sets) || {};
      // Which of our set codes each TCGplayer group is.
      const groupSet = d.groups.map(([, name, abbr]) => {
        const a = String(abbr || '').toLowerCase();
        if (sets[a]) return a;
        const n = flatName(name);
        const hit = Object.entries(sets).filter(([, sn]) => n.includes(flatName(sn))).sort((x, y) => y[1].length - x[1].length)[0];
        return hit ? hit[0] : a;
      });
      const map = new Map(), names = new Map();
      const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
      for (const [gi, id, name, number, rows] of d.products) {
        const set = groupSet[gi], v = { id, name, rows };
        let n = numKey(number);
        if (set && n.startsWith(set) && /\d/.test(n.charAt(set.length))) n = n.slice(set.length); // "OGN-270" style numbers
        put(map, set + '|' + n, v);
        put(names, set + '|' + flatName(String(name).split(/\s[-(]/)[0]), v);
      }
      return { map, names, updated: d.updated };
    }).catch(() => null);
    return rbIndex;
  }
  function priceFromRb(c, idx) {
    if (!idx || !c.rbCode) return false;
    const i = c.rbCode.indexOf('-');
    const list = idx.map.get(c.rbCode.slice(0, i) + '|' + numKey(c.rbCode.slice(i + 1))) || [];
    const want = flatName(c.name.split(',')[0]);
    let hit = list.find(p => flatName(p.name).includes(want)) || (list.length === 1 ? list[0] : null);
    if (!hit) { const byName = idx.names.get(c.rbCode.slice(0, i) + '|' + want) || []; if (byName.length === 1) hit = byName[0]; }
    if (!hit) return false;
    c.prices = hit.rows.map(([label, market, low, mid]) => ({ label, market: market ?? mid ?? null, low: low ?? null })).filter(p => p.market != null || p.low != null);
    const day = String(idx.updated || '').slice(0, 10);
    c.priceNote = c.prices.length ? `TCGplayer prices${day ? ', as of ' + day : ''}` : 'No TCGplayer sales price yet for this card.';
    c.tcgId = String(hit.id); c.tcgUrl = 'https://www.tcgplayer.com/product/' + encodeURIComponent(hit.id);
    return true;
  }
  function loadRbPrices(c) {
    if (c.game !== 'Riftbound' || c._rbTried || (c.prices || []).length) return;
    c._rbTried = true;
    rbPrices().then(idx => {
      if (!priceFromRb(c, idx)) {
        c.priceNote = 'No saved TCGplayer price for this card yet. Tap Get prices with Claude.';
        if (current === c) show(c, currentList, true);
        return;
      }
      updateListCard(c);
      if (current === c) show(c, currentList, true);
    });
  }

  // ---------- My cards: a running list with quantities and a total ----------
  const unitPrice = c => { const p = (c.prices || []).find(x => x.market != null || x.low != null); return p ? (p.market ?? p.low) : null; };
  function slim(c) { const k = { ...c }; delete k._score; delete k._rbTried; delete k._tcgTried; delete k._helperTried; return k; }
  function loadList() { try { return JSON.parse(localStorage.getItem(LKEY)) || []; } catch { return []; } }
  // If the phone's storage for this site is full, make room by trimming recent scans, then try again.
  function saveList(l) {
    const data = JSON.stringify(l);
    try { localStorage.setItem(LKEY, data); }
    catch {
      try { const h = JSON.parse(localStorage.getItem(HKEY) || '[]').slice(0, 8).map(x => ({ ...x, thumb: '' })); localStorage.setItem(HKEY, JSON.stringify(h)); } catch {}
      try { localStorage.setItem(LKEY, data); } catch { try { localStorage.removeItem(HKEY); localStorage.setItem(LKEY, data); } catch {} }
    }
    renderList();
  }
  function qtyOf(id) { const e = loadList().find(x => x.card.id === id); return e ? e.qty : 0; }
  function addToList(c, n) {
    const l = loadList();
    let e = l.find(x => x.card.id === c.id);
    if (!e) { if (n <= 0 || !c.name) return; e = { card: slim(c), qty: 0, thumb: c.image ? '' : currentThumb }; l.unshift(e); }
    else if (n > 0 && c.name) e.card = slim(c);
    e.qty = Math.max(0, e.qty + n);
    saveList(l.filter(x => x.qty > 0));
  }
  function updateListCard(c) {
    const l = loadList(); const e = l.find(x => x.card.id === c.id);
    if (e) { e.card = slim(c); saveList(l); }
  }
  function qtyBlock(c) {
    const q = qtyOf(c.id);
    return `<div class="qty"><span>Count</span><button class="step" data-q="-1" aria-label="One less">−</button><b>${q}</b><button class="step" data-q="1" aria-label="One more">+</button></div>`;
  }
  function renderList() {
    const l = loadList();
    $('mylist').hidden = !l.length;
    let total = 0, count = 0, missing = 0;
    $('listRows').innerHTML = l.map((x, i) => {
      const u = unitPrice(x.card); count += x.qty;
      if (u != null) total += u * x.qty; else missing += x.qty;
      const src = x.card.image || (/^data:image\/jpeg;base64,/.test(x.thumb || '') ? x.thumb : '');
      return `<div class="lrow"><button class="open" data-i="${i}">${src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer">` : '<img alt="">'}<div><b>${esc(x.card.name)}</b><span>${esc([x.card.game, x.card.number].filter(Boolean).join(' · '))}</span><span>${u != null ? `${money(u)} × ${x.qty} = <strong>${money(u * x.qty)}</strong>` : `× ${x.qty} · no price yet`}</span></div></button>
        <div class="steps"><button class="step" data-i="${i}" data-n="1" aria-label="One more ${esc(x.card.name)}">+</button><b>${x.qty}</b><button class="step" data-i="${i}" data-n="-1" aria-label="One less ${esc(x.card.name)}">−</button></div></div>`;
    }).join('');
    $('listTotal').innerHTML = `<span>${count} card${count === 1 ? '' : 's'}</span><b>${money(total)}</b>${missing ? `<span class="note">${missing} without a price aren’t counted</span>` : ''}`;
    // Fill in Riftbound prices for cards saved before the price file had them.
    if (l.some(x => x.card.game === 'Riftbound' && !(x.card.prices || []).length && x.card.rbCode && !x._checked)) {
      rbPrices().then(idx => {
        if (!idx) return;
        const l2 = loadList(); let changed = false;
        for (const x of l2) if (x.card.game === 'Riftbound' && !(x.card.prices || []).length && x.card.rbCode) { x._checked = true; if (priceFromRb(x.card, idx)) changed = true; }
        if (changed) saveList(l2);
      });
    }
  }
  $('listRows').addEventListener('click', e => {
    const step = e.target.closest('button.step');
    const l = loadList();
    if (step) { const x = l[+step.dataset.i]; if (x) addToList(x.card, +step.dataset.n); if (current && x && current.id === x.card.id) show(current, currentList, true); return; }
    const open = e.target.closest('button.open'); if (!open) return;
    const x = l[+open.dataset.i]; if (!x) return;
    pause('Paused · tap to scan');
    currentThumb = x.thumb || ''; lastRead = ''; shotDone(false); lastAdded = null;
    show(x.card, [x.card]);
  });
  $('clearList').addEventListener('click', () => { if (confirm('Clear every card from your list?')) { saveList([]); if (current) show(current, currentList, true); } });

  // ---------- History ----------
  function loadHistory() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } }
  function saveHistory(c) {
    try {
      const keep = { ...c }; delete keep._score;
      const h = loadHistory().filter(x => x.card.id !== c.id);
      h.unshift({ card: keep, thumb: c.image ? '' : currentThumb, at: Date.now() });
      localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 20)));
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
    pause('Paused · tap to scan');
    currentThumb = x.thumb || ''; lastRead = ''; shotDone(false);
    show(x.card, [x.card]);
  });

  // ---------- Wiring ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // Always start on Auto, so each scan decides its own game. Picking a game only lasts until the page reloads.
  try { localStorage.removeItem(GKEY); } catch {}
  $('game').value = 'auto';
  $('game').addEventListener('change', () => { prevTop = ''; });
  $('snapBtn').addEventListener('click', () => { if (busy) { setGuide('Reading, one moment…'); return; } { busy = true; snap(true).catch(e => failSheet('Reader error: ' + (e?.message || e))).finally(() => { busy = false; if (scanning) loop(); }); } });
  $('photo').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { setMenu(false); readPhoto(f); } });
  $('startBtn').addEventListener('click', startCamera);
  const startAgain = () => nextCard();
  $('pauseBtn').addEventListener('click', () => scanning ? pause('Paused · tap to scan') : startAgain());
  guide.addEventListener('click', () => { if (!scanning && !busy && $('startBox').hidden) startAgain(); });
  function setMenu(open) { $('menu').hidden = !open; $('menuBtn').setAttribute('aria-expanded', String(open)); }
  $('menuBtn').addEventListener('click', () => setMenu($('menu').hidden));
  $('game').addEventListener('change', () => setMenu(false));
  $('searchForm').addEventListener('submit', e => { e.preventDefault(); $('q').blur(); setMenu(false); typedSearch($('q').value); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && scanning) ensureCamera().then(() => { if (scanning && !busy) loop(); }); });
  setPaused(false);
  renderHistory();
  renderList();
  if (typeof Tesseract === 'undefined') showStart('The card reader didn’t load. Check your connection and reload the page.', false);
  else startCamera();
})();
