// 极简 Service Worker：验证「远程 PWA 的 SW 在 WebView2 中是否按预期工作」（§17.1-2）。
// 缓存策略是 cache-first。CACHE 名里带 VERSION，发布流水线每次替换 VERSION，
// 已安装的测试台才会在下次发布后换到新页（不换版本会一直吃旧缓存）。
const VERSION = "dev";
const CACHE = 'xshell-test-' + VERSION;
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
