# Run the relay on this PC and expose it with a Cloudflare quick tunnel.
# Usage: double-click start.bat, or right-click -> Run with PowerShell.
# ASCII only on purpose: PowerShell 5 reads BOM-less files as ANSI, and UTF-8
# punctuation turns into smart quotes that break the parser.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = Join-Path $root "tools\node\node.exe"
$cf = Join-Path $root "tools\cloudflared.exe"
$log = Join-Path $root "tools"
$port = 8080

if (-not (Test-Path $node)) {
  Write-Host "Missing tools\node\node.exe - re-download the portable Node build." -ForegroundColor Red
  exit 1
}
if (-not (Test-Path $cf)) {
  Write-Host "Missing tools\cloudflared.exe." -ForegroundColor Red
  exit 1
}
if (-not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "Installing dependencies..." -ForegroundColor Cyan
  Push-Location $root
  & (Join-Path $root "tools\node\npm.cmd") install --omit=dev
  Pop-Location
}

Write-Host "Starting relay on port $port..." -ForegroundColor Cyan
$server = Start-Process -FilePath $node -ArgumentList "index.js" -WorkingDirectory $root -PassThru `
  -RedirectStandardOutput "$log\server.out.log" -RedirectStandardError "$log\server.err.log" -WindowStyle Hidden

$healthy = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $h = Invoke-WebRequest "http://localhost:$port/health" -UseBasicParsing -TimeoutSec 2
    if ($h.StatusCode -eq 200) { $healthy = $true; break }
  } catch { }
}
if (-not $healthy) {
  Write-Host "Server did not answer /health. Log:" -ForegroundColor Red
  Get-Content "$log\server.err.log" -ErrorAction SilentlyContinue
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  exit 1
}
Write-Host "  /health ok" -ForegroundColor Green

Write-Host "Opening tunnel..." -ForegroundColor Cyan
$tunnel = Start-Process -FilePath $cf `
  -ArgumentList "tunnel","--url","http://localhost:$port","--no-autoupdate" `
  -PassThru -RedirectStandardOutput "$log\tunnel.out.log" -RedirectStandardError "$log\tunnel.err.log" -WindowStyle Hidden

$url = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  $text = ""
  foreach ($f in @("$log\tunnel.err.log", "$log\tunnel.out.log")) {
    if (Test-Path $f) { $text += (Get-Content $f -Raw -ErrorAction SilentlyContinue) }
  }
  $m = [regex]::Match($text, "https://[a-z0-9-]+\.trycloudflare\.com")
  if ($m.Success) { $url = $m.Value; break }
}
if (-not $url) {
  Write-Host "Tunnel did not report a URL. See tools\tunnel.err.log" -ForegroundColor Red
  Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  exit 1
}

$url | Set-Content "$root\tunnel-url.txt" -NoNewline
$url | clip.exe
Write-Host ""
Write-Host "  PROXY URL: $url" -ForegroundColor Green
Write-Host "  copied to clipboard, saved in tunnel-url.txt" -ForegroundColor DarkGray
Write-Host ""
Write-Host "  Site -> header Proxy (Alt+P) -> Serveur proxy distant -> paste -> Enregistrer"
Write-Host "  Keep this window open. Ctrl+C or closing it stops both processes." -ForegroundColor Yellow
Write-Host ""

try {
  while (-not $server.HasExited -and -not $tunnel.HasExited) { Start-Sleep -Seconds 2 }
} finally {
  Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  Write-Host "Stopped." -ForegroundColor DarkGray
}
