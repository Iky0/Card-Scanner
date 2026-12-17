// Pure text helpers: turn OCR text into a card name and printed codes.
// Kept separate from app.js so they can be tested without a browser.
(function (root) {
  const DIGIT = { O: '0', o: '0', D: '0', Q: '0', I: '1', l: '1', '|': '1', i: '1', Z: '2', S: '5', s: '5', B: '8', G: '6' };
  const fixDigits = s => s.replace(/[OoDQIl|iZSsBG]/g, c => DIGIT[c] || c);

  // Words printed near a card's name that are not part of it.
  const NOISE = /\b(hp|basic|stage\s*\d|evolves\s+from.*$|trainer|item|supporter|stadium|pok[eé]mon\s+tool)\b/gim;

  function cleanLine(line) {
    return line
      .replace(/[“”"«»]/g, '')
      .replace(NOISE, ' ')
      .replace(/\b\d+\b/g, ' ')
      .replace(/[^A-Za-zÀ-ÿ'’\-,.:& ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[-,.:&' ]+|[-,.:&' ]+$/g, '');
  }

  // Best guess at the card's name from the text of the band where names sit.
  function extractName(text) {
    if (!text) return '';
    let best = '', score = 0;
    for (const raw of text.split(/\n+/)) {
      const c = cleanLine(raw);
      const letters = (c.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      if (letters < 3) continue;
      // Real names are mostly letters and rarely longer than ~32 characters.
      const words = c.split(' ').filter(w => w.length > 1 || w === 'V');
      const name = words.join(' ').slice(0, 40).trim();
      const s = letters - Math.max(0, name.length - 28) * 2 - (words.some(w => w.length === 1) ? 2 : 0);
      if (s > score) { score = s; best = name; }
    }
    return best;
  }

  // Printed codes: Yu-Gi-Oh set codes, One Piece and Digimon numbers, n/total numbers, Magic set and number.
  function extractCodes(text) {
    const out = {};
    if (!text) return out;
    const t = text.replace(/[—–]/g, '-');
    let m;
    if ((m = t.match(/\b(OP|ST|EB|PRB|OP-)\s?([0-9OIl]{2})\s?-\s?([0-9OIlSBZ]{3})\b/i))) {
      out.onepiece = `${m[1].toUpperCase().replace('-', '')}${fixDigits(m[2])}-${fixDigits(m[3])}`;
    }
    if (!out.onepiece && (m = t.match(/\b(BT|EX|RB|LM|ST)\s?([0-9OIl]{1,2})\s?-\s?([0-9OIlSBZ]{2,3})\b/i))) {
      out.digimon = `${m[1].toUpperCase()}${fixDigits(m[2])}-${fixDigits(m[3])}`;
    }
    if (!out.onepiece && !out.digimon) {
      const re = /\b([A-Z0-9]{3,4})\s?-\s?(EN|E|DE|FR|IT|SP|PT|JP|KR|AE)?\s?([0-9OIlSBZ]{3})\b/g;
      while ((m = re.exec(t))) {
        const pre = m[1];
        if (!/[A-Z]/.test(pre)) continue; // set codes always have a letter
        out.ygo = `${pre}-${m[2] || ''}${fixDigits(m[3])}`;
        break;
      }
    }
    // Riftbound: "OGN • 011/298" (set, collector number, set size).
    if ((m = t.match(/\b([A-Z]{3})\s*[•·*.\-+°]?\s*([0-9OIlSBZ]{3})[a-z*]?\s*\/\s*([0-9OIlSBZ]{2,3})\b/))) {
      out.riftbound = { set: m[1].toLowerCase(), number: fixDigits(m[2]), total: fixDigits(m[3]) };
    }
    // "OGN - 202/298" also looks like a Yu-Gi-Oh code; the "/total" settles it.
    if (out.riftbound && out.ygo && out.ygo.startsWith(out.riftbound.set.toUpperCase() + '-')) delete out.ygo;
    if ((m = t.match(/\b([A-Z]{0,3}[0-9OIlSBZ]{1,3}[a-z]?)\s?\/\s?([A-Z]{0,3}[0-9OIlSBZ]{2,3})\b/))) {
      const num = /^[A-Z]{2,3}/.test(m[1]) ? m[1].replace(/^([A-Z]+)(.*)$/, (_, a, b) => a + fixDigits(b)) : fixDigits(m[1]);
      const tot = /^[A-Z]{2,3}/.test(m[2]) ? m[2].replace(/^([A-Z]+)(.*)$/, (_, a, b) => a + fixDigits(b)) : fixDigits(m[2]);
      if (/\d/.test(num) && /\d/.test(tot)) out.fraction = { number: num, total: tot };
    }
    // Magic (2023+ frame): "0123 R" on one line, "MKM • EN" under it.
    if ((m = t.match(/\b((?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,5})\s*[•·*.°+]\s*EN\b/))) out.mtgSet = m[1].toLowerCase();
    if ((m = t.match(/\b([0-9OIl]{3,4})\s+[CURMLSPT]\b/))) out.mtgNumber = String(parseInt(fixDigits(m[1]), 10));
    return out;
  }

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // 0..1, 1 meaning the same text.
  function similarity(a, b) {
    a = norm(a); b = norm(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const m = a.length, n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return 1 - prev[n] / Math.max(m, n);
  }

  // How well an OCR'd name matches a database name; tolerant of a missing subtitle.
  function nameScore(ocr, dbName) {
    const full = similarity(ocr, dbName);
    const head = similarity(ocr, String(dbName).split(/\s[-–—]\s|,\s/)[0]);
    return Math.max(full, head * 0.97);
  }

  const api = { extractName, extractCodes, similarity, nameScore, fixDigits, norm, cleanLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CardParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
