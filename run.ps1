# Start Pianalytics on Windows (PowerShell). Same as run.sh.
#   .\run.ps1          start on http://127.0.0.1:8000
#   .\run.ps1 -Demo    first import the generated 5-minute test piece with two simulated takes
param([switch]$Demo)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) {
    Write-Host 'Creating .venv (first run)...'
    if (Get-Command uv -ErrorAction SilentlyContinue) {
        uv venv --python 3.11 .venv
        uv pip install --python $py -e './server[midi]'
        if ($LASTEXITCODE -ne 0) { uv pip install --python $py -e ./server }
    } else {
        py -3.11 -m venv .venv
        & $py -m pip install -q -e './server[midi]'
        if ($LASTEXITCODE -ne 0) { Write-Host 'python-rtmidi failed to install; continuing without USB MIDI'; & $py -m pip install -q -e ./server }
    }
}
if ($Demo) { & $py server\scripts\make_demo.py }
if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location web
    if (-not (Test-Path node_modules)) { npm ci --no-fund --no-audit }
    npm run --silent build
    $ok = $LASTEXITCODE -eq 0
    Pop-Location
    if (-not $ok) { throw 'web build failed' }
} elseif (-not (Test-Path web\dist\index.html)) { throw 'Node.js (npm) is needed to build the web UI: https://nodejs.org' }
$hostName = if ($env:PIANALYTICS_HOST) { $env:PIANALYTICS_HOST } else { '127.0.0.1' }
$port = if ($env:PIANALYTICS_PORT) { $env:PIANALYTICS_PORT } else { '8000' }
Write-Host "Pianalytics: open http://${hostName}:${port}  (Ctrl+C to stop)"
Set-Location server
& $py -m uvicorn --factory pianalytics.server:create_app --host $hostName --port $port --log-level warning
