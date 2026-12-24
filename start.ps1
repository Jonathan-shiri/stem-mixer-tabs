$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $Root "scripts\start_daemons.ps1")
Start-Process "http://localhost:5173"
