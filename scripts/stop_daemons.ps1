$ErrorActionPreference = "SilentlyContinue"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$RunDir = Join-Path $Root ".run"

function Stop-Daemon($Name, $PidFile, $Port) {
    $stopped = $false
    if (Test-Path $PidFile) {
        $pidVal = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
        if ($pidVal -match '^\d+$') {
            $proc = Get-Process -Id ([int]$pidVal) -ErrorAction SilentlyContinue
            if ($proc) {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                Write-Host "Stopped $Name daemon (PID $($proc.Id))" -ForegroundColor Cyan
                $stopped = $true
            }
        }
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }

    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        if ($c.OwningProcess -gt 0) {
            Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
            Write-Host "Stopped $Name listener on port $Port (PID $($c.OwningProcess))" -ForegroundColor Cyan
            $stopped = $true
        }
    }

    if (-not $stopped) {
        Write-Host "$Name daemon was not running." -ForegroundColor DarkGray
    }
}

Stop-Daemon "MusiMix Backend" (Join-Path $RunDir "backend.pid") 8765
Stop-Daemon "MusiMix Frontend" (Join-Path $RunDir "frontend.pid") 5173
