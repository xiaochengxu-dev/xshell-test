# AGENTS.md · XShell 测试台（xshell-test）

> 打开本仓先读这一页。**公开仓库**：`git push main` = 发布到 <https://xshell-test.xiaochengxu.dev/>。
> 它是 XShell 的**验收夹具**，不是产品：装进壳里点按钮，验证桥能力、权限门禁和反例。

## 提交前跑什么

```powershell
python tools/check.py     # 本地和流水线跑的是同一条（mf01 上没有 node）
```

它检查：必需页面、manifest 同源 / 权限白名单、SW 的 VERSION 占位、零外链、
跨源反例主机名还在、没有旧夹具（`test-pwa` / `127.0.0.1:8787`）残留。

## 这里有什么

| 路径 | 作用 |
|---|---|
| `site/` | **唯一被部署的目录**；流水线只 rsync 它 |
| `site/index.html` | v0.1 基础探针（sys / fs / 通知 / 反例） |
| `site/v02.html`、`site/v02-overlay.html` | v0.2 探针（外部目录 / 定点读 / 媒体协议 / 浮层 / 快捷键） |
| `site/v03.html` | v0.3 下载探针；`/dl/*` 反例需本地 `tools/serve-dl.py`，线上只能看 |
| `site/v05.html` | v0.5 插件（本机进程）探针（`svc.list` / 声明式 `install`/`start` 的拒绝语义；完整链路在网盘 + verification §16） |
| `site/evil.html`、`site/frame-probe.html` | 反例页：在**另一个 origin** 验证跨源导航与 iframe 隔离 |
| `site/app.js` | SW 注册 + build-id 自动换代（读 `build.json`，不一致就 `?v=<build>` 换代） |
| `site/sw.js` | cache-first；`VERSION` 由流水线注入；`build.json` 永远走网络 |
| `site/icon-*.png`、`icon.svg` | 官方 `>_` 图标（192 / 256 / 512 / maskable-512 / SVG） |
| `tools/serve.ps1` | 本地预览 `http://127.0.0.1:8789/`（只用于改页面时看一眼） |
| `tools/serve-dl.py` | v0.3 下载测试服务，`/dl/*` 造畸形响应；**只在本机跑，不部署** |
| `tools/check.py` | 门禁（见上） |

线上用**两个一级子域**指向同一份产物：

- `xshell-test.xiaochengxu.dev`（注册 origin）
- `xshell-test-evil.xiaochengxu.dev`（反例 origin）

跨源是测试语义的一部分，不是笔误；两个名字写在 `site/index.html` 的 `OTHER_HOSTS` 里。

## 验收怎么跑

1. 本地预览：`powershell -NoProfile -ExecutionPolicy Bypass -File tools/serve.ps1`
2. 真壳验收：XShell 面板 → 安装应用 → `https://xshell-test.xiaochengxu.dev/` →
   批准 manifest 里的权限 → 逐项点按钮。逐条预期见 XShell 仓的
   [`docs/verification.md`](https://github.com/xiaochengxu-dev/XShell/blob/main/docs/verification.md)。
3. v0.3 下载反例：`python tools/serve-dl.py 8788`，从 `http://127.0.0.1:8788/` 安装后再点。

## 坑

- **公开站点，别放任何凭据**；页面只调壳的公开能力，不需要登录。
- **不要让端口进身份**：线上没有端口。本地预览的 8789 只是预览，换端口就是另一个 app
  （`app_id = hash(origin + manifest.id)`），要重新安装、重批权限。
- **改了 `site/` 里的页面就同时改 `sw.js` 的 VERSION**（或靠流水线注入）——SW 是 cache-first，
  不换缓存名时已安装的测试台会一直吃旧页。
- **反例页不是恶意页面**：`evil.html` 只有「用当前 token 调桥、预期 EPERM」这一件事；
  它被公开是为了让跨源测试自洽，别在里面加别的。
- `build-id` 由流水线注入（`build.json` + `meta[name=build-id]` + `sw.js` 的 VERSION），
  本地预览停在 `dev`；页面上的 `site/app.js` 轮询 `build.json`，发现换代就自动刷新
  （`sw.js` 必须让 `build.json` 绕过缓存，否则永远读不到新版本）。
- **换图标靠 manifest 变更触发**：2026-12-03 起壳在 `update_manifest` 里会重新落
  `apps/<app_id>/icon.*`（旧扩展名会删掉），所以换图标**不用卸载重装**——但要同时改
  `icons[].src`（例如把 `?v=1` 递增成 `?v=2`），否则 manifest 没变、壳不会触发更新流程。
- 图标与产品页同源（`xshell-web/assets/xshell-*.png`，`>_` 品牌橙底），源头是 XShell 仓的
  `src/icon.rs`（`cargo run --example gen_icon` 出 ico / PNG / SVG，再拷过来）。**不要手画 `icon.svg`**——
  它就是在这里被手抄出第二份、和壳的图标几何漂移过一次。改图标时 192 / 256 / 512 / maskable-512 / SVG
  五件一起换，manifest 的 `sizes` 与 `purpose` 要对得上，并把图标 URL 的 `?v=` 递增。
- **不上应用中心**：`www` 的 `#apps` 只列面向用户的产品，验收夹具不进 `catalog.json`
  （从目录装一个申请 `fs.dir.external` / `win.overlay` 的测试页会误导用户）。依据与推翻条件见
  私有仓 `ops/decisions/0003-test-bench-not-in-app-catalog.md`；要曝光只加页脚开发者链接。
- **流水线会硬断言**：两个 origin 200、manifest `application/manifest+json`、图标 200 + `image/png`、
  `/` 必须 `Content-Encoding: br`。**mf01 缺 `brotli` 时发布会直接失败**（刻意不静默退回 gzip），
  依赖记录在私有仓 `ops/servers/README.md`。
