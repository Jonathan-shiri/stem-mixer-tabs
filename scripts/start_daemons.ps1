$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$RunDir = Join-Path $Root ".run"
$LogDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $RunDir | Out-Null
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Test-PortListening($Port) {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    return $null -ne $conn
}

# 1. Start Backend Daemon (FastAPI / Uvicorn on 8765)
$backendPidFile = Join-Path $RunDir "backend.pid"
if (Test-PortListening 8765) {
    Write-Host "Backend daemon already listening on http://127.0.0.1:8765" -ForegroundColor Yellow
} else {
    $pythonExe = Join-Path $Root "backend\.venv\Scripts\python.exe"
    $backendOut = Join-Path $LogDir "backend.out.log"
    $backendErr = Join-Path $LogDir "backend.err.log"
    $backendProc = Start-Process -FilePath $pythonExe `
        -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8765" `
        -WorkingDirectory (Join-Path $Root "backend") `
        -WindowStyle Hidden `
        -RedirectStandardOutput $backendOut `
        -RedirectStandardError $backendErr `
        -PassThru
    Set-Content -Path $backendPidFile -Value $backendProc.Id -Encoding ASCII
    Write-Host "Started MusiMix Backend daemon (PID $($backendProc.Id))" -ForegroundColor Cyan
}

# 2. Start Frontend Daemon (Vite on 5173 via node.exe directly)
$frontendPidFile = Join-Path $RunDir "frontend.pid"
if (Test-PortListening 5173) {
    Write-Host "Frontend daemon already listening on http://localhost:5173" -ForegroundColor Yellow
} else {
    $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
    $viteBin = Join-Path $Root "frontend\node_modules\vite\bin\vite.js"
    $frontendOut = Join-Path $LogDir "frontend.out.log"
    $frontendErr = Join-Path $LogDir "frontend.err.log"
    $frontendProc = Start-Process -FilePath $nodeExe `
        -ArgumentList "`"$viteBin`"", "--port", "5173" `
        -WorkingDirectory (Join-Path $Root "frontend") `
        -WindowStyle Hidden `
        -RedirectStandardOutput $frontendOut `
        -RedirectStandardError $frontendErr `
        -PassThru
    Set-Content -Path $frontendPidFile -Value $frontendProc.Id -Encoding ASCII
    Write-Host "Started MusiMix Frontend daemon (PID $($frontendProc.Id))" -ForegroundColor Green
}

# Wait briefly for both ports to come up
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    if ((Test-PortListening 8765) -and (Test-PortListening 5173)) {
        $ready = $true
        break
    }
    Start-Sleep -Milliseconds 500
}

if ($ready) {
    Write-Host "MusiMix is running in the background at http://localhost:5173" -ForegroundColor Green
    Write-Host "Run .\stop.bat anytime to stop both daemons. Logs: $LogDir" -ForegroundColor DarkGray
} else {
    Write-Host "Warning: One of the daemons took longer to start. Check logs in $LogDir" -ForegroundColor Yellow
}
