$ErrorActionPreference = 'Stop'
$a = $env:WD_ARGS | ConvertFrom-Json

$cut = $a.id.LastIndexOf('\')
$path = $a.id.Substring(0, $cut + 1)
$name = $a.id.Substring($cut + 1)

$task = Get-ScheduledTask -TaskName $name -TaskPath $path
$actions = @($task.Actions)
$index = [int]$a.index
if ($index -ge $actions.Count) { throw 'Command index out of range' }
$action = $actions[$index]
if ($action.CimClass.CimClassName -ne 'MSFT_TaskExecAction') { throw 'This task does not run a command' }

$action.Execute = $a.command
$action.Arguments = if ($a.args) { $a.args } else { $null }
$action.WorkingDirectory = if ($a.workdir) { $a.workdir } else { $null }
Set-ScheduledTask -TaskName $name -TaskPath $path -Action $actions | Out-Null
