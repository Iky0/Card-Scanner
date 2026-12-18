// Daily Riftbound price update, run by GitHub Actions (see .github/workflows/riftbound-prices.yml).
// Downloads TCGplayer prices for Riftbound from TCGCSV (free, no key) and saves them in
// riftbound-prices.json, which the site reads. TCGCSV asks for one sync a day, a custom
// User-Agent, a short pause between requests, and no calls from the browser, so the site
// never calls it directly.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = process.argv[2] || 'riftbound-prices.json';
const BASE = 'https://tcgcsv.com';
const UA = { 'User-Agent': 'CardScannerSite/1.0 (personal card scanner on GitHub Pages)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(path, text = false) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(BASE + path, { headers: UA });
    if (r.ok) { await sleep(150); return text ? r.text() : r.json(); }
    console.log(`${path}: HTTP ${r.status} (try ${attempt})`);
    await sleep(2000 * attempt);
  }
  throw new Error('Could not download ' + path);
}

const updated = (await get('/last-updated.txt', true)).trim();
if (existsSync(OUT)) {
  try {
    const old = JSON.parse(readFileSync(OUT, 'utf8'));
    if (old.updated === updated && !process.env.FORCE) { console.log('Prices unchanged since', updated); process.exit(0); }
  } catch {}
}

const cats = (await get('/tcgplayer/categories')).results || [];
const cat = cats.find(c => /riftbound/i.test(`${c.name} ${c.displayName}`));
if (!cat) throw new Error('No Riftbound category on TCGCSV');
console.log('Riftbound category', cat.categoryId, cat.name);

const groups = (await get(`/tcgplayer/${cat.categoryId}/groups`)).results || [];
const out = { updated, source: 'TCGplayer via tcgcsv.com', groups: [], products: [] };
for (const g of groups) {
  const products = (await get(`/tcgplayer/${cat.categoryId}/${g.groupId}/products`)).results || [];
  const prices = (await get(`/tcgplayer/${cat.categoryId}/${g.groupId}/prices`)).results || [];
  const byId = new Map();
  for (const p of prices) {
    if (p.marketPrice == null && p.lowPrice == null && p.midPrice == null) continue;
    if (!byId.has(p.productId)) byId.set(p.productId, []);
    byId.get(p.productId).push([p.subTypeName || 'Normal', p.marketPrice ?? null, p.lowPrice ?? null, p.midPrice ?? null]);
  }
  let kept = 0;
  for (const p of products) {
    const ext = Object.fromEntries((p.extendedData || []).map(e => [e.name, e.value]));
    if (!ext.Number) continue; // sealed product, not a single card
    out.products.push([out.groups.length, p.productId, p.name, String(ext.Number), byId.get(p.productId) || []]);
    kept++;
  }
  out.groups.push([g.groupId, g.name, g.abbreviation || '']);
  console.log(`${g.name} (${g.abbreviation || '-'}): ${kept} cards, ${byId.size} with prices`);
}
if (!out.products.length) throw new Error('No Riftbound cards found, keeping the old file');
writeFileSync(OUT, JSON.stringify(out));
console.log('Saved', out.products.length, 'cards, prices as of', updated);
