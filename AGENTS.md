# AGENTS.md · XShell 测试台（xshell-test）

> 打开本仓先读这一页。**公开仓库**：`git push main` = 发布到 <https://xshell-test.xiaochengxu.dev/>。
> 它是 XShell 的**验收夹具**，不是产品：装进壳里逐项跑，验证桥能力、权限门禁和反例。

## 提交前跑什么

```powershell
python tools/check.py     # 本地和流水线跑的是同一条（mf01 上没有 node）
```

它检查：必需页面 + 控制台四件套、旧入口只剩重定向、manifest 同源 / 权限白名单、SW 的 VERSION 占位与
预缓存、零外链、跨源反例主机名还在、没有旧夹具（`test-pwa` / `127.0.0.1:8787`）残留。

## 这里有什么

| 路径 | 作用 |
|---|---|
| `site/` | **唯一被部署的目录**；流水线只 rsync 它 |
| `site/index.html` | **唯一入口**：验收控制台（概览 + 6 个能力域 + 逐条状态 + 报告） |
| `site/cases.js` | **用例清单（唯一事实源）**：调什么、期望什么、缺哪个权限、是否仅本地、要不要人工判定 |
| `site/probe.js` | 运行器：环境门禁 / 错误码断言 / 结果持久化 / Markdown 报告 / `#域` 路由 |
| `site/probe.css` | 控制台样式（只此一份；不要再给某个页面带一套 CSS） |
| `site/v02-overlay.html` | 歌词浮层页（仍在使用；由「窗口与事件」域的用例创建） |
| `site/v02.html`、`site/v03.html`、`site/v05.html` | **旧入口，只剩 meta refresh** 到对应域；不要再往里加内容（门禁会抓） |
| `site/evil.html`、`site/frame-probe.html` | 反例页：在**另一个 origin** 验证跨源导航与 iframe 隔离 |
| `site/app.js` | SW 注册 + build-id 自动换代（读 `build.json`，不一致就 `?v=<build>` 换代） |
| `site/sw.js` | cache-first；`VERSION` 由流水线注入；`build.json` 永远走网络 |
| `site/icon-*.png`、`icon.svg` | 官方 `>_` 图标（192 / 256 / 512 / maskable-512 / SVG） |
| `tools/serve.ps1` | 本地预览 `http://127.0.0.1:8789/`（只用于改页面时看一眼） |
| `tools/serve-dl.py` | 下载测试服务，`/dl/*` 造畸形响应；**只在本机跑，不部署** |
| `tools/check.py` | 门禁（见上） |

线上用**两个一级子域**指向同一份产物：

- `xshell-test.xiaochengxu.dev`（注册 origin）
- `xshell-test-evil.xiaochengxu.dev`（反例 origin）

跨源是测试语义的一部分，不是笔误；两个名字写在 `site/cases.js` 的 `otherHost()` 里。

## 验收怎么跑

1. 本地预览：`powershell -NoProfile -ExecutionPolicy Bypass -File tools/serve.ps1`
2. 真壳验收：XShell 面板 → 安装应用 → `https://xshell-test.xiaochengxu.dev/` →
   批准 manifest 里的权限 → 侧栏选能力域 →「跑本域」或逐条跑。标了「人工判定」的用例跑完点
   「通过 / 失败」；「单独跑」的用例（弹系统框 / 80MB / 等按键）不会被整域带走。
   最后点顶栏「复制报告」，贴进 XShell 仓
   [`docs/verification.md`](https://github.com/xiaochengxu-dev/XShell/blob/main/docs/verification.md) 的验收记录。
3. 下载反例：`python tools/serve-dl.py 8788`，从 `http://127.0.0.1:8788/` 安装后再跑「网络与下载」。
   线上没有 `/dl/*`，控制台会把这组用例标成「跳过」并写明原因。

## 坑

- **公开站点，别放任何凭据**；页面只调壳的公开能力，不需要登录。
- **不要让端口进身份**：线上没有端口。本地预览的 8789 只是预览，换端口就是另一个 app
  （`app_id = hash(origin + manifest.id)`），要重新安装、重批权限。
- **用例只在 `cases.js` 里加**：期望失败的错误码写在断言里（`ctx.expectReject`），不要只写在按钮文案；
  需要眼睛看的标 `manual:true`，需要弹系统框 / 大文件 / 等事件的标 `solo:true`。
- **结果只在 sessionStorage**（key 含 build + origin）：页面重新发布后自动清空，刷新不丢。这是有意的，
  别改成跨版本 localStorage——旧结果比没结果更误导。
- **判「跳过」不是通过**：缺 `/dl/*`、缺权限、没连壳都会标成跳过/缺前置并在报告里写明原因；
  不要为了让报告好看把它们算成通过。
- **改 `site/` 里的页面就同时改 `sw.js` 的 VERSION**（或靠流水线注入）——SW 是 cache-first，
  不换缓存名时已安装的测试台会一直吃旧页。控制台新增的 `cases.js` / `probe.js` / `probe.css`
  必须在 `sw.js` 的 `ASSETS` 里（check.py 会抓）。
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
