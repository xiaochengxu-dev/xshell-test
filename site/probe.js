/* XShell 验收控制台 —— 运行时（渲染 + 判定 + 报告）。
 *
 * 这里只做四件事：
 *   1. 把 cases.js 的用例按「能力域」渲染成一页，侧栏切换；
 *   2. 跑用例前先判环境（没桥 / 没权限 / 没 /dl 路由 → 不让你白点）；
 *   3. 把结果（通过 / 失败 / 待判定 / 跳过）按用例存住，刷新页面不丢；
 *   4. 导出 Markdown 报告，贴进 verification.md 或 issue。
 */
(function () {
  'use strict';

  const X = window.XS_PROBE;
  const DOMAINS = (X && X.domains) || [];
  const CASES = (X && X.cases) || [];
  if (!DOMAINS.length || !CASES.length) {
    document.body.textContent = '用例清单没有加载（cases.js 缺失或报错）。';
    return;
  }

  const KEY = 'xshell-probe.results.v1';
  const LABEL = {
    idle: '未跑', running: '运行中', pass: '通过', fail: '失败',
    review: '待判定', skip: '跳过', blocked: '缺前置'
  };
  const GLYPH = { idle: '○', pass: '✓', fail: '✕', review: '?', skip: '–', blocked: '!' };

  // ---------------- 状态 ----------------
  function loadStore() {
    try {
      const raw = sessionStorage.getItem(KEY);
      const d = raw ? JSON.parse(raw) : null;
      if (d && d.results && typeof d.results === 'object') {
        return { sig: d.sig || '', results: d.results };
      }
    } catch (e) { /* sessionStorage 不可用就当没有 */ }
    return { sig: '', results: {} };
  }

  const buildId = (document.querySelector('meta[name="build-id"]') || {}).content || 'dev';
  const store = loadStore();
  const shared = {};              // 用例之间的会话状态（own/shared grant、浮层 id…）
  const listeners = new Set();    // 壳 → 页面事件订阅
  const rows = new Map();         // id → DOM 引用
  const domainRefs = new Map();
  const railRefs = new Map();
  const runningHints = {};
  const ui = { active: 'overview', filters: {}, open: new Set(), busy: {} };

  const env = {
    inShell: !!(window.__XSHELL__ && typeof window.__XSHELL__.call === 'function'),
    ready: false,
    err: null,
    shell: '',
    bridge: '',
    platform: '',
    origin: location.origin,
    build: buildId,
    caps: [],
    grantedPerms: [],
    dirs: [],
    netHosts: [],
    netTypes: [],
    localHost: /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname),
    localDl: /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname) && location.port === '8788'
  };

  // ---------------- 小工具 ----------------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }
  function caseById(id) { return CASES.find((c) => c.id === id); }
  function fmtTime(ts) { try { return new Date(ts).toLocaleTimeString(); } catch (e) { return ''; } }
  function errText(e) {
    if (!e) return '未知错误';
    const code = e.code ? e.code + ' ' : '';
    return code + (e.message || (typeof e === 'string' ? e : JSON.stringify(e)));
  }
  function saveStore() {
    try { sessionStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* 忽略 */ }
  }
  function sig() { return buildId + '|' + location.origin; }

  let toastTimer = 0;
  function toast(text, isErr) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = text;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, 2600);
  }

  // ---------------- 门禁：能不能跑 ----------------
  function gateFor(c) {
    if (!env.inShell) {
      return { state: 'skip', reason: '未连接 XShell 壳：静态预览只能看结构，运行要在壳内打开', brief: '没连壳' };
    }
    if (c.needs === 'dl' && !env.localDl) {
      return { state: 'skip', reason: '线上没有 /dl/*：用 python tools/serve-dl.py 8788 安装后再跑', brief: '需要本地 /dl（8788）' };
    }
    if (c.needs === 'localhost' && !env.localHost) {
      return { state: 'skip', reason: '需要本机地址：另开 tools/serve.ps1（8789）', brief: '需要本机 8789' };
    }
    if (c.cap && env.ready && !env.caps.some((x) => x && x.name === c.cap)) {
      return {
        state: 'blocked',
        reason: '当前桥没有 ' + c.cap + '（需要 bridge ≥ ' + c.since + '）',
        brief: '缺能力 ' + c.cap
      };
    }
    if (c.needsPerm && env.ready && env.grantedPerms.indexOf(c.needsPerm) < 0) {
      return {
        state: 'blocked',
        reason: '缺权限 ' + c.needsPerm + '：面板 → 权限 → 批准后点「刷新环境」',
        brief: '缺权限 ' + c.needsPerm
      };
    }
    return null;
  }

  function effective(c) {
    const rec = store.results[c.id];
    const gate = gateFor(c);
    if (gate && (!rec || rec.state !== 'running')) return { state: gate.state, gate, rec };
    if (rec) return { state: rec.state, rec };
    return { state: 'idle' };
  }

  function countOf(domain) {
    const out = { pass: 0, fail: 0, review: 0, skip: 0, blocked: 0, idle: 0, running: 0, total: 0 };
    CASES.forEach((c) => {
      if (domain && c.domain !== domain) return;
      out[effective(c).state] += 1;
      out.total += 1;
    });
    return out;
  }

  // ---------------- 运行 ----------------
  function withTimeout(p, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error('用例超时'), { code: 'ETIMEOUT' })), ms);
      Promise.resolve(p).then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });
  }

  function makeCtx(c, lines) {
    const ctx = {
      env,
      state: shared,
      call(cap, args) {
        if (!env.inShell) return Promise.reject({ code: 'ENOBRIDGE', message: '没有 XShell 桥' });
        return window.__XSHELL__.call(cap, args || {});
      },
      log(line) {
        lines.push(String(line));
        const rec = store.results[c.id];
        if (rec && rec.state === 'running') {
          rec.detail = lines.join('\n');
          const r = rows.get(c.id);
          if (r) r.pre.textContent = rec.detail;
        }
      },
      hint(text) {
        runningHints[c.id] = text;
        paintRow(c);
      },
      onEvent(fn) {
        listeners.add(fn);
        return function off() { listeners.delete(fn); };
      },
      nextEvent(predicate, ms) {
        return new Promise((resolve, reject) => {
          let off = () => {};
          const timer = setTimeout(() => {
            off();
            reject(Object.assign(new Error(Math.round(ms / 1000) + 's 内没有收到事件'), { code: 'ETIMEOUT' }));
          }, ms);
          off = ctx.onEvent((topic, data, meta) => {
            if (!predicate(topic, data, meta)) return;
            clearTimeout(timer);
            off();
            resolve(data);
          });
        });
      }
    };
    return ctx;
  }

  async function runCase(c) {
    if (ui.busy[c.id]) return;
    if (gateFor(c)) return;
    ui.busy[c.id] = true;
    runningHints[c.id] = '';
    const lines = [];
    store.results[c.id] = { state: 'running', detail: '', at: Date.now() };
    paintRow(c);
    renderDynamic();
    const ctx = makeCtx(c, lines);
    try {
      const out = await withTimeout(
        Promise.resolve().then(() => c.run(ctx)),
        (c.manual || c.solo) ? 300000 : 180000
      );
      if (out && out.skip) {
        setResult(c.id, 'skip', lines.concat(['跳过：' + out.skip]).join('\n'));
      } else if (c.manual) {
        setResult(c.id, 'review', lines.join('\n') || '自动部分已通过，等待人工判定。');
      } else {
        setResult(c.id, 'pass', lines.join('\n') || '通过');
      }
    } catch (e) {
      lines.push('✗ ' + errText(e));
      setResult(c.id, 'fail', lines.join('\n'));
    } finally {
      ui.busy[c.id] = false;
      runningHints[c.id] = '';
      paintRow(c);
      renderDynamic();
    }
  }

  function setResult(id, state, detail) {
    store.results[id] = { state, detail, at: Date.now() };
    saveStore();
    const c = caseById(id);
    if (c) paintRow(c);
    renderDynamic();
    if (state === 'fail' || state === 'review') openDetail(id);
  }

  function verdict(id, result) {
    const rec = store.results[id];
    if (!rec) return;
    const line = '人工判定：' + (result === 'pass' ? '通过' : '失败');
    const detail = line + '\n' + (rec.detail || '').trim();
    setResult(id, result === 'pass' ? 'pass' : 'fail', detail.trim());
  }

  async function runDomain(domainId) {
    const ref = domainRefs.get(domainId);
    if (!ref || ref.runBtn.disabled) return;
    const list = CASES.filter((c) => c.domain === domainId);
    ref.runBtn.disabled = true;
    const orig = ref.runBtn.textContent;
    let skippedSolo = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (gateFor(c)) continue;
      if (c.solo) { skippedSolo += 1; continue; }
      ref.runBtn.textContent = '运行 ' + (i + 1) + '/' + list.length;
      await runCase(c);
    }
    ref.runBtn.textContent = orig;
    ref.runBtn.disabled = false;
    if (skippedSolo) toast('有 ' + skippedSolo + ' 条需要单独跑的用例已跳过（标了「单独跑」）');
  }

  // ---------------- 渲染：用例行 ----------------
  function buildCaseRow(c) {
    const row = el('article', 'case');
    row.dataset.case = c.id;

    const icon = el('span', 'icon');
    const main = el('div');
    const title = el('div', 'case-title', c.title);
    if (c.api) title.append(' ', el('span', 'api', c.api));
    const meta = el('div', 'case-meta');
    meta.append(el('span', 'expect', '期望：' + c.expect));
    meta.append(el('span', 'tag', 'v' + c.since));
    if (c.manual) meta.append(el('span', 'tag manual', '人工判定'));
    if (c.needs === 'dl') meta.append(el('span', 'tag local', '仅本地'));
    else if (c.needs === 'localhost') meta.append(el('span', 'tag local', '本机'));
    if (c.solo) meta.append(el('span', 'tag', '单独跑'));
    const hint = el('span', 'blocked-note');
    meta.append(hint);
    main.append(title, meta);

    const side = el('div', 'case-side');
    const pill = el('span', 'pill');
    const runBtn = el('button', 'btn small run', '运行');
    runBtn.type = 'button';
    runBtn.dataset.run = c.id;
    const detailBtn = el('button', 'btn small ghost detail', '详情');
    detailBtn.type = 'button';
    detailBtn.dataset.detail = c.id;
    detailBtn.setAttribute('aria-expanded', 'false');
    side.append(pill, runBtn, detailBtn);

    const detail = el('div', 'case-detail');
    const pre = el('pre');
    detail.append(pre);
    const verdictBox = el('div', 'verdict');
    verdictBox.hidden = true;
    verdictBox.append(el('span', '', '人工判定：'));
    const ok = el('button', 'btn small verdict-pass', '✓ 通过');
    ok.type = 'button';
    ok.dataset.verdict = 'pass';
    const no = el('button', 'btn small verdict-fail', '✕ 失败');
    no.type = 'button';
    no.dataset.verdict = 'fail';
    verdictBox.append(ok, no);
    detail.append(verdictBox);
    detail.hidden = true;

    row.append(icon, main, side, detail);
    rows.set(c.id, { row, icon, pill, runBtn, detailBtn, detail, pre, verdictBox, hint });
    return row;
  }

  function paintRow(c) {
    const r = rows.get(c.id);
    if (!r) return;
    const eff = effective(c);
    const state = eff.state;
    r.row.dataset.state = state;
    r.icon.className = 'icon ' + state;
    r.icon.textContent = state === 'running' ? '' : (GLYPH[state] || '');
    r.pill.className = 'pill ' + state;
    r.pill.textContent = LABEL[state] || state;

    const gated = !!eff.gate;
    r.runBtn.disabled = state === 'running' || gated || ui.busy[c.id];
    r.runBtn.textContent = state === 'running' ? '运行中…' : (eff.rec ? '重跑' : '运行');

    let detailText = '';
    if (eff.rec && eff.rec.detail) detailText = eff.rec.detail;
    if (gated) detailText = (detailText ? detailText + '\n\n' : '') + '跳过原因：' + eff.gate.reason;
    if (state === 'running' && runningHints[c.id]) detailText = (detailText ? detailText + '\n' : '') + runningHints[c.id];
    r.pre.textContent = detailText || '（还没有结果）';
    r.detailBtn.disabled = !detailText;
    r.verdictBox.hidden = !(state === 'review' && c.manual);

    if (eff.gate) {
      r.hint.textContent = eff.gate.reason;
    } else if (state === 'running' && runningHints[c.id]) {
      r.hint.textContent = runningHints[c.id];
    } else if (state === 'fail') {
      r.hint.textContent = '展开详情看错误码与请求参数';
    } else {
      r.hint.textContent = '';
    }

    if (ui.open.has(c.id)) {
      r.detail.hidden = false;
      r.detailBtn.setAttribute('aria-expanded', 'true');
    }
  }

  function openDetail(id) {
    ui.open.add(id);
    const r = rows.get(id);
    if (r) {
      r.detail.hidden = false;
      r.detailBtn.setAttribute('aria-expanded', 'true');
    }
  }

  function toggleDetail(id) {
    const r = rows.get(id);
    if (!r || r.detailBtn.disabled) return;
    if (ui.open.has(id)) {
      ui.open.delete(id);
      r.detail.hidden = true;
      r.detailBtn.setAttribute('aria-expanded', 'false');
    } else {
      openDetail(id);
    }
  }

  // ---------------- 渲染：骨架 ----------------
  function buildRail() {
    const rail = $('#rail');
    rail.innerHTML = '';
    rail.append(el('div', 'rail-group', '验收'));
    const overview = el('a', '', '概览');
    overview.href = '#overview';
    overview.dataset.nav = 'overview';
    rail.append(overview);
    railRefs.set('overview', { link: overview });

    rail.append(el('div', 'rail-group', '能力域'));
    DOMAINS.filter((d) => d.id !== 'overview').forEach((d) => {
      const a = el('a');
      a.href = '#' + d.id;
      a.dataset.nav = d.id;
      const name = el('span', '', d.title);
      const count = el('span', 'count');
      a.append(name, count);
      rail.append(a);
      railRefs.set(d.id, { link: a, count });
    });
  }

  function buildOverview(section) {
    const head = el('div', 'domain-head');
    const left = el('div');
    left.append(el('div', 'eyebrow', 'XShell · 验收'));
    left.append(el('h2', '', '能力面与门禁，一页跑完'));
    left.append(el('p', 'desc', '装进壳里逐项跑：自动用例自己断言错误码；需要眼睛看的用例由你点「通过 / 失败」。结果只存在本机浏览器，不上传。'));
    head.append(left);

    const note = el('div', 'note warn');
    note.id = 'env-note';
    note.hidden = true;

    const envSection = el('section', 'section');
    envSection.append(el('h3', '', '环境'));
    const envGrid = el('div', 'env-grid');
    envGrid.id = 'env-grid';
    envSection.append(envGrid);

    const stepsSection = el('section', 'section');
    stepsSection.append(el('h3', '', '怎么跑'));
    const steps = el('ol', 'steps');
    [
      '安装：面板 →「安装应用」→ <code>https://xshell-test.xiaochengxu.dev/</code> → 批准 manifest 声明的权限。',
      '下载反例：先 <code>python tools/serve-dl.py 8788</code>，再从 <code>http://127.0.0.1:8788/</code> 安装（页面与 <code>/dl/*</code> 同源）。',
      '运行：左侧选能力域 →「跑本域」；标了「人工判定」的用例跑完点「通过 / 失败」。',
      '交付：顶栏「复制报告」→ 贴进 <code>docs/verification.md</code> 的验收记录或 issue。'
    ].forEach((html) => {
      const li = el('li');
      li.innerHTML = html;
      steps.append(li);
    });
    stepsSection.append(steps);

    const cardsSection = el('section', 'section');
    cardsSection.append(el('h3', '', '能力域'));
    const cards = el('div', 'domain-cards');
    cards.id = 'domain-cards';
    cardsSection.append(cards);

    section.append(head, note, envSection, stepsSection, cardsSection);
  }

  function buildDomain(section, d, index) {
    const head = el('div', 'domain-head');
    const left = el('div');
    left.append(el('div', 'eyebrow', ('0' + index).slice(-2) + ' · 能力域'));
    left.append(el('h2', '', d.title));
    left.append(el('p', 'desc', d.desc));

    const side = el('div', 'head-side');
    const progress = el('div', 'progress');
    const bar = el('span', 'bar');
    const fill = el('i');
    bar.append(fill);
    const label = el('span', 'label');
    progress.append(bar, label);
    const actions = el('div', 'head-actions-row');
    const runBtn = el('button', 'btn small', '跑本域');
    runBtn.type = 'button';
    runBtn.dataset.runDomain = d.id;
    actions.append(runBtn);
    side.append(progress, actions);
    head.append(left, side);

    const filters = el('div', 'filters');
    [['all', '全部'], ['idle', '没跑'], ['problems', '问题']].forEach(([value, text]) => {
      const b = el('button', '', text);
      b.type = 'button';
      b.dataset.filter = value;
      b.dataset.domain = d.id;
      b.setAttribute('aria-pressed', value === 'all' ? 'true' : 'false');
      filters.append(b);
    });
    filters.append(el('span', 'spacer'));
    const hint = el('span', 'hint');
    filters.append(hint);

    const list = el('div', 'cases');
    let lastGroup = null;
    CASES.filter((c) => c.domain === d.id).forEach((c) => {
      if (c.group && c.group !== lastGroup) {
        const header = el('div', 'case-group', c.group);
        list.append(header);
        lastGroup = c.group;
      }
      list.append(buildCaseRow(c));
    });
    section.append(head, filters, list);

    if (d.id === 'media') {
      const a = el('audio');
      a.id = 'probe-audio';
      a.controls = true;
      a.preload = 'auto';
      a.className = 'player';
      section.append(a);
    }

    domainRefs.set(d.id, { section, fill, label, runBtn, hint });
    ui.filters[d.id] = 'all';
  }

  function renderEnv() {
    const bridgeChip = $('#chip-bridge');
    const bridgeText = $('#chip-bridge-text');
    if (env.inShell) {
      bridgeChip.className = 'chip ok';
      bridgeText.textContent = '桥 ' + (env.bridge || '?') + ' · 壳 ' + (env.shell || '?');
    } else {
      bridgeChip.className = 'chip off';
      bridgeText.textContent = '未连接壳';
    }

    const grid = $('#env-grid');
    if (!grid) return;
    grid.innerHTML = '';

    function card(k, v, sub, mono) {
      const box = el('div', 'env-card');
      box.append(el('div', 'k', k));
      const val = el('div', 'v' + (mono ? ' mono' : ''), v);
      box.append(val);
      if (sub) box.append(el('div', 'sub', sub));
      return box;
    }
    function chipCard(k, chips, empty) {
      const box = card(k, '');
      const val = box.querySelector('.v');
      val.remove();
      const list = el('div', 'chip-list');
      if (!chips.length) list.append(el('span', 'empty', empty));
      chips.forEach((t) => list.append(el('span', 'chip', t)));
      box.append(list);
      return box;
    }

    grid.append(card('壳 / 桥', env.shell || '—',
      (env.bridge ? 'bridge ' + env.bridge : '未连接') + (env.platform ? ' · ' + env.platform : '')));
    grid.append(card('页面', env.origin, 'build ' + env.build, true));
    const perms = chipCard('已批准权限', env.grantedPerms, '无（安装时批准；未声明的不会出现）');
    perms.classList.add('wide');
    grid.append(perms);
    const dirsCard = chipCard('目录授权',
      env.dirs.map((d) => (d.source || '?') + ' · ' + (d.label || d.grant_id) + ' · ' + (d.mode || '?')), '无');
    dirsCard.classList.add('wide');
    grid.append(dirsCard);
    const netCard = chipCard('网络',
      [].concat(
        (env.netHosts || []).map((h) => h.host + ':' + h.port),
        (env.netTypes || []).map((t) => '类型 ' + t.kind)
      ), '无（manifest 未声明主机 / 未批准类型）');
    netCard.classList.add('wide');
    grid.append(netCard);
  }

  function renderEnvNote() {
    const box = $('#env-note');
    if (!box) return;
    if (env.inShell && !env.err) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '';
    if (!env.inShell) {
      const p1 = el('p');
      p1.innerHTML = '<strong>未检测到 XShell 桥。</strong>这是普通浏览器里的静态预览：结构和用例清单都能看，运行要在 XShell 里打开本应用。';
      const p2 = el('p', '', '本地预览：tools/serve.ps1（8789）；下载反例：python tools/serve-dl.py 8788，再从 http://127.0.0.1:8788/ 安装。');
      box.append(p1, p2);
    } else {
      const p = el('p');
      p.innerHTML = '<strong>sys.info 失败：</strong>' + (env.err ? errText(env.err) : '未知错误');
      box.append(p);
    }
  }

  function renderDomainCards() {
    const wrap = $('#domain-cards');
    if (!wrap) return;
    wrap.innerHTML = '';
    DOMAINS.filter((d) => d.id !== 'overview').forEach((d) => {
      const list = CASES.filter((c) => c.domain === d.id);
      const n = countOf(d.id);
      const a = el('a', 'domain-card');
      a.href = '#' + d.id;
      const name = el('div', 'name');
      name.append(el('span', '', d.title), el('span', '', n.pass + '/' + list.length));
      a.append(name, el('div', 'd', d.desc));
      const bar = el('span', 'bar');
      const fill = el('i');
      fill.style.width = (list.length ? Math.round((n.pass / list.length) * 100) : 0) + '%';
      bar.append(fill);
      const prog = el('div', 'progress');
      prog.append(bar);
      a.append(prog);
      wrap.append(a);
    });
  }

  function renderScore() {
    const n = countOf();
    const score = $('#score');
    if (!score) return;
    score.innerHTML = '';
    const pass = el('span', 's-pass');
    pass.innerHTML = '<b>' + n.pass + '</b> 通过';
    const fail = el('span', 's-fail');
    fail.innerHTML = '<b>' + n.fail + '</b> 失败';
    const review = el('span', 's-review');
    review.innerHTML = '<b>' + n.review + '</b> 待判定';
    const skip = el('span');
    skip.innerHTML = '<b>' + (n.skip + n.blocked) + '</b> 不可跑';
    const total = el('span', '', '共 ' + n.total + ' 项');
    score.append(pass, document.createTextNode(' · '), fail, document.createTextNode(' · '),
      review, document.createTextNode(' · '), skip, document.createTextNode(' · '), total);
  }

  function renderDynamic() {
    renderScore();
    DOMAINS.forEach((d) => {
      const n = countOf(d.id);
      const ref = domainRefs.get(d.id);
      if (ref) {
        const pct = n.total ? Math.round((n.pass / n.total) * 100) : 0;
        ref.fill.style.width = pct + '%';
        ref.label.textContent = n.pass + '/' + n.total + ' 通过';
        const bits = [];
        if (n.fail) bits.push(n.fail + ' 失败');
        if (n.review) bits.push(n.review + ' 待判定');
        if (n.skip + n.blocked) bits.push((n.skip + n.blocked) + ' 不可跑');
        if (n.idle) bits.push(n.idle + ' 未跑');
        ref.hint.textContent = bits.join(' · ');
      }
      const rail = railRefs.get(d.id);
      if (rail && rail.count) {
        rail.count.textContent = n.pass + '/' + n.total;
        rail.count.className = 'count' + (n.fail ? ' has-fail' : (n.total && n.pass === n.total ? ' done' : ''));
      }
      applyFilter(d.id);
    });
    renderDomainCards();
  }

  function applyFilter(domainId) {
    const ref = domainRefs.get(domainId);
    if (!ref) return;
    const filter = ui.filters[domainId] || 'all';
    $all('.case', ref.section).forEach((row) => {
      const c = caseById(row.dataset.case);
      if (!c) return;
      const state = effective(c).state;
      row.hidden = !(filter === 'all' ||
        (filter === 'idle' && state === 'idle') ||
        (filter === 'problems' && (state === 'fail' || state === 'review')));
    });
    // 组标题跟着它下面的用例一起隐藏，别留下空标题。
    $all('.case-group', ref.section).forEach((header) => {
      let any = false;
      let node = header.nextElementSibling;
      while (node && !node.classList.contains('case-group')) {
        if (node.classList.contains('case') && !node.hidden) { any = true; break; }
        node = node.nextElementSibling;
      }
      header.hidden = !any;
    });
  }

  // ---------------- 路由 ----------------
  function showDomain(id) {
    if (!DOMAINS.some((d) => d.id === id)) id = 'overview';
    ui.active = id;
    DOMAINS.forEach((d) => {
      const section = document.getElementById('domain-' + d.id);
      if (section) section.hidden = d.id !== id;
      const rail = railRefs.get(d.id);
      if (rail) {
        if (d.id === id) rail.link.setAttribute('aria-current', 'page');
        else rail.link.removeAttribute('aria-current');
      }
    });
    window.scrollTo(0, 0);
  }

  // ---------------- 报告 ----------------
  function buildReport() {
    const n = countOf();
    const out = [];
    out.push('# XShell 验收结果');
    out.push('');
    out.push('- 壳：' + (env.shell || '—') + '（bridge ' + (env.bridge || '—') + '）· 平台 ' + (env.platform || '—'));
    out.push('- 页面：' + env.origin + ' · build ' + env.build);
    out.push('- 时间：' + new Date().toLocaleString());
    out.push('- 汇总：通过 ' + n.pass + ' · 失败 ' + n.fail + ' · 待判定 ' + n.review +
      ' · 跳过 ' + n.skip + ' · 缺前置 ' + n.blocked + ' · 未跑 ' + n.idle);
    out.push('');
    DOMAINS.filter((d) => d.id !== 'overview').forEach((d) => {
      const list = CASES.filter((c) => c.domain === d.id);
      const pass = list.filter((c) => effective(c).state === 'pass').length;
      out.push('## ' + d.title + '（' + pass + '/' + list.length + ' 通过）');
      out.push('');
      out.push('| 用例 | API | 期望 | 结果 |');
      out.push('| --- | --- | --- | --- |');
      list.forEach((c) => {
        const eff = effective(c);
        let res = LABEL[eff.state] || eff.state;
        if (eff.gate) {
          res += '：' + (eff.gate.brief || eff.gate.reason);
        } else if (eff.rec && eff.rec.detail) {
          const line = eff.rec.detail.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
          if (line) res += '：' + line;
        }
        const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 160);
        out.push('| ' + cell(c.title) + ' | ' + cell(c.api) + ' | ' + cell(c.expect) + ' | ' + cell(res) + ' |');
      });
      out.push('');
    });
    return out.join('\n');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 落到 execCommand */ }
    try {
      const ta = el('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  // ---------------- 一起跑 ----------------
  function buildAll() {
    buildRail();
    const main = $('#main');
    DOMAINS.forEach((d) => {
      const section = el('section', 'domain');
      section.id = 'domain-' + d.id;
      if (d.id === 'overview') buildOverview(section);
      else buildDomain(section, d, DOMAINS.indexOf(d));
      main.append(section);
    });
    CASES.forEach(paintRow);
    renderEnv();
    renderEnvNote();
    renderDynamic();
  }

  // ---------------- 环境刷新 ----------------
  async function refreshEnv(silent) {
    env.inShell = !!(window.__XSHELL__ && typeof window.__XSHELL__.call === 'function');
    env.err = null;
    if (!env.inShell) {
      env.ready = false;
      renderEnv();
      renderEnvNote();
      CASES.forEach(paintRow);
      renderDynamic();
      if (!silent) toast('未检测到 XShell 壳：请在壳内打开本应用', true);
      return;
    }
    try {
      const info = await window.__XSHELL__.call('sys.info', {});
      env.shell = info.shell_version || '';
      env.bridge = info.bridge_version || '';
      env.platform = info.platform || '';
      env.caps = info.caps || [];
      env.grantedPerms = info.granted_perms || [];
      env.dirs = info.dirs || [];
      env.netHosts = info.net_hosts || [];
      env.netTypes = info.net_types || [];
      env.ready = true;
    } catch (e) {
      env.err = e;
      env.ready = false;
    }
    renderEnv();
    renderEnvNote();
    CASES.forEach(paintRow);
    renderDynamic();
    if (!silent) toast(env.err ? '刷新失败：' + errText(env.err) : '环境已刷新', !!env.err);
  }

  // ---------------- 事件 ----------------
  function bindEvents() {
    window.__XSHELL_EV__ = function (topic, data, meta) {
      listeners.forEach((fn) => {
        try { fn(topic, data, meta); } catch (e) { /* 单个订阅出错不影响其它 */ }
      });
    };

    document.addEventListener('click', (ev) => {
      const btn = ev.target.closest ? ev.target.closest('button') : null;
      if (!btn) return;

      if (btn.dataset.run) { runCase(caseById(btn.dataset.run)); return; }
      if (btn.dataset.detail) { toggleDetail(btn.dataset.detail); return; }
      if (btn.dataset.verdict) {
        const row = btn.closest('.case');
        if (row) verdict(row.dataset.case, btn.dataset.verdict);
        return;
      }
      if (btn.dataset.runDomain) { runDomain(btn.dataset.runDomain); return; }
      if (btn.dataset.filter) {
        const domain = btn.dataset.domain;
        ui.filters[domain] = btn.dataset.filter;
        $all('[data-filter]', document.getElementById('domain-' + domain)).forEach((b) => {
          b.setAttribute('aria-pressed', b.dataset.filter === btn.dataset.filter ? 'true' : 'false');
        });
        applyFilter(domain);
        return;
      }
    });

    window.addEventListener('hashchange', () => {
      showDomain(location.hash.replace(/^#/, '') || 'overview');
    });

    const reset = $('#btn-reset');
    if (reset) {
      reset.addEventListener('click', () => {
        if (Object.keys(store.results).length && !confirm('清空全部结果？')) return;
        store.results = {};
        saveStore();
        ui.open.clear();
        $all('.case-detail').forEach((d) => { d.hidden = true; });
        $all('[data-detail]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
        CASES.forEach(paintRow);
        renderDynamic();
        toast('已清空全部结果');
      });
    }
    const report = $('#btn-report');
    if (report) {
      report.addEventListener('click', async () => {
        const ok = await copyText(buildReport());
        toast(ok ? '报告已复制（Markdown）' : '复制失败：浏览器拒绝了剪贴板', !ok);
      });
    }
    const refresh = $('#btn-refresh');
    if (refresh) {
      refresh.addEventListener('click', () => refreshEnv(false));
    }
  }

  // ---------------- 启动 ----------------
  function init() {
    if (store.sig && store.sig !== sig()) {
      store.results = {};
      store.sig = sig();
      saveStore();
      setTimeout(() => toast('页面重新发布过，上次的结果已清空'), 300);
    } else {
      store.sig = sig();
      saveStore();
    }

    buildAll();
    bindEvents();
    showDomain(location.hash.replace(/^#/, '') || 'overview');
    refreshEnv(true);
  }

  init();
})();
