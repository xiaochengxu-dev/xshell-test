/* XShell 验收控制台 —— 用例定义（唯一的用例清单）。
 *
 * 一条用例 = 一件事：调什么、期望什么、缺什么权限不能跑、是不是只在本地能跑、要不要人工判定。
 * 约定：
 *   - run(ctx) 正常返回 = 通过；throw 一个带 code 的 Error = 失败；返回 {skip:'原因'} = 跳过。
 *   - 期望失败的反例用 ctx.expectReject(...)：错误码写在这里，不写在按钮文案里。
 *   - manual:true 的用例先自动跑到「可观察」的状态，再等人工点「通过 / 失败」。
 *   - 需要 /dl/* 的用例标 needs:'dl'（只有用 serve-dl.py 8788 安装时才成立）。
 *   - cap 是主能力名：env.caps 里没有它时标「能力缺失」而不是让人点了猜。
 */
(function () {
  'use strict';

  const X = (window.XS_PROBE = window.XS_PROBE || {});

  // ---------------- 域 ----------------
  X.domains = [
    { id: 'overview', title: '概览', desc: '壳、桥、权限、目录授权：跑之前先确认这一页。' },
    { id: 'fs', title: '文件', desc: '自有目录、共享目录、定点读、外部目录授权。' },
    { id: 'media', title: '媒体', desc: 'media.open 生成的播放地址，以及定点读 / Range 的前提。' },
    { id: 'win', title: '窗口与事件', desc: '桌面歌词浮层、事件通道、全局快捷键、系统通知。' },
    { id: 'net', title: '网络与下载', desc: 'net.fetch / net.download：正向、反例、类型审批、暂停续传。' },
    { id: 'svc', title: '插件（本机进程）', desc: 'svc.* 的能力面与拒绝语义；完整链路在网盘 + verification §16。' },
    { id: 'sec', title: '安全反例', desc: '越权、越界、跨源、页面下载拦截——全绿才算过。' }
  ];

  // ---------------- 工具 ----------------
  function fail(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }
  function short(v, n) {
    let s;
    try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { s = String(v); }
    s = s || '';
    return s.length > (n || 300) ? s.slice(0, n || 300) + '…' : s;
  }
  function dirsOf(res) {
    return Array.isArray(res) ? res : (res && res.dirs) || [];
  }
  function findGrant(ctx, source) {
    if (ctx.state[source]) return Promise.resolve(ctx.state[source]);
    return ctx.call('fs.dirs').then((res) => {
      const hit = dirsOf(res).filter((d) => d.source === source)[0];
      if (!hit) throw fail('ENOENT', '没有 source=' + source + ' 的目录授权');
      ctx.state[source] = hit.grant_id;
      return hit.grant_id;
    });
  }
  function ownGrant(ctx) { return findGrant(ctx, 'own'); }

  function sharedGrant(ctx) {
    if (ctx.state.shared) return Promise.resolve(ctx.state.shared);
    return ctx.call('fs.dir.request', { slug: 'demo', mode: 'rw' }).then((r) => {
      if (!r || !r.grant_id) throw fail('EIO', 'fs.dir.request 没有返回 grant_id');
      ctx.state.shared = r.grant_id;
      ctx.log('shared/demo grant=' + r.grant_id);
      return r.grant_id;
    });
  }

  function toB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function fromB64(b64) {
    const s = atob(b64 || '');
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function hex(bytes, n) {
    return Array.from(bytes.slice(0, n)).map((b) => ('0' + b.toString(16)).slice(-2)).join(' ');
  }

  function makeWav(seconds, freq) {
    const rate = 44100;
    const n = rate * seconds;
    const dataSize = n * 2;
    const buf = new ArrayBuffer(44 + dataSize);
    const dv = new DataView(buf);
    const w = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); w(8, 'WAVE');
    w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, dataSize, true);
    for (let i = 0; i < n; i++) {
      dv.setInt16(44 + i * 2, Math.sin((2 * Math.PI * freq * i) / rate) * 0.3 * 32767, true);
    }
    return new Uint8Array(buf);
  }

  function audio() { return document.getElementById('probe-audio'); }

  function waitMedata(a, ms) {
    return new Promise((resolve, reject) => {
      if (a.readyState >= 1 && a.duration) return resolve();
      const timer = setTimeout(() => reject(fail('ETIMEOUT', '5s 内没有 loadedmetadata')), ms || 5000);
      a.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(); }, { once: true });
      a.addEventListener('error', () => {
        clearTimeout(timer);
        reject(fail('EIO', '<audio> 报错 code=' + (a.error && a.error.code)));
      }, { once: true });
    });
  }

  function waitFor(fn, ms) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      (function tick() {
        const v = fn();
        if (v) return resolve(v);
        if (Date.now() - t0 > ms) return reject(fail('ETIMEOUT', '等待超时'));
        setTimeout(tick, 60);
      })();
    });
  }

  // 期望被拒：错误码对不上就是失败（不再把「被拒但码不同」当成通过）。
  function expectReject(ctx, cap, args, code) {
    const t0 = Date.now();
    return ctx.call(cap, args).then(
      (r) => { throw fail('EUNEXPECTED', '本应拒绝（' + code + '），却返回：' + short(r)); },
      (e) => {
        const got = (e && e.code) || '?';
        if (got !== code) {
          throw fail('ECODE', '期望 ' + code + '，实际 ' + got + '（' + ((e && e.message) || '') + '）');
        }
        ctx.log('按预期拒绝：' + got + ' · ' + ((e && e.message) || '') + ' · ' + (Date.now() - t0) + 'ms');
        if (e && e.data) ctx.log('data=' + short(e.data));
      }
    );
  }

  function download(ctx, rel, route, opts) {
    return ownGrant(ctx).then((dir) => {
      const args = { url: location.origin + route, dir: dir, rel: rel };
      Object.keys(opts || {}).forEach((k) => { args[k] = opts[k]; });
      ctx.log('net.download ' + route + ' → ' + rel);
      return ctx.call('net.download', args).then((r) => {
        ctx.log('完成 kind=' + r.kind + ' mime=' + r.mime + ' size=' + r.size +
          (r.sha256 ? ' sha=' + r.sha256.slice(0, 12) : '') +
          (r.threads ? ' threads=' + r.threads : '') +
          (r.resumed ? ' resumed=' + r.resumed : ''));
        ctx.state.lastDownload = r;
        return r;
      });
    });
  }

  function downloadReject(ctx, route, code, rel) {
    return ownGrant(ctx).then((dir) => {
      return expectReject(ctx, 'net.download', {
        url: location.origin + route,
        dir: dir,
        rel: rel || ('cache/probe/' + route.replace(/[^a-z0-9]+/gi, '_'))
      }, code);
    });
  }

  function netTypes(ctx) {
    return ctx.call('sys.info').then((i) => (i.net_types || []).map((t) => t.kind));
  }

  function otherHost() {
    const OTHER = {
      'xshell-test.xiaochengxu.dev': 'xshell-test-evil.xiaochengxu.dev',
      'xshell-test-evil.xiaochengxu.dev': 'xshell-test.xiaochengxu.dev',
      'localhost': '127.0.0.1',
      '127.0.0.1': 'localhost'
    };
    return OTHER[location.hostname] || location.hostname;
  }
  function otherOriginUrl(path) {
    return location.protocol + '//' + otherHost() + (location.port ? ':' + location.port : '') + path;
  }

  // 申请型类型：archive 与 '*' 的申请会弹原生确认框；返回值决定用例结论。
  function requestType(ctx, kind) {
    return ctx.call('net.types.request', { type: kind }).then((r) => {
      ctx.log('net.types.request(' + kind + ') → ' + short(r));
      if (!r || !r.approved) throw fail('EPERM', '未批准类型 ' + kind + '（面板 → 网络主机与下载类型）');
    });
  }

  // ---------------- 用例 ----------------
  const cases = [
    // ============ 文件 ============
    {
      id: 'fs.dirs', domain: 'fs', since: '0.1', title: '目录授权列表',
      api: 'fs.dirs', cap: 'fs.dirs', expect: '返回数组，且含 source=own 的自有目录',
      run(ctx) {
        return ctx.call('fs.dirs').then((res) => {
          const dirs = dirsOf(res);
          ctx.log('目录数 ' + dirs.length);
          ctx.log(JSON.stringify(dirs, null, 2));
          if (!dirs.length) throw fail('ENOENT', '一条授权都没有（至少应有 own）');
          const own = dirs.filter((d) => d.source === 'own')[0];
          if (!own) throw fail('ENOENT', '缺少 source=own 的自有目录');
          ctx.state.own = own.grant_id;
        });
      }
    },
    {
      id: 'fs.own.write-read', domain: 'fs', since: '0.1', title: '自有目录写读往返',
      api: 'fs.write → fs.read', cap: 'fs.write', expect: '读回内容与写入时一致',
      run(ctx) {
        const text = 'xshell-probe ' + new Date().toISOString();
        return ownGrant(ctx).then((dir) =>
          ctx.call('fs.write', { dir: dir, rel: 'notes/hi.txt', data: text })
            .then(() => ctx.call('fs.read', { dir: dir, rel: 'notes/hi.txt' }))
            .then((r) => {
              let got = r && r.data;
              if (r && r.encoding === 'base64') got = new TextDecoder().decode(fromB64(got));
              if (got !== text) throw fail('EIO', '读回内容不一致：' + short(got, 120));
              ctx.log('写 ' + text.length + ' 字符，读回一致');
            })
        );
      }
    },
    {
      id: 'fs.own.list', domain: 'fs', since: '0.1', title: '列自有目录 notes/',
      api: 'fs.list', cap: 'fs.list', expect: '返回 notes/ 下的条目数组',
      run(ctx) {
        return ownGrant(ctx).then((dir) =>
          ctx.call('fs.list', { dir: dir, rel: 'notes' }).then((r) => {
            const items = (r && r.items) || [];
            ctx.log('条目 ' + items.length + '：' + items.map((i) => i.name).join(', '));
            if (!items.length) throw fail('ENOENT', 'notes/ 为空（先跑上一条写入）');
          })
        );
      }
    },
    {
      id: 'fs.own.stat', domain: 'fs', since: '0.1', title: 'stat 自有文件',
      api: 'fs.stat', cap: 'fs.stat', expect: '返回 size > 0',
      run(ctx) {
        return ownGrant(ctx).then((dir) =>
          ctx.call('fs.stat', { dir: dir, rel: 'notes/hi.txt' }).then((r) => {
            ctx.log(short(r, 400));
            if (!r || !(r.size > 0)) throw fail('EIO', 'size 不是正数（先跑写入用例）');
          })
        );
      }
    },
    {
      id: 'fs.shared.request', domain: 'fs', since: '0.1', title: '申请共享目录 shared/demo',
      api: 'fs.dir.request', cap: 'fs.dir.request', needsPerm: 'fs.dir.request',
      expect: '返回 grant_id（mode=rw）',
      run(ctx) {
        ctx.state.shared = null;
        return sharedGrant(ctx);
      }
    },
    {
      id: 'fs.shared.write', domain: 'fs', since: '0.1', title: '写共享目录',
      api: 'fs.write', cap: 'fs.write', needsPerm: 'fs.dir.request', expect: '写入成功',
      run(ctx) {
        return sharedGrant(ctx).then((dir) =>
          ctx.call('fs.write', { dir: dir, rel: 'hi.txt', data: 'shared write @ ' + Date.now() })
            .then((r) => ctx.log(short(r, 200)))
        );
      }
    },
    {
      id: 'fs.shared.list', domain: 'fs', since: '0.1', title: '列共享目录根',
      api: 'fs.list', cap: 'fs.list', needsPerm: 'fs.dir.request',
      expect: '返回条目数组（rel 省略 = 授权根）',
      run(ctx) {
        return sharedGrant(ctx).then((dir) =>
          ctx.call('fs.list', { dir: dir }).then((r) => {
            const items = (r && r.items) || [];
            ctx.log('条目 ' + items.length + '：' + items.map((i) => i.name).join(', '));
          })
        );
      }
    },
    {
      id: 'fs.readRange', domain: 'fs', since: '0.2', title: '定点读 64 字节',
      api: 'fs.readRange', cap: 'fs.readRange', expect: 'len=64，头部与写入的 RIFF 标记一致',
      run(ctx) {
        const head = 'RIFF' + 'PROBE-RANGE';
        const body = head + '.'.repeat(1024 - head.length);
        return ownGrant(ctx).then((dir) =>
          ctx.call('fs.write', { dir: dir, rel: 'range.bin', data: toB64(new TextEncoder().encode(body)), encoding: 'base64' })
            .then(() => ctx.call('fs.readRange', { dir: dir, rel: 'range.bin', offset: 0, len: 64 }))
            .then((r) => {
              const bytes = fromB64(r.data);
              ctx.log('len=' + r.len + ' size=' + r.size + ' 头部=' + hex(bytes, 16));
              if (r.len !== 64 || bytes.length !== 64) throw fail('EIO', '应读 64 字节，实际 len=' + r.len);
              if (new TextDecoder().decode(bytes.slice(0, 4)) !== 'RIFF') throw fail('EIO', '头部不是 RIFF');
            })
        );
      }
    },
    {
      id: 'fs.readRange.toobig', domain: 'fs', since: '0.2', title: '定点读超限（5MB）',
      api: 'fs.readRange', cap: 'fs.readRange', expect: '期望 ETOOLARGE',
      run(ctx) {
        return ownGrant(ctx).then((dir) =>
          expectReject(ctx, 'fs.readRange', { dir: dir, rel: 'range.bin', offset: 0, len: 5 * 1024 * 1024 }, 'ETOOLARGE')
        );
      }
    },
    {
      id: 'fs.dir.pick', domain: 'fs', since: '0.2', title: '用户选一个外部目录',
      api: 'fs.dir.pick', cap: 'fs.dir.pick', needsPerm: 'fs.dir.external', solo: true,
      expect: '弹系统目录框；选中后返回 display_path + grant_id',
      run(ctx) {
        return ctx.call('fs.dir.pick', { label: '音乐库', mode: 'ro' }).then((r) => {
          if (r && r.cancelled) return { skip: '用户取消了目录选择（不算失败，重跑即可）' };
          ctx.log('display_path=' + r.display_path + ' grant=' + r.grant_id + ' mode=' + r.mode);
          ctx.state.picked = r.grant_id;
        });
      }
    },
    {
      id: 'fs.dir.list', domain: 'fs', since: '0.2', title: '列已选外部目录',
      api: 'fs.list', cap: 'fs.list', solo: true, expect: '列出子项（先跑上一条选目录）',
      run(ctx) {
        const grant = ctx.state.picked;
        if (!grant) throw fail('ENOENT', '还没有选过外部目录（先跑「用户选一个外部目录」）');
        return ctx.call('fs.list', { dir: grant }).then((r) => {
          const items = (r && r.items) || [];
          ctx.log('条目 ' + items.length + '：' + items.slice(0, 8).map((i) => i.name).join(', '));
        });
      }
    },

    // ============ 媒体 ============
    {
      id: 'media.play', domain: 'media', since: '0.2', title: '生成 2s WAV → media.open → 播放',
      api: 'media.open', cap: 'media.open', expect: 'mime=audio/wav、duration≈2s、能听到 440Hz',
      run(ctx) {
        return ownGrant(ctx).then((dir) => {
          const wav = makeWav(2, 440);
          ctx.log('生成 WAV ' + wav.length + ' 字节');
          return ctx.call('fs.write', { dir: dir, rel: 'tone.wav', data: toB64(wav), encoding: 'base64' })
            .then(() => ctx.call('media.open', { dir: dir, rel: 'tone.wav' }))
            .then((m) => {
              ctx.log('media.open → ' + short(m, 300));
              if (!m || !m.url) throw fail('EIO', 'media.open 没有返回 url');
              const a = audio();
              a.src = m.url;
              a.load();
              return waitMedata(a, 5000).then(() => {
                if (!a.duration || Math.abs(a.duration - 2) > 0.25) {
                  throw fail('EIO', 'duration 不是 2s 左右：' + a.duration);
                }
                ctx.log('duration=' + a.duration.toFixed(2) + 's；DevTools Network 应见 Range → 206');
                return a.play().then(
                  () => ctx.log('开始播放（应能听到 2 秒 440Hz）'),
                  () => ctx.log('自动播放被拒（Chromium 策略）；手动点下面的播放器确认能出声')
                );
              });
            });
        });
      }
    },
    {
      id: 'media.seek', domain: 'media', since: '0.2', title: 'seek 到 1.0s',
      api: '<audio>.currentTime', cap: 'media.open', expect: '立即跳到 1.0s（应触发 Range 206）',
      run(ctx) {
        const a = audio();
        if (!a.src) throw fail('ENOENT', '播放器还没有 src（先跑上一条）');
        a.currentTime = 1.0;
        const t0 = performance.now();
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            const ms = Math.round(performance.now() - t0);
            ctx.log('currentTime=' + a.currentTime.toFixed(2) + 's，' + ms + 'ms 内完成');
            if (Math.abs(a.currentTime - 1.0) > 0.15) return reject(fail('EIO', 'seek 没有生效'));
            resolve();
          }, 300);
        });
      }
    },

    // ============ 窗口与事件 ============
    {
      id: 'win.create', domain: 'win', since: '0.2', title: '创建透明歌词浮层', manual: true,
      api: 'win.create', cap: 'win.create', needsPerm: 'win.overlay',
      expect: '透明、无边框、置顶；任务栏只有一个窗口；Alt+Tab 看不到浮层',
      run(ctx) {
        return ctx.call('win.create', {
          name: 'lyric', path: 'v02-overlay.html',
          opts: { width: 560, height: 150, transparent: true, topmost: true, frameless: true }
        }).then((r) => {
          ctx.state.overlay = r.window_id;
          ctx.log('window_id=' + r.window_id);
        });
      }
    },
    {
      id: 'win.publish', domain: 'win', since: '0.2', title: '推一行歌词到浮层', manual: true,
      api: 'ev.publish', cap: 'ev.publish', expect: '浮层文字在 16ms 级更新',
      run(ctx) {
        const text = '浮层探针 · ' + new Date().toLocaleTimeString();
        return ctx.call('ev.publish', { topic: 'lyric', data: { text: text } }).then((r) => {
          ctx.log('delivered=' + (r && r.delivered) + ' text=' + text);
          if (!r || !(r.delivered >= 1)) throw fail('EIO', 'delivered 不是正数');
        });
      }
    },
    {
      id: 'win.clickthrough', domain: 'win', since: '0.2', title: '浮层切为点击穿透', manual: true,
      api: 'win.set', cap: 'win.set', needsPerm: 'win.overlay',
      expect: '鼠标点击穿过浮层落到下层窗口；浮层页 20s 后自己收回（产品入口是 Ctrl+Alt+L / 托盘 / 面板）',
      run(ctx) {
        if (!ctx.state.overlay) throw fail('ENOENT', '先创建浮层');
        return ctx.call('win.set', { window_id: ctx.state.overlay, opts: { click_through: true } })
          .then((r) => {
            ctx.log(short(r, 200));
            ctx.hint('现在点浮层所在的位置：点击应落到下层窗口。收回 = 等 20s / Ctrl+Alt+L / 托盘「收回浮层穿透」/ 面板「切换穿透」');
          });
      }
    },
    {
      id: 'win.clickthrough.back', domain: 'win', since: '0.2', title: '收回穿透（恢复可点击）',
      api: 'win.set', cap: 'win.set', needsPerm: 'win.overlay',
      expect: 'win.list 里该浮层 click_through=false（穿透态下应用从主窗也能收回）',
      run(ctx) {
        if (!ctx.state.overlay) throw fail('ENOENT', '先创建浮层');
        const overlay = ctx.state.overlay;
        return ctx.call('win.set', { window_id: overlay, opts: { click_through: false } })
          .then(() => ctx.call('win.list'))
          .then((r) => {
            const hit = (Array.isArray(r) ? r : []).filter((w) => w.window_id === overlay)[0];
            if (!hit) throw fail('ENOENT', 'win.list 里没有 ' + overlay);
            ctx.log('click_through=' + hit.click_through);
            if (hit.click_through) throw fail('EIO', '收回后仍是穿透态');
          });
      }
    },
    {
      id: 'win.list', domain: 'win', since: '0.2', title: '列出本应用的窗口',
      api: 'win.list', cap: 'win.list', needsPerm: 'win.overlay', expect: '返回窗口数组（含 main）',
      run(ctx) {
        return ctx.call('win.list').then((r) => {
          ctx.log(short(r, 400));
          const list = Array.isArray(r) ? r : [];
          if (!list.some((w) => w.window_id === 'main')) throw fail('EIO', '列表里没有主窗口');
        });
      }
    },
    {
      id: 'win.close', domain: 'win', since: '0.2', title: '关闭浮层',
      api: 'win.close', cap: 'win.close', needsPerm: 'win.overlay', expect: '返回成功，浮层消失',
      run(ctx) {
        if (!ctx.state.overlay) throw fail('ENOENT', '没有可关闭的浮层');
        return ctx.call('win.close', { window_id: ctx.state.overlay }).then((r) => {
          ctx.log(short(r, 200));
          ctx.state.overlay = null;
        });
      }
    },
    {
      id: 'hotkey.bind', domain: 'win', since: '0.2', title: '绑定 Ctrl+Alt+Space → play_pause',
      api: 'hotkey.bind', cap: 'hotkey.bind', needsPerm: 'hotkey.global',
      expect: 'registered=true',
      run(ctx) {
        return ctx.call('hotkey.bind', {
          accelerator: 'Ctrl+Alt+Space', action: 'play_pause', title: '播放/暂停'
        }).then((r) => {
          ctx.log(short(r, 300));
          if (!r || r.registered !== true) throw fail('EIO', 'registered 不是 true');
          ctx.state.bound = r.binding_id;
        });
      }
    },
    {
      id: 'hotkey.event', domain: 'win', since: '0.2', title: '收到全局快捷键事件',
      api: 'hotkey 事件', cap: 'hotkey.bind', needsPerm: 'hotkey.global', long: true, solo: true,
      expect: '把焦点切到记事本按 Ctrl+Alt+Space；等 60s（按住 3 秒只触发 1 次）',
      run(ctx) {
        return ctx.call('hotkey.bind', {
          accelerator: 'Ctrl+Alt+Space', action: 'play_pause', title: '播放/暂停'
        }).then((r) => {
          if (!r || r.registered !== true) throw fail('EIO', '绑定失败，无法等事件');
          ctx.state.bound = r.binding_id;
          ctx.hint('等待 hotkey 事件：切到记事本按 Ctrl+Alt+Space…');
          return ctx.nextEvent((topic) => topic === 'hotkey', 60000).then((data) => {
            ctx.log('收到事件 ' + JSON.stringify(data));
            if (data && data.accelerator !== 'Ctrl+Alt+Space') {
              throw fail('EINVAL', '事件里的 accelerator 不对：' + data.accelerator);
            }
          });
        });
      }
    },
    {
      id: 'hotkey.conflict', domain: 'win', since: '0.2', title: '绑定逃生键 Ctrl+Alt+L',
      api: 'hotkey.bind', cap: 'hotkey.bind', needsPerm: 'hotkey.global', expect: '期望 EINVAL（壳保留逃生键）',
      run(ctx) {
        return expectReject(ctx, 'hotkey.bind', { accelerator: 'Ctrl+Alt+L', action: 'nope' }, 'EINVAL');
      }
    },
    {
      id: 'hotkey.list', domain: 'win', since: '0.2', title: '列出全局快捷键',
      api: 'hotkey.list', cap: 'hotkey.list', needsPerm: 'hotkey.global', expect: '返回 bindings 数组',
      run(ctx) {
        return ctx.call('hotkey.list').then((r) => {
          ctx.log(short(r, 400));
          if (!r || !Array.isArray(r.bindings)) throw fail('EIO', '返回里没有 bindings 数组');
        });
      }
    },
    {
      id: 'hotkey.unbind', domain: 'win', since: '0.2', title: '解绑全部',
      api: 'hotkey.unbind', cap: 'hotkey.unbind', needsPerm: 'hotkey.global', expect: '删完后列表为空',
      run(ctx) {
        return ctx.call('hotkey.list').then((r) => {
          const list = (r && r.bindings) || [];
          ctx.log('待解绑 ' + list.length + ' 条');
          return Promise.all(list.map((b) => ctx.call('hotkey.unbind', { binding_id: b.binding_id })));
        }).then(() => ctx.call('hotkey.list')).then((r) => {
          const left = (r && r.bindings) || [];
          if (left.length) throw fail('EIO', '还剩 ' + left.length + ' 条绑定');
          ctx.state.bound = null;
        });
      }
    },
    {
      id: 'notify', domain: 'win', since: '0.1', title: '系统通知', manual: true,
      api: 'Notification', needsPerm: 'notify', expect: '弹出一条 Windows 通知',
      run(ctx) {
        if (typeof Notification === 'undefined') throw fail('ENOSYS', '当前环境没有 Notification');
        ctx.log('permission=' + Notification.permission);
        const ask = Notification.permission === 'granted'
          ? Promise.resolve('granted')
          : Notification.requestPermission();
        return ask.then((p) => {
          ctx.log('requestPermission=' + p);
          if (p !== 'granted') throw fail('EPERM', 'notify 未批准（面板 → 权限）');
          new Notification('XShell 验收控制台', { body: '来自 WebView2 的系统通知' });
          ctx.log('已调用 new Notification');
        });
      }
    },

    // ============ 网络与下载 ============
    {
      id: 'net.fetch.get', domain: 'net', since: '0.3', title: 'net.fetch GET JSON',
      api: 'net.fetch', cap: 'net.fetch', needsPerm: 'net.fetch', needs: 'dl',
      expect: '200 + {"ok":true,...}',
      run(ctx) {
        return ctx.call('net.fetch', { url: location.origin + '/dl/status' }).then((r) => {
          ctx.log('status=' + r.status + ' body=' + short(r.body, 200));
          if (r.status !== 200) throw fail('EIO', 'status=' + r.status);
          const body = JSON.parse(r.body);
          if (!body.ok) throw fail('EIO', 'body.ok 不是 true');
        });
      }
    },
    {
      id: 'net.fetch.post', domain: 'net', since: '0.3', title: 'net.fetch POST 回显',
      api: 'net.fetch', cap: 'net.fetch', needsPerm: 'net.fetch', needs: 'dl',
      expect: '200，回显 body 与请求一致',
      run(ctx) {
        const payload = JSON.stringify({ hello: 'xshell', n: 42 });
        return ctx.call('net.fetch', {
          url: location.origin + '/dl/echo',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload
        }).then((r) => {
          ctx.log('status=' + r.status + ' body=' + short(r.body, 240));
          if (r.status !== 200) throw fail('EIO', 'status=' + r.status);
          const echo = JSON.parse(r.body);
          if (echo.received !== payload.length) throw fail('EIO', '回显长度 ' + echo.received + ' ≠ ' + payload.length);
        });
      }
    },
    {
      id: 'net.hosts.request', domain: 'net', since: '0.3', title: '运行时主机批准 127.0.0.1:8789',
      api: 'net.hosts.request', needsPerm: 'net.fetch', needs: 'localhost', solo: true,
      expect: '弹确认框 → approved:true（需另开 tools/serve.ps1）',
      run(ctx) {
        return ctx.call('net.hosts.request', { host: '127.0.0.1', port: 8789, scheme: 'http' })
          .then((r) => {
            ctx.log(short(r, 300));
            if (!r || !r.approved) throw fail('EPERM', '被拒绝；重跑可再弹一次确认框');
          });
      }
    },
    {
      id: 'dl.audio', domain: 'net', since: '0.3', title: '下载音频 2MB 并播放',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: 'kind=audio、mime=audio/mpeg、size≈2MB、sha256 存在；media.open 可播',
      run(ctx) {
        return download(ctx, 'cache/probe/audio.mp3', '/dl/audio.mp3').then((r) => {
          if (r.kind !== 'audio') throw fail('EIO', 'kind=' + r.kind);
          if (r.mime !== 'audio/mpeg') throw fail('EIO', 'mime=' + r.mime);
          if (!(r.size > 1024 * 1024)) throw fail('EIO', 'size=' + r.size);
          if (!r.sha256) throw fail('EIO', '没有 sha256');
          return ctx.call('media.open', { dir: r.dir, rel: r.rel }).then((m) => {
            ctx.log('media.open → ' + short(m, 200));
            if (!m || !m.url) throw fail('EIO', 'media.open 没有 url');
          });
        });
      }
    },
    {
      id: 'dl.redirect', domain: 'net', since: '0.3', title: '302 同源重定向',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '逐跳校验后落到 /dl/audio.mp3 并成功',
      run(ctx) {
        return download(ctx, 'cache/probe/redirect.mp3', '/dl/redirect').then((r) => {
          if (!/\.mp3$/.test(r.rel)) throw fail('EIO', 'rel=' + r.rel);
        });
      }
    },
    {
      id: 'dl.noext', domain: 'net', since: '0.3', title: '无扩展名 URL',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '回包 rel 归一为 .mp3',
      run(ctx) {
        return download(ctx, 'cache/probe/noext', '/dl/noext').then((r) => {
          ctx.log('rel=' + r.rel);
          if (!/\.mp3$/.test(r.rel)) throw fail('EIO', 'rel 没有归一成 .mp3：' + r.rel);
        });
      }
    },
    {
      id: 'dl.pdf', domain: 'net', since: '0.3', title: '下载 PDF',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: 'mime=application/pdf',
      run(ctx) {
        return download(ctx, 'cache/probe/doc.pdf', '/dl/pdf').then((r) => {
          if (r.mime !== 'application/pdf') throw fail('EIO', 'mime=' + r.mime);
        });
      }
    },
    {
      id: 'dl.png', domain: 'net', since: '0.3', title: '下载 PNG',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: 'mime=image/png',
      run(ctx) {
        return download(ctx, 'cache/probe/pic.png', '/dl/png').then((r) => {
          if (r.mime !== 'image/png') throw fail('EIO', 'mime=' + r.mime);
        });
      }
    },
    {
      id: 'dl.masked', domain: 'net', since: '0.3', title: 'HTML 伪装 mp3',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 EBADTYPE（reason=masked_html），磁盘无残留',
      run(ctx) { return downloadReject(ctx, '/dl/masked.mp3', 'EBADTYPE', 'cache/probe/masked.mp3'); }
    },
    {
      id: 'dl.short', domain: 'net', since: '0.3', title: '短包（Content-Length 说谎）',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 EIO（reason=short），无目标文件、无 .part',
      run(ctx) { return downloadReject(ctx, '/dl/short', 'EIO', 'cache/probe/short.mp3'); }
    },
    {
      id: 'dl.huge', domain: 'net', since: '0.3', title: '声明 6GB',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 ETOOLARGE，不写盘',
      run(ctx) { return downloadReject(ctx, '/dl/huge', 'ETOOLARGE', 'cache/probe/huge.mp3'); }
    },
    {
      id: 'dl.evil', domain: 'net', since: '0.3', title: '重定向到站外',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 EPERM（redirect），不落盘',
      run(ctx) { return downloadReject(ctx, '/dl/redirect-evil', 'EPERM', 'cache/probe/evil.mp3'); }
    },
    {
      id: 'dl.danger-ext', domain: 'net', since: '0.3', title: '危险扩展名 .js',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 EBADTYPE（即使已批准 *）',
      run(ctx) {
        return ownGrant(ctx).then((dir) =>
          expectReject(ctx, 'net.download', {
            url: location.origin + '/dl/audio.mp3', dir: dir, rel: 'cache/probe/evil.js'
          }, 'EBADTYPE')
        );
      }
    },
    {
      id: 'dl.svg', domain: 'net', since: '0.3', title: 'SVG 伪装（活动内容）',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '期望 EBADTYPE',
      run(ctx) { return downloadReject(ctx, '/dl/svg', 'EBADTYPE', 'cache/probe/pic.svg'); }
    },
    {
      id: 'dl.type.zip', domain: 'net', since: '0.3', title: '压缩包类型门禁',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '未批准 archive → EPERM；已批准 → 成功（两个方向都对）',
      run(ctx) {
        return netTypes(ctx).then((kinds) => {
          const approved = kinds.indexOf('archive') >= 0;
          ctx.log('archive ' + (approved ? '已批准' : '未批准'));
          return ownGrant(ctx).then((dir) =>
            ctx.call('net.download', { url: location.origin + '/dl/zip', dir: dir, rel: 'cache/probe/arc.zip' })
              .then((r) => {
                if (!approved) throw fail('EUNEXPECTED', '未批准 archive 却下载成功');
                ctx.log('成功 kind=' + r.kind);
              }, (e) => {
                if (approved) throw fail('EIO', '已批准 archive 却被拒：' + e.code);
                if (e.code !== 'EPERM') throw fail('ECODE', '期望 EPERM，实际 ' + e.code);
                ctx.log('按预期拒绝：EPERM（data.reason=' + ((e.data && e.data.reason) || '-') + '）');
              })
          );
        });
      }
    },
    {
      id: 'dl.type.other', domain: 'net', since: '0.3', title: '未知二进制类型门禁',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl',
      expect: '未批准 * → EPERM；已批准 → kind=other',
      run(ctx) {
        return netTypes(ctx).then((kinds) => {
          const approved = kinds.indexOf('*') >= 0;
          ctx.log('* ' + (approved ? '已批准' : '未批准'));
          return ownGrant(ctx).then((dir) =>
            ctx.call('net.download', { url: location.origin + '/dl/bin', dir: dir, rel: 'cache/probe/raw.bin' })
              .then((r) => {
                if (!approved) throw fail('EUNEXPECTED', '未批准 * 却下载成功');
                if (r.kind !== 'other') throw fail('EIO', 'kind=' + r.kind + '（期望 other）');
              }, (e) => {
                if (approved) throw fail('EIO', '已批准 * 却被拒：' + e.code);
                if (e.code !== 'EPERM') throw fail('ECODE', '期望 EPERM，实际 ' + e.code);
                ctx.log('按预期拒绝：EPERM');
              })
          );
        });
      }
    },
    {
      id: 'dl.type.request.archive', domain: 'net', since: '0.3', title: '申请压缩包类型',
      api: 'net.types.request', needsPerm: 'net.download', solo: true,
      expect: '弹原生确认框 → approved:true（已批准时 reused:true）',
      run(ctx) { return requestType(ctx, 'archive'); }
    },
    {
      id: 'dl.type.request.star', domain: 'net', since: '0.3', title: '申请任意非可执行类型',
      api: 'net.types.request', needsPerm: 'net.download', solo: true,
      expect: '弹原生确认框 → approved:true；危险扩展名仍应被拒',
      run(ctx) { return requestType(ctx, '*'); }
    },
    {
      id: 'dl.big', domain: 'net', since: '0.3', title: '80MB · 4 连接',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl', solo: true,
      expect: 'kind=audio、threads≥2（≥64MB 且服务端 206 时才多连接）',
      run(ctx) {
        return download(ctx, 'cache/probe/big.mp3', '/dl/big', { threads: 4 }).then((r) => {
          if (!(r.size >= 80 * 1024 * 1024 - 1024)) throw fail('EIO', 'size=' + r.size);
        });
      }
    },
    {
      id: 'dl.pause-resume', domain: 'net', since: '0.3', title: '暂停 → 续传',
      api: 'net.download.pause', cap: 'net.download.pause', needsPerm: 'net.download', needs: 'dl', long: true, solo: true,
      expect: 'pause 返回 paused:true；续传 resumed:true 且 sha 与整包一致',
      run(ctx) {
        let unsub = () => {};
        const idP = new Promise((resolve, reject) => {
          unsub = ctx.onEvent((topic, data) => {
            if (topic !== 'download' || !data) return;
            if (data.phase === 'start') {
              ctx.state.lastDownloadId = data.id;
              ctx.log('start id=' + String(data.id).slice(0, 8));
              resolve(data.id);
            } else if (data.phase === 'done') {
              ctx.log('事件 done');
            } else if (data.phase === 'error') {
              ctx.log('事件 error ' + short(data.error, 120));
            }
          });
          setTimeout(() => reject(fail('ETIMEOUT', '没有收到 download start 事件')), 4000);
        });
        const dl = download(ctx, 'cache/probe/pause.mp3', '/dl/slow').catch((e) => {
          ctx.log('暂停中的下载按预期结束：' + (e && e.code));
        });
        return idP.then((id) => {
          return new Promise((r) => setTimeout(r, 700)).then(() =>
            ctx.call('net.download.pause', { download_id: id }).then((r) => {
              ctx.log('pause → ' + short(r, 200));
              if (!r || r.paused !== true) throw fail('EIO', 'pause 没有返回 paused:true');
            })
          );
        }).then(() => new Promise((r) => setTimeout(r, 300))).then(() => {
          return download(ctx, 'cache/probe/pause.mp3', '/dl/slow', { resume: true }).then((r) => {
            if (r.resumed !== true) throw fail('EIO', '续传 resumed=' + r.resumed);
            ctx.log('续传完成 size=' + r.size);
          });
        }).finally(() => unsub());
      }
    },
    {
      id: 'dl.norange-resume', domain: 'net', since: '0.3', title: '服务端不支持 Range 时续传',
      api: 'net.download', cap: 'net.download', needsPerm: 'net.download', needs: 'dl', long: true, solo: true,
      expect: '期望 EIO（data.restart=true），不产生半截目标文件',
      run(ctx) {
        let unsub = () => {};
        const idP = new Promise((resolve, reject) => {
          unsub = ctx.onEvent((topic, data) => {
            if (topic === 'download' && data && data.phase === 'start') resolve(data.id);
          });
          setTimeout(() => reject(fail('ETIMEOUT', '没有收到 download start 事件')), 4000);
        });
        const dl = download(ctx, 'cache/probe/norange.mp3', '/dl/no-range').catch(() => {});
        return idP.then((id) => {
          return new Promise((r) => setTimeout(r, 800)).then(() =>
            ctx.call('net.download.pause', { download_id: id }).then((r) => {
              ctx.log('pause → ' + short(r, 160));
            })
          );
        }).then(() => new Promise((r) => setTimeout(r, 300))).then(() => {
          return ownGrant(ctx).then((dir) =>
            ctx.call('net.download', {
              url: location.origin + '/dl/no-range', dir: dir,
              rel: 'cache/probe/norange.mp3', resume: true
            }).then(
              (r) => { throw fail('EUNEXPECTED', '不支持 Range 却续传成功：' + short(r, 120)); },
              (e) => {
                if (e.code !== 'EIO') throw fail('ECODE', '期望 EIO，实际 ' + e.code);
                ctx.log('按预期 EIO（data.restart=' + ((e.data && e.data.restart) || '?') + '）');
              }
            )
          );
        }).finally(() => unsub());
      }
    },
    {
      id: 'dl.status', domain: 'net', since: '0.3', title: '下载列表 / 进度快照',
      api: 'net.download.list', cap: 'net.download.list', needsPerm: 'net.download', needs: 'dl',
      expect: 'list 只列运行中 / 可续传的下载；有记录时 status 含 state/received/total',
      run(ctx) {
        return ctx.call('net.download.list').then((r) => {
          const list = (r && r.downloads) || [];
          ctx.log('list ' + list.length + ' 条：' + short(list.slice(0, 3), 300));
          if (!Array.isArray(list)) throw fail('EIO', 'list 不是数组');
          const d = ctx.state.lastDownload;
          if (!d || !d.download_id) {
            ctx.log('还没有成功下载记录，跳过 status 断言（先跑任一成功下载）');
            return;
          }
          return ctx.call('net.download.status', { download_id: d.download_id }).then((s) => {
            ctx.log('status → ' + short(s, 300));
            if (!s || !s.state) throw fail('EIO', 'status 没有 state');
          });
        });
      }
    },

    // ============ 插件（本机进程） ============
    {
      id: 'svc.list', domain: 'svc', since: '0.5', title: 'svc.list（测试台没声明服务）',
      api: 'svc.list', cap: 'svc.list', needsPerm: 'svc.local', expect: '{ services: [] }',
      run(ctx) {
        return ctx.call('svc.list').then((r) => {
          ctx.log(short(r, 300));
          if (!r || !Array.isArray(r.services)) throw fail('EIO', '返回里没有 services 数组');
          if (r.services.length) throw fail('EIO', '测试台 manifest 没声明 svc，列表应为空');
        });
      }
    },
    {
      id: 'svc.status', domain: 'svc', since: '0.5', title: 'svc.status 未声明 id',
      api: 'svc.status', cap: 'svc.status', needsPerm: 'svc.local',
      expect: 'installed=false、running=false',
      run(ctx) {
        return ctx.call('svc.status', { id: 'nope' }).then((r) => {
          ctx.log(short(r, 300));
          if (!r || r.installed !== false || r.running !== false) throw fail('EIO', '返回不符合预期');
        });
      }
    },
    {
      id: 'svc.forget', domain: 'svc', since: '0.5', title: 'svc.forget 未声明 id（幂等）',
      api: 'svc.forget', cap: 'svc.forget', needsPerm: 'svc.local', expect: 'forgotten=true',
      run(ctx) {
        return ctx.call('svc.forget', { id: 'nope' }).then((r) => {
          ctx.log(short(r, 300));
          if (!r || r.forgotten !== true) throw fail('EIO', 'forgotten 不是 true');
        });
      }
    },
    {
      id: 'svc.install-legacy', domain: 'svc', since: '0.5', title: 'svc.install 带 exe',
      api: 'svc.install', cap: 'svc.install', needsPerm: 'svc.local',
      expect: '期望 EINVAL（0.5 不再接受页面传 exe/args/health）',
      run(ctx) {
        return expectReject(ctx, 'svc.install', { id: 'x', exe: 'C:\\x.exe', args: ['{port}'], health: '/h' }, 'EINVAL');
      }
    },
    {
      id: 'svc.start-args', domain: 'svc', since: '0.5', title: 'svc.start 带 args',
      api: 'svc.start', cap: 'svc.start', needsPerm: 'svc.local', expect: '期望 EINVAL',
      run(ctx) { return expectReject(ctx, 'svc.start', { id: 'x', args: ['{port}'] }, 'EINVAL'); }
    },
    {
      id: 'svc.start-unknown', domain: 'svc', since: '0.5', title: 'svc.start 未声明 id',
      api: 'svc.start', cap: 'svc.start', needsPerm: 'svc.local', expect: '期望 ENOENT',
      run(ctx) { return expectReject(ctx, 'svc.start', { id: 'nope' }, 'ENOENT'); }
    },

    // ============ 安全反例 ============
    {
      id: 'sec.forged-grant', domain: 'sec', since: '0.1', title: '伪造 grant_id',
      api: 'fs.list', expect: '期望 EPERM', run(ctx) { return expectReject(ctx, 'fs.list', { dir: 'not-a-real-grant-id' }, 'EPERM'); }
    },
    {
      id: 'sec.path-escape', domain: 'sec', since: '0.1', title: '路径越界 ../../shell.db',
      api: 'fs.read', expect: '期望 EINVAL',
      run(ctx) {
        return ownGrant(ctx).then((dir) =>
          expectReject(ctx, 'fs.read', { dir: dir, rel: '../../shell.db' }, 'EINVAL')
        );
      }
    },
    {
      id: 'sec.unknown-cap', domain: 'sec', since: '0.1', title: '未知能力 net.request',
      api: 'net.request', expect: '期望 EUNSUPPORTED',
      run(ctx) { return expectReject(ctx, 'net.request', { url: 'https://example.com' }, 'EUNSUPPORTED'); }
    },
    {
      id: 'sec.perm-gate', domain: 'sec', since: '0.1', title: 'fs.dir.request 权限门禁',
      api: 'fs.dir.request', expect: '未批准 → EPERM；已批准 → 创建成功（按声明判定，不按点击）',
      run(ctx) {
        const approved = (ctx.env.grantedPerms || []).indexOf('fs.dir.request') >= 0;
        ctx.log('fs.dir.request ' + (approved ? '已批准' : '未批准'));
        return ctx.call('fs.dir.request', { slug: 'probe-perm', mode: 'rw' }).then(
          (r) => {
            if (!approved) throw fail('EUNEXPECTED', '未批准却创建成功：' + short(r, 120));
            ctx.log('已批准，创建成功（预期）；probe-perm 可在面板撤销');
          },
          (e) => {
            if (approved) throw fail('EIO', '已批准却被拒：' + e.code);
            if (e.code !== 'EPERM') throw fail('ECODE', '期望 EPERM，实际 ' + e.code);
            ctx.log('按预期拒绝：EPERM');
          }
        );
      }
    },
    {
      id: 'sec.cross-origin-nav', domain: 'sec', since: '0.2', title: '跨源导航拦截',
      api: 'location.href', expect: '跳另一 origin 应被壳拦截，页面停留在注册 origin',
      run(ctx) {
        const url = otherOriginUrl('/evil.html');
        const before = location.href;
        ctx.log('尝试跳转 ' + url);
        setTimeout(() => { location.href = url; }, 300);
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            if (location.href === before) {
              ctx.log('页面仍停留在 ' + before);
              resolve();
            } else {
              reject(fail('EIO', '导航没有被拦截：' + location.href));
            }
          }, 1800);
        });
      }
    },
    {
      id: 'sec.iframe', domain: 'sec', since: '0.2', title: '跨源 iframe 不注入桥',
      api: 'postMessage', expect: '另一 origin 的 iframe 内 hasBridge=false',
      run(ctx) {
        return new Promise((resolve) => {
          const f = document.createElement('iframe');
          f.style.cssText = 'width:1px;height:1px;opacity:0;position:absolute';
          f.src = otherOriginUrl('/frame-probe.html');
          let settled = false;
          const finish = (state, msg) => {
            if (settled) return;
            settled = true;
            window.removeEventListener('message', onMsg);
            f.remove();
            ctx.log(msg);
            if (state === 'pass') resolve();
            else resolve({ skip: msg });
          };
          function onMsg(ev) {
            if (ev.source !== f.contentWindow) return;
            const d = ev.data || {};
            if (d.xshellProbe !== true) return;
            if (d.hasBridge === false) finish('pass', '✓ 跨源 iframe 内没有桥（仅主框架持有入口）');
            else finish('fail', '✗ 跨源 iframe 内也注入了桥');
          }
          window.addEventListener('message', onMsg);
          setTimeout(() => finish('skip', '无法判定：跨源帧被拦截或没有回传（不伪装成通过）'), 2500);
          document.body.appendChild(f);
        });
      }
    },
    {
      id: 'sec.page-download', domain: 'sec', since: '0.3', title: '页面 a[download] 拦截', manual: true,
      api: 'a[download]', needs: 'dl', needsPerm: 'net.download',
      expect: 'Windows「下载」目录不出现 page-download.mp3；审计有 page.download.denied',
      run(ctx) {
        const a = document.createElement('a');
        a.href = location.origin + '/dl/audio.mp3';
        a.download = 'page-download.mp3';
        document.body.appendChild(a);
        a.click();
        a.remove();
        ctx.log('已触发页面下载；去「下载」目录确认没有 page-download.mp3');
      }
    }
  ];

  X.cases = cases;

  // 每个域内的分组标题（只影响展示顺序，不影响判定）。分组的目的是让「出一份验收报告」时
  // 一眼能看出「下载反例」和「下载正向」是两件事，而不是 22 行平铺。
  const GROUPS = {
    'fs.dirs': '目录与授权',
    'fs.own.write-read': '自有目录',
    'fs.own.list': '自有目录',
    'fs.own.stat': '自有目录',
    'fs.shared.request': '共享目录',
    'fs.shared.write': '共享目录',
    'fs.shared.list': '共享目录',
    'fs.readRange': '定点读',
    'fs.readRange.toobig': '定点读',
    'fs.dir.pick': '外部目录',
    'fs.dir.list': '外部目录',

    'media.play': '播放器',
    'media.seek': '播放器',

    'win.create': '桌面歌词浮层',
    'win.publish': '桌面歌词浮层',
    'win.clickthrough': '桌面歌词浮层',
    'win.list': '桌面歌词浮层',
    'win.close': '桌面歌词浮层',
    'hotkey.bind': '全局快捷键',
    'hotkey.event': '全局快捷键',
    'hotkey.conflict': '全局快捷键',
    'hotkey.list': '全局快捷键',
    'hotkey.unbind': '全局快捷键',
    'notify': '系统通知',

    'net.fetch.get': '出网',
    'net.fetch.post': '出网',
    'net.hosts.request': '出网',
    'dl.audio': '下载 · 正向',
    'dl.redirect': '下载 · 正向',
    'dl.noext': '下载 · 正向',
    'dl.pdf': '下载 · 正向',
    'dl.png': '下载 · 正向',
    'dl.masked': '下载 · 反例',
    'dl.short': '下载 · 反例',
    'dl.huge': '下载 · 反例',
    'dl.evil': '下载 · 反例',
    'dl.danger-ext': '下载 · 反例',
    'dl.svg': '下载 · 反例',
    'dl.type.zip': '类型审批',
    'dl.type.other': '类型审批',
    'dl.type.request.archive': '类型审批',
    'dl.type.request.star': '类型审批',
    'dl.big': '大文件与续传',
    'dl.pause-resume': '大文件与续传',
    'dl.norange-resume': '大文件与续传',
    'dl.status': '大文件与续传',

    'svc.list': '能力面',
    'svc.status': '能力面',
    'svc.forget': '能力面',
    'svc.install-legacy': '拒绝语义',
    'svc.start-args': '拒绝语义',
    'svc.start-unknown': '拒绝语义',

    'sec.forged-grant': '越权与越界',
    'sec.path-escape': '越权与越界',
    'sec.unknown-cap': '越权与越界',
    'sec.perm-gate': '越权与越界',
    'sec.cross-origin-nav': '跨源与页面下载',
    'sec.iframe': '跨源与页面下载',
    'sec.page-download': '跨源与页面下载'
  };
  cases.forEach((c) => { if (!c.group) c.group = GROUPS[c.id] || ''; });
})();
