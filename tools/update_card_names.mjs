// Weekly card-name lists, run by GitHub Actions (see .github/workflows/card-names.yml).
// Saves every card name and printed code for Yu-Gi-Oh!, Lorcana, One Piece and Digimon from
// TCGCSV (free, no key) into names/<game>.json. The site checks what it reads off a card against
// these lists on the phone, so a misread letter still finds the right card.
// TCGCSV asks for a custom User-Agent, a short pause between requests, and no browser calls.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const DIR = process.argv[2] || 'names';
const BASE = 'https://tcgcsv.com';
const UA = { 'User-Agent': 'CardScannerSite/1.0 (personal card scanner on GitHub Pages)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GAMES = [
  ['ygo', /^yu-?gi-?oh/i],
  ['lorcana', /lorcana/i],
  ['onepiece', /one\s*piece/i],
  ['digimon', /digimon/i]
];

async function get(path, text = false) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(BASE + path, { headers: UA });
    if (r.ok) { await sleep(150); return text ? r.text() : r.json(); }
    console.log(`${path}: HTTP ${r.status} (try ${attempt})`);
    await sleep(2000 * attempt);
  }
  throw new Error('Could not download ' + path);
}

// "Monkey.D.Luffy (Parallel)" -> "Monkey.D.Luffy"; "Agumon - BT1-010" -> "Agumon".
const clean = n => String(n || '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s*\([^)]*\)\s*/g, ' ')
  .replace(/\s+/g, ' ').trim().replace(/\s+-\s+[A-Z]{1,4}\d{0,2}-?\d{2,3}[A-Z]?$/, '').trim();

const updated = (await get('/last-updated.txt', true)).trim();
const cats = (await get('/tcgplayer/categories')).results || [];
if (!existsSync(DIR)) mkdirSync(DIR);
for (const [game, re] of GAMES) {
  const file = `${DIR}/${game}.json`;
  if (existsSync(file) && !process.env.FORCE) {
    try {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      if (Date.now() - Date.parse(old.saved) < 6 * 864e5) { console.log(game, 'saved recently, skipping'); continue; }
    } catch {}
  }
  const cat = cats.filter(c => re.test(c.name) || re.test(c.displayName || '')).sort((a, b) => a.categoryId - b.categoryId)[0];
  if (!cat) { console.log('No category for', game); continue; }
  console.log(game, '-> category', cat.categoryId, cat.name);
  const groups = (await get(`/tcgplayer/${cat.categoryId}/groups`)).results || [];
  const names = [], idx = new Map(), codes = [], seenCode = new Set();
  for (const g of groups) {
    let products = [];
    try { products = (await get(`/tcgplayer/${cat.categoryId}/${g.groupId}/products`)).results || []; }
    catch (e) { console.log('  skip', g.name, e.message); continue; }
    for (const p of products) {
      const ext = Object.fromEntries((p.extendedData || []).map(e => [e.name, e.value]));
      if (!ext.Number) continue; // sealed product, not a single card
      const name = clean(p.name);
      if (!name) continue;
      if (!idx.has(name)) { idx.set(name, names.length); names.push(name); }
      const code = String(ext.Number).trim();
      const key = code + '|' + idx.get(name);
      if (!seenCode.has(key)) { seenCode.add(key); codes.push([code, idx.get(name)]); }
    }
  }
  if (names.length < 50) { console.log('Too few names for', game, names.length, '- keeping the old file'); continue; }
  writeFileSync(file, JSON.stringify({ game, saved: new Date().toISOString(), updated, source: 'TCGplayer via tcgcsv.com', names, codes }));
  console.log('Saved', game, names.length, 'names,', codes.length, 'codes');
}
