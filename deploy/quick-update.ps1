<#
  Quick update: puts code changes into the RUNNING containers without rebuilding the Docker images
  (about 2-3 minutes, web only about 2, instead of a full rebuild). No ports or compose settings change.
    powershell -ExecutionPolicy Bypass -File deploy\quick-update.ps1            # web + API
    powershell -ExecutionPolicy Bypass -File deploy\quick-update.ps1 -Only web  # web only
    powershell -ExecutionPolicy Bypass -File deploy\quick-update.ps1 -Only api  # API only

  Builds on this PC, copies the result into the containers, restarts the API (which also applies new
  migrations). It refuses, and asks for a full Rebuild, when the change needs new images: new / updated
  packages (pnpm-lock.yaml), changed Prisma models (*.prisma) or a changed nginx.conf.
  A later full Rebuild builds from the same code, so nothing done here is lost or left behind.
#>
param([ValidateSet('all', 'web', 'api')][string]$Only = 'all', [switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$rootFwd = $root -replace '\\', '/'
Set-Location $root
$compose = @('compose', '-f', (Join-Path $root 'docker-compose.prod.yml'), '--env-file', (Join-Path $root '.env.prod'))
$doWeb = $Only -ne 'api'
$doApi = $Only -ne 'web'

function Fail([string]$msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }
function Step([string]$msg) { Write-Host ''; Write-Host $msg -ForegroundColor Cyan }
function Run([string]$what, [scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { Fail "$what failed (see the output above). Nothing was changed in the running app." }
}
function EnvValue([string]$name, [string]$default) {
  $line = Get-Content (Join-Path $root '.env.prod') | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
  if ($line) { return ($line -split '=', 2)[1].Trim() } else { return $default }
}

# pnpm: installed globally, else through npx (same version as package.json).
$hasPnpm = [bool](Get-Command pnpm -ErrorAction SilentlyContinue)
# Arguments go in as one array: PowerShell would otherwise mangle "--filter" passed through a function.
function Invoke-Pnpm([string[]]$PnpmArgs) { if ($hasPnpm) { & pnpm @PnpmArgs } else { & npx -y pnpm@10.31.0 @PnpmArgs } }

# ── 1. The stack must be running ─────────────────────────────────────────────
Step '[1/5] Checking the running containers...'
$api = (& docker @compose ps -q api).Trim()
$web = (& docker @compose ps -q web).Trim()
if (-not $api -or -not $web) { Fail 'The app is not running. Start it first (deploy.bat start).' }
Write-Host ' OK'

# ── 2. Refuse when only a full rebuild is right ──────────────────────────────
Step '[2/5] Checking that a quick update is enough...'
$checks = @('pnpm-lock.yaml') + (Get-ChildItem "$root\apps\api\prisma\schema\*.prisma" | ForEach-Object { "apps/api/prisma/schema/$($_.Name)" })
$remote = @{}
(& docker exec $api sh -c "cd /repo && sha256sum $($checks -join ' ') 2>/dev/null") | ForEach-Object {
  $p = $_ -split '\s+', 2
  if ($p.Length -eq 2) { $remote[$p[1].Trim()] = $p[0] }
}
$changed = @()
foreach ($f in $checks) {
  $local = (Get-FileHash -Algorithm SHA256 (Join-Path $root $f)).Hash.ToLower()
  if ($remote[$f] -ne $local) { $changed += $f }
}
if ($doWeb) {
  $ngRemote = ((& docker exec $web sha256sum /etc/nginx/conf.d/default.conf) -split '\s+')[0]
  $ngLocal = (Get-FileHash -Algorithm SHA256 "$root\apps\web\nginx.conf").Hash.ToLower()
  if ($ngRemote -ne $ngLocal) { $changed += 'apps/web/nginx.conf' }
}
if ($changed.Count) {
  Write-Host ''
  Write-Host 'These changed since the images were built, so a quick update is not enough:' -ForegroundColor Yellow
  $changed | ForEach-Object { Write-Host "   $_" -ForegroundColor Yellow }
  Write-Host 'Use Rebuild & Deploy instead (deploy.bat rebuild, menu option 6). Nothing was changed.' -ForegroundColor Yellow
  exit 2
}
Write-Host ' OK - packages, database models and nginx config are unchanged'
if ($CheckOnly) { Write-Host 'Check only: a quick update can be used. Nothing was changed.' -ForegroundColor Green; exit 0 }

# ── 3. Build on this PC ──────────────────────────────────────────────────────
Step '[3/5] Building shared code...'
Run 'Shared build' { Invoke-Pnpm @('--filter', '@lexisora/shared', 'build') }
if ($doWeb) {
  Step '[3/5] Building the web portal...'
  $env:VITE_DEMO_LOGINS = EnvValue 'VITE_DEMO_LOGINS' 'false'
  Run 'Web build' { Invoke-Pnpm @('--filter', '@lexisora/web', 'exec', 'vite', 'build') }
}
if ($doApi) {
  Step '[3/5] Building the API...'
  Run 'API build' { Invoke-Pnpm @('--filter', '@lexisora/api', 'build') }
  if (-not (Test-Path "$root\apps\api\dist\src\main.js")) { Fail 'API build produced no dist\src\main.js. Nothing was changed in the running app.' }
}

# ── 4. Copy into the containers ──────────────────────────────────────────────
Step '[4/5] Updating the running containers...'
if ($doWeb) {
  # nginx serves the new files at once; old hashed files stay, so tabs already open keep working.
  Run 'Copy web files' { docker cp "$rootFwd/apps/web/dist/." "${web}:/usr/share/nginx/html/" }
  Write-Host ' Web portal updated'
}
if ($doApi) {
  # Copy beside the live code first, then swap in one step, so a failed copy leaves the API as it was.
  Run 'Prepare API' { docker exec $api sh -c 'rm -rf /repo/apps/api/dist.new /repo/packages/shared/dist.new' }
  Run 'Copy API code' { docker cp "$rootFwd/apps/api/dist" "${api}:/repo/apps/api/dist.new" }
  Run 'Copy shared code' { docker cp "$rootFwd/packages/shared/dist" "${api}:/repo/packages/shared/dist.new" }
  # New migrations (models are unchanged, checked above) and the start-up bootstrap.
  Run 'Copy migrations' { docker cp "$rootFwd/apps/api/prisma/." "${api}:/repo/apps/api/prisma/" }
  Run 'Swap API code' {
    docker exec $api sh -c 'set -e; cd /repo/apps/api && rm -rf dist.old && mv dist dist.old && mv dist.new dist; cd /repo/packages/shared && rm -rf dist.old && mv dist dist.old && mv dist.new dist'
  }
  Write-Host ' Restarting the API (applies new migrations)...'
  Run 'API restart' { docker restart $api | Out-Null }
}

# ── 5. Wait for the API ──────────────────────────────────────────────────────
Step '[5/5] Checking...'
if ($doApi) {
  $port = EnvValue 'API_PORT' '4000'
  $ok = $false
  for ($i = 0; $i -lt 60 -and -not $ok; $i++) {
    Start-Sleep -Seconds 3
    try { $ok = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://localhost:$port/api/v1/health").StatusCode -eq 200 } catch { $ok = $false }
  }
  if (-not $ok) { Fail "The API did not come back within 3 minutes. See: deploy.bat logs. To undo, run deploy.bat rebuild." }
  Write-Host ' API is up'
}
Write-Host ''
Write-Host 'Quick update done. Refresh the browser (Ctrl+F5) to see the changes.' -ForegroundColor Green
exit 0
