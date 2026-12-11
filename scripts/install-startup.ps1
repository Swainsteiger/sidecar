# Makes Sidecar start hidden, with admin rights, whenever you sign in to Windows.
# Admin rights let it read game FPS through PresentMon. Apps, folders and games it opens from the
# Car Thing still start as you (through Explorer), not as admin.
#
# Run in PowerShell opened with "Run as administrator":
#   powershell -ExecutionPolicy Bypass -File C:\Code\sidecar\scripts\install-startup.ps1
# To stop it until next sign-in: add -Stop. To remove it again:
#   powershell -ExecutionPolicy Bypass -File C:\Code\sidecar\scripts\install-startup.ps1 -Uninstall

param([switch]$Uninstall, [switch]$Stop)
$ErrorActionPreference = 'Stop'
$TaskName = 'Sidecar'

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Please run this in PowerShell opened with "Run as administrator".' -ForegroundColor Yellow
  exit 1
}

function Stop-Sidecar {
  # Stops the launcher loop first (or it would start Sidecar again), then Sidecar and its helpers.
  $flag = Join-Path $env:USERPROFILE '.sidecar\stop'
  New-Item -ItemType File -Force -Path $flag | Out-Null
  Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" | Where-Object { $_.CommandLine -match 'start-hidden\.vbs' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Get-NetTCPConnection -LocalPort 8891 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"
    if ($p -and $p.CommandLine -match 'companion[\\/]main\.ts') { Stop-Process -Id $p.ProcessId -Force }
  }
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'sidecar.*helper\.ps1' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Get-CimInstance Win32_Process -Filter "Name='PresentMon-2.6.1-x64.exe' OR Name LIKE 'PresentMon%'" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Stop) {
  Stop-Sidecar
  Write-Host 'Sidecar stopped. It starts again at your next sign-in (or run this script without -Stop).' -ForegroundColor Green
  exit 0
}

if ($Uninstall) {
  Stop-Sidecar
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Sidecar no longer starts with Windows.' -ForegroundColor Green
  exit 0
}

$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $PSScriptRoot 'start-hidden.vbs'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host 'Node.js was not found on PATH.' -ForegroundColor Red; exit 1 }

$user = $id.Name
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$node`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Sidecar: PC companion for the Car Thing desk display (C:\Code\sidecar).' -Force | Out-Null

Stop-Sidecar
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 4
$ok = $false
try { $ok = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 http://127.0.0.1:8891/ping).Content -eq 'sidecar' } catch { }
if ($ok) {
  Write-Host "Sidecar is running as admin and will start whenever $user signs in." -ForegroundColor Green
  Write-Host "Settings: http://127.0.0.1:8891/settings   Log: $env:USERPROFILE\.sidecar\sidecar.log"
} else {
  Write-Host "The task is set up but Sidecar did not answer yet. Check $env:USERPROFILE\.sidecar\sidecar.log" -ForegroundColor Yellow
}
