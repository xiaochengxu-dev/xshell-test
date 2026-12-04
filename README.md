# XShell 测试台

XShell 桌面端的验收夹具：一个装进壳里、逐项运行的 PWA。它只做一件事——把
「桥能力 / 权限门禁 / 反例」变成可观察、可判定的预期，**不是给普通用户用的应用**。

- 线上（注册 origin）：<https://xshell-test.xiaochengxu.dev/>
- 线上（反例 origin）：<https://xshell-test-evil.xiaochengxu.dev/>
- 装法：XShell 面板 → 安装应用 → 填注册 origin → 批准 manifest 声明的权限
- 验收清单：[XShell/docs/verification.md](https://github.com/xiaochengxu-dev/XShell/blob/main/docs/verification.md)

> 它**不在应用中心上架**：`www.xiaochengxu.dev/#apps` 只列面向用户的产品，验收夹具走文档入口
> （原因见 `AGENTS.md` 与私有仓 `ops/decisions/0003-test-bench-not-in-app-catalog.md`）。

## 一页控制台

`site/index.html` 是唯一入口，按能力域分栏（概览 / 文件 / 媒体 / 窗口与事件 / 网络与下载 /
插件 / 安全反例）。每条用例自己声明：调什么、期望什么、缺哪个权限不能跑、是否只在本地可跑、
要不要人工判定。跑完的状态留在本页，顶栏「复制报告」导出 Markdown。

用例清单只有一份：`site/cases.js`。加/改用例、改期望的错误码，都改那里；
运行器（`site/probe.js`）只负责门禁、断言、状态和报告。以前的 `v02/v03/v05.html` 只剩重定向。

## 为什么是独立仓库

以前它是 `XShell` 仓里的 `test-pwa/`，靠 `python -m http.server 8787` 在本机跑。问题有三：
固定端口会和别的仓的开发服务器撞；`http://127.0.0.1:8787` 与真实 app（https + 域名）不同形；
端口进了 app 身份，换端口就要重装。现在它按产品站的方式发布：

- 正式身份是 **https + 一级子域，没有端口**；本地端口只用于「改页面时看一眼」；
- 反例需要第二个 origin，用同仓库的第二个子域，而不是换 host 名硬凑；
- `push main` → webhook 流水线 → 香港静态站，和 `www` / `xshell-web` / `markdown-editor` 同一条链路。

## 本地预览 / 下载探针

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/serve.ps1   # http://127.0.0.1:8789/
python tools/serve-dl.py 8788                                          # /dl/* 反例
```

控制台里标「仅本地」的用例只在 `http://127.0.0.1:8788/` 下可跑（页面与 `/dl/*` 同源）；
线上打开时它们会显示「跳过」并写明原因，不会被当成通过。

## PWA / 静态 / 缓存

- manifest：`id`、`lang`、`scope`、同源相对 `start_url`、192/256/512 PNG + maskable-512 + SVG，
  `display: standalone`；
- `sw.js`：cache-first 预缓存页面与图标，`VERSION` 由流水线注入并参与缓存名；`build.json` 例外，
  永远走网络；
- `app.js`（全站共用）：注册 SW + 轮询 `build.json`，与页面 `meta[name=build-id]` 不一致时
  带 `?v=<build>` 换代（绕开旧 SW 的 cache-first），地址栏随后还原；
- 预压缩：流水线跑 `precompress.py`，同时生成 `.gz` 与 `.br`（mf01 上装了 `brotli` 1.1.0）；
  nginx 的 `gzip_static` / `brotli_static` 直接命中，不再占 CPU 压缩。

预览站点与线上是同一份 `site/`，只是 origin 带端口；**验收请用线上地址**。

## 目录

```
site/     唯一部署目录（页面 / manifest / sw.js / icon）
tools/    门禁 + 本地服务（不部署）
```

## 门禁

```powershell
python tools/check.py
```

发布流水线（`webhook/projects/xshell-test.sh`）跑同一条命令，然后注入 build-id、
预压缩、rsync 到香港、线上自校验两个子域。
