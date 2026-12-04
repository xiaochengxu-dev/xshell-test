// 极简 Service Worker：验证「远程 PWA 的 SW 在 WebView2 中是否按预期工作」（§17.1-2）。
// 缓存策略是 cache-first。CACHE 名里带 VERSION，发布流水线每次替换 VERSION，
// 已安装的测试台才会在下次发布后换到新页（不换版本会一直吃旧缓存）。
// 例外：build.json 必须永远走网络 —— 页面靠它判断「是否需要换代」。
const VERSION = "dev";
const CACHE = 'xshell-test-' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './cases.js',
  './probe.js',
  './probe.css',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-256.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './v02.html',
  './v02-overlay.html',
  './v03.html',
  './v05.html'
];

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
  // 版本探针不缓存：否则页面永远读不到新 build，自动刷新就失效了。
  if (new URL(req.url).pathname.endsWith('/build.json')) return;
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
