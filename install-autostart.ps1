# Register the relay to start automatically at logon, so the tunnel URL is
# always there when the site needs it. Re-run anytime; it replaces the task.
# ASCII only: PowerShell 5 reads BOM-less files as ANSI.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$bat = Join-Path $root "start.bat"
$taskName = "kristiyan-proxy"

if (-not (Test-Path $bat)) {
  Write-Host "start.bat not found next to this script." -ForegroundColor Red
  exit 1
}

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$bat`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
  -Principal $principal -Force | Out-Null

Write-Host "Task '$taskName' registered. It starts at logon and keeps running." -ForegroundColor Green
Write-Host "  start now : Start-ScheduledTask -TaskName $taskName" -ForegroundColor Gray
Write-Host "  stop      : Stop-ScheduledTask  -TaskName $taskName" -ForegroundColor Gray
Write-Host "  remove    : Unregister-ScheduledTask -TaskName $taskName -Confirm:`$false" -ForegroundColor Gray
Write-Host ""
Write-Host "The tunnel URL changes on every start. Read the current one from:" -ForegroundColor Yellow
Write-Host "  $root\tunnel-url.txt" -ForegroundColor Gray
