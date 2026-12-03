// 版本自证 + 自动刷新。
//
// 发布流水线会注入三处 build-id：build.json、<meta name="build-id">、sw.js 的 VERSION。
// 页面只做一件事：发现 build.json 与本页 meta 不一致就换到新版本。为什么不能直接 reload()：
// SW 是 cache-first，旧 worker 会继续把旧 index.html 从缓存里拿出来。所以：
//   1. 先 reg.update() 让新 sw.js 生效（新 worker 的 install 会重新 cache 新资源）；
//   2. 用带 ?v=<新 build> 的 URL 换代（新 URL 必然 cache miss → 走网络 → 拿到新页面）。
(function () {
  var meta = document.querySelector('meta[name="build-id"]');
  var CURRENT = meta ? meta.content : '';
  var POLL_MS = 60000;
  var started = false;

  function register() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }

  function banner(text) {
    var el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = [
      'position:fixed', 'left:16px', 'right:16px', 'bottom:16px', 'z-index:2147483647',
      'padding:10px 14px', 'border-radius:10px', 'font:13px/1.5 system-ui,sans-serif',
      'background:#2f6fed', 'color:#fff', 'box-shadow:0 6px 24px rgba(0,0,0,.35)'
    ].join(';');
    (document.body || document.documentElement).appendChild(el);
    return el;
  }

  function reloadWith(build) {
    var url = new URL(location.href);
    url.searchParams.set('v', build);
    location.replace(url.toString());
  }

  async function poll() {
    if (!CURRENT || CURRENT === 'dev' || document.hidden) return;
    var res;
    try {
      res = await fetch('./build.json', { cache: 'no-store' });
    } catch (e) {
      return;
    }
    if (!res.ok) return;
    var data = null;
    try {
      data = await res.json();
    } catch (e) {
      return;
    }
    if (!data || !data.buildId || data.buildId === CURRENT) return;

    var el = banner('检测到新版本 ' + data.buildId + '，正在刷新…');
    if (navigator.serviceWorker) {
      try {
        var reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
      } catch (e) {}
    }
    // 给新 SW 一点 install 时间；reload 用 ?v= 换代，不依赖旧缓存。
    setTimeout(function () {
      reloadWith(data.buildId);
      el.remove();
    }, 1500);
  }

  // ?v= 只是换代用的，页面加载后把地址栏还原干净，避免被收藏/分享带版本号。
  try {
    var u = new URL(location.href);
    if (u.searchParams.has('v') && CURRENT && u.searchParams.get('v') === CURRENT) {
      u.searchParams.delete('v');
      history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
    }
  } catch (e) {}

  // 有 <span data-build-id> 的页面把当前构建号显示出来（验收时一眼确认换代成功）。
  function showBuild() {
    var el = document.querySelector('[data-build-id]');
    if (!el) return;
    el.textContent = 'build ' + (CURRENT || 'dev');
    el.title = 'build.json 与本页 meta 不一致时会自动换代';
  }

  window.addEventListener('load', function () {
    if (started) return;
    started = true;
    showBuild();
    register();
    setTimeout(poll, 800);
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) poll();
  });
  setInterval(poll, POLL_MS);
})();
