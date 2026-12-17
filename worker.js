// Card scanner price helper: a free Cloudflare Worker that keeps your keys secret.
// It answers two questions for the card scanner site:
//   /tcg/<TCGplayer product id>  -> TCGplayer prices from TCG API (used for Riftbound)
//   /ebay?q=<search>             -> graded copies listed on eBay right now, with prices
// Secrets to add in Cloudflare (Settings > Variables and Secrets):
//   TCGAPI_KEY, EBAY_CLIENT_ID, EBAY_CLIENT_SECRET
// Optional plain variable: ALLOWED_ORIGIN (defaults to https://iky0.github.io)

let ebayToken = null, ebayTokenUntil = 0;

export default {
  async fetch(request, env, ctx) {
    const origin = env.ALLOWED_ORIGIN || 'https://iky0.github.io';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return json({ error: 'Only GET' }, 405, cors);

    const url = new URL(request.url);
    try {
      let m;
      if ((m = url.pathname.match(/^\/tcg\/(\d{1,9})$/))) {
        if (!env.TCGAPI_KEY) return json({ error: 'TCGAPI_KEY is not set' }, 500, cors);
        return cached(request, ctx, 6 * 3600, cors, () => tcgPrices(m[1], env));
      }
      if (url.pathname === '/ebay') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 150);
        if (q.length < 3) return json({ error: 'Search is too short' }, 400, cors);
        if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return json({ error: 'eBay keys are not set' }, 500, cors);
        return cached(request, ctx, 30 * 60, cors, () => ebayGraded(q, env));
      }
      if (url.pathname === '/' || url.pathname === '/health') {
        return json({ ok: true, tcgapi: !!env.TCGAPI_KEY, ebay: !!(env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET) }, 200, cors);
      }
      return json({ error: 'Not found' }, 404, cors);
    } catch (e) {
      return json({ error: String(e && e.message || e).slice(0, 200) }, 502, cors);
    }
  }
};

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

// Keep answers for a while so repeat scans don't use up the daily allowance.
async function cached(request, ctx, seconds, cors, make) {
  const cache = caches.default;
  const key = new Request(new URL(request.url).toString(), { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) {
    const r = new Response(hit.body, hit);
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    return r;
  }
  const body = await make();
  const res = json(body, 200, { ...cors, 'Cache-Control': `public, max-age=${seconds}` });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function tcgPrices(id, env) {
  const r = await fetch(`https://api.tcgapi.dev/v1/cards/tcgplayer/${id}`, { headers: { 'X-API-Key': env.TCGAPI_KEY, Accept: 'application/json' } });
  if (r.status === 404) return { prices: [] };
  if (!r.ok) throw new Error(`TCG API answered ${r.status}`);
  const d = (await r.json()).data || {};
  const prices = (d.prices || []).map(p => ({
    printing: p.printing,
    market: num(p.market_price), low: num(p.low_price), median: num(p.median_price),
    asOf: p.market_price_as_of || null
  })).filter(p => p.market || p.low || p.median);
  return { prices };
}

async function getEbayToken(env) {
  if (ebayToken && Date.now() < ebayTokenUntil) return ebayToken;
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`)
    },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope')
  });
  if (!r.ok) throw new Error(`eBay sign-in answered ${r.status}`);
  const d = await r.json();
  ebayToken = d.access_token;
  ebayTokenUntil = Date.now() + Math.max(60, (d.expires_in || 7200) - 300) * 1000;
  return ebayToken;
}

const GRADE = /\b(PSA|BGS|CGC|SGC|TAG|ACE|BECKETT)\b[^0-9]{0,14}?(10|[1-9](?:\.5)?)\b/i;

async function ebayGraded(q, env) {
  const token = await getEbayToken(env);
  const u = new URL('https://api.ebay.com/buy/browse/v1/item_summary/search');
  u.searchParams.set('q', q);
  u.searchParams.set('category_ids', '183454');          // CCG individual cards
  u.searchParams.set('filter', 'conditionIds:{2750}');   // Graded
  u.searchParams.set('limit', '50');
  const r = await fetch(u, { headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' } });
  if (!r.ok) throw new Error(`eBay search answered ${r.status}`);
  const d = await r.json();
  const items = (d.itemSummaries || []).map(it => {
    const g = (it.title || '').match(GRADE);
    return {
      title: it.title,
      price: num(it.price && it.price.value),
      currency: it.price && it.price.currency,
      url: it.itemWebUrl,
      image: it.image && it.image.imageUrl,
      grade: g ? `${g[1].toUpperCase() === 'BECKETT' ? 'BGS' : g[1].toUpperCase()} ${g[2]}` : null,
      auction: (it.buyingOptions || []).includes('AUCTION') && !(it.buyingOptions || []).includes('FIXED_PRICE')
    };
  }).filter(it => it.price && it.url && /^https:\/\//.test(it.url) && it.currency === 'USD');
  return { total: d.total || items.length, items };
}

function num(v) { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; }
