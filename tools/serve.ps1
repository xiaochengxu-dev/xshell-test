param([int]$Port = 8789)
# 本地预览：http://127.0.0.1:8789/
# 只有「改页面、快速看一眼」用它。验收对象是线上 https://xshell-test.xiaochengxu.dev/
# ——线上没有端口，本地端口不进 app 身份，所以这里挑一个不和别的仓默认端口冲突的值。
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$site = Join-Path (Split-Path -Parent $here) 'site'
Write-Host "Serving $site" -ForegroundColor Cyan
Write-Host "  预览入口: http://127.0.0.1:$Port/" -ForegroundColor Green
Write-Host "  跨源反例: http://localhost:$Port/evil.html" -ForegroundColor Yellow
Write-Host "（Ctrl+C 退出；v0.3 下载探针另跑：python tools/serve-dl.py 8788）"
python -m http.server $Port --bind 127.0.0.1 --directory $site
