// Finds the card inside the camera frame, so the name and number strips are cut from the card itself
// even when it's held further away than the frame, or off to one side.
// find(gray, W, H) takes one grey value per pixel and returns { x, y, w, h } as parts of the frame, or null.
(function (root) {
  const CARD = 63 / 88;

  function find(gray, W, H) {
    // Work on a small copy: about 320 pixels tall.
    const k = Math.min(1, 320 / H), w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const sy0 = Math.floor(y / k), sy1 = Math.min(H, Math.max(sy0 + 1, Math.floor((y + 1) / k)));
      for (let x = 0; x < w; x++) {
        const sx0 = Math.floor(x / k), sx1 = Math.min(W, Math.max(sx0 + 1, Math.floor((x + 1) / k)));
        let s = 0, n = 0;
        for (let yy = sy0; yy < sy1; yy += 2) for (let xx = sx0; xx < sx1; xx += 2) { s += gray[yy * W + xx]; n++; }
        g[y * w + x] = s / n;
      }
    }
    // Edge strength across and down (Sobel).
    const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mags = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], f = g[i + 1], p = g[i + w - 1], q = g[i + w], r = g[i + w + 1];
      gx[i] = (c + 2 * f + r) - (a + 2 * d + p);
      gy[i] = (p + 2 * q + r) - (a + 2 * b + c);
      if ((x + y) % 3 === 0) mags.push(Math.abs(gx[i]) + Math.abs(gy[i]));
    }
    mags.sort((m, n) => m - n);
    const T = Math.max(60, mags[Math.floor(mags.length * 0.8)] || 0);
    const horiz = i => Math.abs(gy[i]) > T && Math.abs(gy[i]) > 1.5 * Math.abs(gx[i]);
    const vert = i => Math.abs(gx[i]) > T && Math.abs(gx[i]) > 1.5 * Math.abs(gy[i]);

    // Edge pixels per row (and per column) across the whole frame; their peaks are the candidate sides.
    const rs = new Float32Array(h), cs = new Float32Array(w);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (horiz(i)) rs[y]++; if (vert(i)) cs[x]++; }
    function peaks(s, a, b, n) {
      const out = [];
      for (let i = Math.max(2, Math.round(a)); i < Math.min(s.length - 2, Math.round(b)); i++) {
        const v = s[i - 1] + s[i] + s[i + 1];
        if (v > 0 && s[i] >= s[i - 1] && s[i] >= s[i + 1]) out.push({ at: i, v });
      }
      return out.sort((m, q) => q.v - m.v).slice(0, n).map(p => p.at);
    }
    // How much of a side is really an edge: allow a couple of pixels of tilt or blur.
    function hSupport(y, x0, x1) {
      let n = 0, t = 0;
      for (let x = x0; x <= x1; x++, t++) for (let d = -2; d <= 2; d++) { const yy = y + d; if (yy > 0 && yy < h - 1 && horiz(yy * w + x)) { n++; break; } }
      return t ? n / t : 0;
    }
    function vSupport(x, y0, y1) {
      let n = 0, t = 0;
      for (let y = y0; y <= y1; y++, t++) for (let d = -2; d <= 2; d++) { const xx = x + d; if (xx > 0 && xx < w - 1 && vert(y * w + xx)) { n++; break; } }
      return t ? n / t : 0;
    }
    const tops = peaks(rs, 2, h * 0.55, 7), bots = peaks(rs, h * 0.45, h - 2, 7);
    const lefts = peaks(cs, 2, w * 0.55, 7), rights = peaks(cs, w * 0.45, w - 2, 7);
    let best = null;
    for (const T0 of tops) for (const B0 of bots) {
      const ch = B0 - T0;
      if (ch < h * 0.4) continue;
      for (const L0 of lefts) for (const R0 of rights) {
        const cw = R0 - L0;
        if (cw < w * 0.3) continue;
        const ratio = (cw / w * W) / (ch / h * H);
        if (ratio < CARD * 0.85 || ratio > CARD * 1.15) continue;
        // Leave out the rounded corners when measuring each side.
        const mx = Math.round(cw * 0.1), my = Math.round(ch * 0.1);
        const sides = [hSupport(T0, L0 + mx, R0 - mx), hSupport(B0, L0 + mx, R0 - mx), vSupport(L0, T0 + my, B0 - my), vSupport(R0, T0 + my, B0 - my)];
        const lo = Math.min(...sides);
        if (lo < 0.45) continue;
        const score = sides.reduce((m, q) => m + q, 0) / 4 + lo * 0.5 + 0.15 * (cw * ch) / (w * h) - Math.abs(Math.log(ratio / CARD));
        if (!best || score > best.score) best = { score, L: L0, R: R0, T: T0, B: B0, sides };
      }
    }
    if (!best) return null;
    // A card's face often has an inner frame just inside its edge: move each side out to the real edge if there is one.
    {
      const ow = Math.round((best.R - best.L) * 0.07), oh = Math.round((best.B - best.T) * 0.06);
      const mx = Math.round((best.R - best.L) * 0.1), my = Math.round((best.B - best.T) * 0.1);
      for (let y = Math.max(1, best.T - oh); y < best.T - 2; y++) if (hSupport(y, best.L + mx, best.R - mx) >= 0.4) { best.T = y; break; }
      for (let y = Math.min(h - 2, best.B + oh); y > best.B + 2; y--) if (hSupport(y, best.L + mx, best.R - mx) >= 0.4) { best.B = y; break; }
      for (let x = Math.max(1, best.L - ow); x < best.L - 2; x++) if (vSupport(x, best.T + my, best.B - my) >= 0.4) { best.L = x; break; }
      for (let x = Math.min(w - 2, best.R + ow); x > best.R + 2; x--) if (vSupport(x, best.T + my, best.B - my) >= 0.4) { best.R = x; break; }
    }
    const cw = best.R - best.L, ch = best.B - best.T;
    // The card already fills the frame: nothing to change.
    if (cw > w * 0.92 && ch > h * 0.92) return null;
    return { x: best.L / w, y: best.T / h, w: cw / w, h: ch / h };
  }

  const api = { find };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardFind = api;
})(typeof window !== 'undefined' ? window : this);
