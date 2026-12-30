// 缓存名带上部署路径：同一域名下的其他仓库互不删除
const PREFIX = `lexishelf|${self.registration.scope}|`;
const CACHE = PREFIX + 'v7';
const CORE = ['./', './index.html', './styles.css', './app.js', './speech.js', './extra.js'];
const OPTIONAL = ['./manifest.webmanifest', './icon.svg', './icon-512.png', './apple-touch-icon.png'];
const fresh = url => new Request(url, { cache: 'reload' });
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(async c => {
  await c.addAll(CORE.map(fresh));
  await Promise.allSettled(OPTIONAL.map(u => c.add(fresh(u)))); // 缺图标不影响离线
}).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(req); } catch (err) { if (req.mode === 'navigate') return c.match('./index.html'); throw err; }
  }));
});
