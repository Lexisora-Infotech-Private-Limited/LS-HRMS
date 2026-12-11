<#
  Builds a desktop tracker installer and publishes it to an HRMS server, so employees can download it
  from the web portal (My profile -> Devices) and installed trackers are offered the update.

    powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1
        build the Windows installer for the live server in apps\tracker\tracker.config.json and upload it
    powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1 -Platform linux
        build the Linux AppImage instead (buildable on Windows/Linux; -Platform mac needs a Mac — electron-builder
        cannot cross-build .dmg installers)
    powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1 -ServerUrl https://hrms.example.com
        build for / upload to another server
    powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1 -Platform linux -InstallerPath <file.AppImage>
        upload an installer built elsewhere (GitHub CI artifact, or a Mac for -Platform mac)
    powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1 -Local
        put it into this PC's Docker stack instead (docker cp, no sign-in needed)

  Uploading needs a Lexisora platform-admin account on that server. The email/password are asked for,
  or taken from LEXISORA_ADMIN_EMAIL / LEXISORA_ADMIN_PASSWORD (and LEXISORA_ADMIN_WORKSPACE).
  The version comes from apps\tracker\package.json (kept at 1.5.7 by decision: don't bump it;
  republishing the same version replaces the installer on the server).
#>
param(
  [ValidateSet('win', 'linux', 'mac')]
  [string]$Platform = 'win',
  [string]$ServerUrl = '',
  [string]$Notes = '',
  [switch]$Mandatory,
  [switch]$SkipBuild,
  [string]$InstallerPath = '',
  [switch]$Local,
  [string]$Workspace = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# 1. Server address (baked into the app and the upload target) ---------------------------------
if (-not $ServerUrl) {
  $cfg = Get-Content (Join-Path $root 'apps\tracker\tracker.config.json') -Raw | ConvertFrom-Json
  $ServerUrl = [string]$cfg.serverUrl
}
if (-not $ServerUrl) { throw 'No server address: set serverUrl in apps\tracker\tracker.config.json or pass -ServerUrl' }
if ($ServerUrl -notmatch '^https?://') { $ServerUrl = "http://$ServerUrl" }
$ServerUrl = $ServerUrl.TrimEnd('/') -replace '/api/v1$', ''
Write-Host "Tracker server: $ServerUrl" -ForegroundColor Cyan
try {
  $h = Invoke-WebRequest -UseBasicParsing "$ServerUrl/api/v1/health" -TimeoutSec 10
  Write-Host "  The server answers (HTTP $($h.StatusCode))."
} catch {
  Write-Host "  WARNING: $ServerUrl/api/v1/health did not answer ($($_.Exception.Message))." -ForegroundColor Yellow
}

# 2. Build -------------------------------------------------------------------------------------
$platformSpec = @{
  win   = @{ pattern = 'Lexisora-Tracker-Setup-{0}-x64.exe'; regex = '^Lexisora-Tracker-Setup-(\d+\.\d+\.\d+)-x64\.exe$'; distScript = 'dist:win' }
  linux = @{ pattern = 'Lexisora-Tracker-{0}-x86_64.AppImage'; regex = '^Lexisora-Tracker-(\d+\.\d+\.\d+)-x86_64\.AppImage$'; distScript = 'dist:linux' }
  mac   = @{ pattern = 'Lexisora-Tracker-{0}-x64.dmg'; regex = '^Lexisora-Tracker-(\d+\.\d+\.\d+)-(?:x64|arm64)\.dmg$'; distScript = 'dist:mac' }
}
$spec = $platformSpec[$Platform]
if ($Platform -eq 'mac' -and -not $IsMacOS -and -not $InstallerPath) {
  throw "Building the macOS .dmg requires running this on a Mac. Build it there (or in GitHub CI) and publish with -Platform mac -InstallerPath <file.dmg>."
}

$version = (Get-Content (Join-Path $root 'apps\tracker\package.json') -Raw | ConvertFrom-Json).version
$fileName = $spec.pattern -f $version
$installer = Join-Path $root "apps\tracker\dist\$fileName"
if ($InstallerPath) {
  $installer = (Resolve-Path $InstallerPath).Path
  if ((Split-Path $installer -Leaf) -notmatch $spec.regex) { throw "Expected a file matching $($spec.regex) for -Platform $Platform, got $installer" }
  $version = $Matches[1]
  $fileName = Split-Path $installer -Leaf
  $SkipBuild = $true
  Write-Host "Publishing an installer built elsewhere: $installer (v$version)."
}
if (-not $SkipBuild) {
  if (-not (Test-Path (Join-Path $root 'node_modules'))) {
    Write-Host 'Installing dependencies (first time only)...'
    & pnpm install
    if ($LASTEXITCODE -ne 0) { throw 'pnpm install failed' }
  }
  & pnpm --filter '@lexisora/shared' build
  if ($LASTEXITCODE -ne 0) { throw 'Building @lexisora/shared failed' }
  $env:LEXISORA_SERVER_URL = $ServerUrl
  try {
    & pnpm --filter '@lexisora/tracker' $spec.distScript
    if ($LASTEXITCODE -ne 0) {
      $sac = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
      if ($Platform -eq 'win' -and $sac -eq 1) {
        Write-Host ''
        Write-Host 'Smart App Control is ON on this PC. It blocks the unsigned uninstaller that the NSIS build has to run' -ForegroundColor Yellow
        Write-Host '("spawn UNKNOWN" above). Turn it off (Windows Security -> App & browser control), build in GitHub CI' -ForegroundColor Yellow
        Write-Host 'and publish with -InstallerPath, or sign the build (CSC_LINK / CSC_KEY_PASSWORD).' -ForegroundColor Yellow
      }
      throw 'Tracker build failed - see the output above'
    }
  } finally {
    Remove-Item Env:LEXISORA_SERVER_URL -ErrorAction SilentlyContinue
  }
}
if (-not (Test-Path $installer)) { throw "Installer not found: $installer" }
$sizeMb = [math]::Round((Get-Item $installer).Length / 1MB)
Write-Host "Installer: $installer ($sizeMb MB)"

# 3a. -Local: into this PC's Docker stack ------------------------------------------------------
if ($Local) {
  $compose = @('compose', '-f', (Join-Path $root 'docker-compose.prod.yml'), '--env-file', (Join-Path $root '.env.prod'))
  $api = (& docker @compose ps -q api 2>$null | Out-String).Trim()
  if (-not $api) { throw "The API container isn't running on this PC (deploy.bat status)." }
  $manifest = [ordered]@{ version = $version; file = $fileName; serverUrl = $ServerUrl; notes = $(if ($Notes) { $Notes } else { $null }); mandatory = [bool]$Mandatory; publishedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) 'lexisora-tracker-latest.json'
  [IO.File]::WriteAllText($tmp, ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  $remoteDir = "/data/storage/tracker-releases/$Platform"
  & docker exec $api sh -c "mkdir -p $remoteDir && find $remoteDir -maxdepth 1 -type f ! -name latest.json -delete"
  & docker cp $installer "${api}:${remoteDir}/$fileName"
  if ($LASTEXITCODE -ne 0) { throw 'Copying the installer into the API container failed' }
  & docker cp $tmp "${api}:${remoteDir}/latest.json"
  Remove-Item $tmp -ErrorAction SilentlyContinue
  Write-Host "Published $Platform v$version to this PC's stack." -ForegroundColor Green
  exit 0
}

# 3b. Upload to the server (platform admin) ----------------------------------------------------
$email = $env:LEXISORA_ADMIN_EMAIL
if (-not $email) { $email = Read-Host "Platform admin email on $ServerUrl" }
if (-not $Workspace) { $Workspace = $env:LEXISORA_ADMIN_WORKSPACE }
if (-not $Workspace) { $Workspace = Read-Host 'Workspace of that account (Enter = lexisora.hrms.app)' }
if (-not $Workspace) { $Workspace = 'lexisora.hrms.app' }
$password = $env:LEXISORA_ADMIN_PASSWORD
if (-not $password) {
  $sec = Read-Host 'Password' -AsSecureString
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
$loginBody = @{ workspace = $Workspace; email = $email; password = $password; client = 'web' } | ConvertTo-Json
try {
  $login = Invoke-RestMethod -Method Post -Uri "$ServerUrl/api/v1/auth/login" -ContentType 'application/json' -Body $loginBody -TimeoutSec 30
} catch {
  $why = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
  throw "Sign-in to $ServerUrl failed: $why"
}
$token = $login.accessToken
if (-not $token) { throw 'Sign-in returned no access token' }

Write-Host "Uploading $Platform v$version to $ServerUrl ($sizeMb MB)..."
$curlArgs = @('-sS', '--fail-with-body', '-X', 'POST', '-H', "Authorization: Bearer $token",
  '-F', "file=@$installer;type=application/octet-stream",
  '--form-string', "serverUrl=$ServerUrl",
  '--form-string', "mandatory=$(if ($Mandatory) { 'true' } else { 'false' })")
if ($Notes) { $curlArgs += @('--form-string', "notes=$Notes") }
$curlArgs += "$ServerUrl/api/v1/tracker/releases/$Platform"
$out = & curl.exe @curlArgs
if ($LASTEXITCODE -ne 0) { throw "Upload failed: $out" }
$r = $out | ConvertFrom-Json

$platformLabel = @{ win = 'Windows'; linux = 'Linux'; mac = 'macOS' }[$Platform]
Write-Host ''
Write-Host "Published Lexisora Tracker ($platformLabel) v$($r.version)" -ForegroundColor Green
Write-Host "  Download page : $ServerUrl  ->  My profile -> Devices -> Download for $platformLabel"
Write-Host "  Direct link   : $($r.downloadUrl)"
Write-Host "  Connects to   : $ServerUrl  (built into the installer)"
Write-Host ''
Write-Host 'The installer is not code-signed yet: each OS warns once on first run (see the portal page for the exact steps).'
if ($Platform -eq 'win') { Write-Host 'Windows PCs with Smart App Control ON block it completely until the app is code-signed.' }
