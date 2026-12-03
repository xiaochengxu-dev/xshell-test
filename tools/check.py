#!/usr/bin/env python3
"""xshell-test 门禁：本地和发布流水线跑同一条命令。

    python tools/check.py

为什么是 Python：mf01 上没有 node（只有 python3），而「本地跑的和流水线跑的是同一条」
是这套仓库的约定。零依赖，不联网。
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"

MAIN_HOST = "xshell-test.xiaochengxu.dev"
EVIL_HOST = "xshell-test-evil.xiaochengxu.dev"

# manifest 里允许声明的权限：只能是 XShell 契约里可申请的能力，别顺手加新名字。
ALLOWED_PERMS = {
    "fs.dir.request",
    "fs.dir.external",
    "win.overlay",
    "hotkey.global",
    "notify",
    "net.fetch",
    "net.download",
    "svc.local",
}

REQUIRED = [
    "index.html",
    "manifest.webmanifest",
    "sw.js",
    "app.js",
    "icon.svg",
    "icon-192.png",
    "icon-256.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "evil.html",
    "frame-probe.html",
    "v02.html",
    "v02-overlay.html",
    "v03.html",
    "v05.html",
    "404.html",
]

problems: list[str] = []
checks = 0


def ok(msg: str) -> None:
    global checks
    checks += 1
    print(f"  PASS  {msg}")


def bad(msg: str) -> None:
    problems.append(msg)
    print(f"  FAIL  {msg}")


def main() -> int:
    if not SITE.is_dir():
        print("  FAIL  site/ 不存在")
        return 1

    # 1. 必需文件
    missing = [f for f in REQUIRED if not (SITE / f).is_file()]
    for f in missing:
        bad(f"site/{f} 缺失")
    if not missing:
        ok(f"必需页面齐全（{len(REQUIRED)} 个）")

    if not (ROOT / "AGENTS.md").is_file():
        bad("AGENTS.md 缺失（每个仓库都要有入口）")
    if not (ROOT / "README.md").is_file():
        bad("README.md 缺失")
    if not (ROOT / "LICENSE").is_file():
        bad("LICENSE 缺失")
    ok("仓库入口文档齐全")

    # 2. manifest：合法 JSON、相对 start_url、权限在允许集内
    mf_path = SITE / "manifest.webmanifest"
    if mf_path.is_file():
        try:
            mf = json.loads(mf_path.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001 - 把解析错误原样报出来
            bad(f"manifest 不是合法 JSON：{e}")
            mf = {}
        if mf:
            if not mf.get("id"):
                bad("manifest 缺 id（app 身份 = hash(origin + id)）")
            start = str(mf.get("start_url", ""))
            if not start or re.match(r"^[a-z]+://", start):
                bad(f"manifest.start_url 必须是相对路径（同源），当前：{start!r}")
            perms = (mf.get("x_shell") or {}).get("permissions") or []
            extra = sorted(set(perms) - ALLOWED_PERMS)
            if extra:
                bad(f"manifest 申请了未知权限：{', '.join(extra)}")
            if not perms:
                bad("manifest 没有声明任何权限（测试台至少要 fs.dir.request / notify）")
            icons = mf.get("icons") or []
            if not icons:
                bad("manifest 没有 icons")
            sizes = {str(i.get("sizes", "")) for i in icons}
            if "192x192" not in sizes or "512x512" not in sizes:
                bad("manifest 缺 192x192 / 512x512 图标（PWA 安装ability）")
            if not any("maskable" in str(i.get("purpose", "")) for i in icons):
                bad("manifest 没有 maskable 图标（Android 圆形遮罩会裁掉内容）")
            if not all("?v=" in str(i.get("src", "")) for i in icons):
                bad("manifest 图标 URL 应带 ?v=（换图标时递增，壳才会当成 manifest 变更）")
            ok("manifest 结构正确（同源 start_url / 权限白名单 / 图标 192+512+maskable / ?v=）")

    # 3. Service Worker 必须留 VERSION 占位，发布流水线才能换缓存名；
    #    并且 build.json 必须绕过缓存，否则「自动换代」永远读不到新版本。
    sw = SITE / "sw.js"
    if sw.is_file():
        text = sw.read_text(encoding="utf-8")
        if not re.search(r'^const VERSION = "[^"]*";$', text, re.M):
            bad('site/sw.js 缺 `const VERSION = "...";`（发布后不会换缓存）')
        if "build.json" not in text:
            bad("site/sw.js 没有对 build.json 例外处理（SW 会把版本探针也缓存住）")
        else:
            ok("sw.js 有 VERSION 占位，且 build.json 绕过缓存")

    # 3b. 所有页面都要加载 app.js（SW 注册 + build-id 自动换代只在一处）
    no_app = [
        f.name
        for f in SITE.glob("*.html")
        if 'src="./app.js"' not in f.read_text(encoding="utf-8")
    ]
    if no_app:
        bad(f"这些页面没引 app.js（不会自动刷新）：{', '.join(no_app)}")
    else:
        ok("全部页面都加载 app.js")

    # 3c. 自动换代的两个前提：页面有 meta build-id，app.js 读 build.json
    app = (SITE / "app.js").read_text(encoding="utf-8")
    if "build.json" not in app or "build-id" not in app:
        bad("app.js 没有同时使用 build-id meta 与 build.json（自动刷新不成立）")
    else:
        ok("app.js 的自动刷新链路完整（meta build-id 与 build.json 都用到）")

    # 4. 零外链：页面只能引用本站相对资源
    ext_re = re.compile(r'(?:src|href)\s*=\s*["\'](https?://[^"\']+)', re.I)
    for f in sorted(SITE.glob("*.html")):
        hits = [u for u in ext_re.findall(f.read_text(encoding="utf-8")) if not u.startswith("http://127.0.0.1")]
        if hits:
            bad(f"{f.name} 引用了外部资源：{', '.join(hits)}（本项目零外链）")
    ok("页面没有外部资源引用")

    # 5. 跨源反例的两个主机名必须写死在页面里（否则测试静默变成同源）
    index = (SITE / "index.html").read_text(encoding="utf-8")
    for host in (MAIN_HOST, EVIL_HOST):
        if host not in index:
            bad(f"index.html 里没有 {host}：跨源反例会退化成同源，等于没测")
    if MAIN_HOST in index and EVIL_HOST in index:
        ok("跨源反例主机名已显式登记")

    # 6. 漂移痕迹：旧的本地夹具路径 / 旧端口不许回来
    for f in sorted(SITE.glob("*")):
        if not f.is_file() or f.suffix not in {".html", ".js", ".webmanifest"}:
            continue
        text = f.read_text(encoding="utf-8")
        for needle in ("test-pwa", "127.0.0.1:8787"):
            if needle in text:
                bad(f"{f.name} 里还有旧夹具痕迹 {needle!r}")

    # 7. 页面必须可被注入 build-id（有 <head>）
    no_head = [f.name for f in SITE.glob("*.html") if "<head" not in f.read_text(encoding="utf-8").lower()]
    if no_head:
        bad(f"这些页面没有 <head>，build-id 注入会失败：{', '.join(no_head)}")
    else:
        ok("全部页面可注入 build-id")

    print()
    if problems:
        print(f"  {checks} pass · {len(problems)} fail")
        return 1
    print(f"  {checks} pass · 0 fail")
    return 0


if __name__ == "__main__":
    sys.exit(main())
