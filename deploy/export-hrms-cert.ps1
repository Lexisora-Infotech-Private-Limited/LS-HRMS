# Run on the HRMS server after the "calls" services are up (see docs/DEPLOYMENT.md "Calls").
# Copies Caddy's root certificate to deploy\certs\hrms-root.crt and trusts it on this PC.
# Share deploy\certs\ (hrms-root.crt + install-hrms-cert.cmd) with every office PC.
#
#   powershell -ExecutionPolicy Bypass -File deploy\export-hrms-cert.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $PSScriptRoot 'certs'
New-Item -ItemType Directory -Force $out | Out-Null

$container = (docker compose -p lexisora-hrms-prod -f (Join-Path $root 'docker-compose.prod.yml') --env-file (Join-Path $root '.env.prod') ps -q caddy)
if (-not $container) { throw 'The caddy container is not running. Set COMPOSE_PROFILES=calls in .env.prod and run docker compose up -d first.' }

docker cp "${container}:/data/caddy/pki/authorities/local/root.crt" (Join-Path $out 'hrms-root.crt') | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'install-hrms-cert.cmd') $out -Force
Write-Host "Saved $out\hrms-root.crt"

# Trust it on this PC too (current user; no admin needed).
certutil -user -addstore -f Root (Join-Path $out 'hrms-root.crt') | Out-Null
Write-Host 'Trusted on this PC. Share the deploy\certs folder with the other office PCs.'
