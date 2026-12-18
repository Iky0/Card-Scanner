// Tells the page when a newer version of the site is live, and offers a Refresh that skips old cached files.
// BUILT is set by tools/bump_version.py, which also writes version.json. Run it before each code change is pushed.
(() => {
  const BUILT = '20261218-5f54aa98a2';
  const EVERY = 5 * 60 * 1000;
  let shown = '', dismissed = '', last = 0, checking = false;

  async function latest() {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return '';
    const j = await r.json();
    return String(j.version || '');
  }

  async function check() {
    if (checking || document.hidden || !navigator.onLine) return;
    checking = true; last = Date.now();
    try {
      const v = await latest();
      if (v && v !== BUILT && v !== dismissed) showBanner(v);
    } catch {} finally { checking = false; }
  }

  function showBanner(v) {
    if (shown === v) return;
    shown = v;
    let b = document.getElementById('updateBar');
    if (!b) {
      b = document.createElement('div');
      b.id = 'updateBar';
      b.setAttribute('role', 'status');
      b.innerHTML = '<span>Update ready</span><button class="btn" id="updateGo">Refresh</button><button class="link" id="updateLater" aria-label="Later">Later</button>';
      document.body.appendChild(b);
      b.querySelector('#updateGo').addEventListener('click', () => refresh(shown));
      b.querySelector('#updateLater').addEventListener('click', () => { dismissed = shown; b.hidden = true; });
    }
    b.hidden = false;
  }

  // Fetch every file of the site again past the browser cache, then reload on a new address so the page itself is new too.
  async function refresh(v) {
    const go = document.getElementById('updateGo');
    if (go) { go.disabled = true; go.textContent = 'Updating…'; }
    const here = location.origin;
    const urls = new Set(['./', 'index.html', 'manifest.json']);
    document.querySelectorAll('script[src], link[rel="stylesheet"][href], link[rel="manifest"][href], link[rel~="icon"][href], link[rel="apple-touch-icon"][href]').forEach(el => {
      const u = new URL(el.getAttribute('src') || el.getAttribute('href'), location.href);
      if (u.origin === here) urls.add(u.pathname + u.search);
    });
    await Promise.race([
      Promise.allSettled([...urls].map(u => fetch(u, { cache: 'reload' }))),
      new Promise(r => setTimeout(r, 8000))
    ]);
    const u = new URL(location.href);
    u.searchParams.set('v', v || Date.now());
    location.replace(u.toString());
  }

  window.addEventListener('load', () => setTimeout(check, 2000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - last > 30000) check(); });
  window.addEventListener('online', check);
  setInterval(check, EVERY);
})();
