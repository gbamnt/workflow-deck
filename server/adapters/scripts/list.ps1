$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$cfg = $env:WD_ARGS | ConvertFrom-Json

function ConvertTo-IsoString($value) {
  if ($null -eq $value) { return $null }
  try { $d = [datetime]$value } catch { return $null }
  if ($d.Year -lt 2000) { return $null }
  return $d.ToString('o')
}

$tasks = Get-ScheduledTask | Where-Object { $cfg.includeSystem -or $_.TaskPath -notlike '\Microsoft\*' }

$items = foreach ($t in $tasks) {
  $info = $null
  try { $info = Get-ScheduledTaskInfo -TaskName $t.TaskName -TaskPath $t.TaskPath } catch { }

  $index = 0
  $triggers = foreach ($tr in @($t.Triggers)) {
    if ($null -eq $tr) { continue }
    $repeat = $null
    if ($tr.Repetition -and $tr.Repetition.Interval) {
      try { $repeat = [int][System.Xml.XmlConvert]::ToTimeSpan($tr.Repetition.Interval).TotalMinutes } catch { }
    }
    [pscustomobject]@{
      index         = $index
      type          = ($tr.CimClass.CimClassName -replace '^MSFT_Task', '' -replace 'Trigger$', '')
      enabled       = [bool]$tr.Enabled
      start         = [string]$tr.StartBoundary
      repeatMinutes = $repeat
      daysInterval  = $tr.DaysInterval
      daysOfWeek    = $tr.DaysOfWeek
    }
    $index++
  }

  $actions = foreach ($a in @($t.Actions)) {
    if ($null -ne $a) { [pscustomobject]@{ command = [string]$a.Execute; args = [string]$a.Arguments; workdir = [string]$a.WorkingDirectory } }
  }

  [pscustomobject]@{
    name        = $t.TaskName
    path        = $t.TaskPath
    state       = [string]$t.State
    description = [string]$t.Description
    # Windows can report a last run a few seconds ahead of the clock; never show it in the future.
    lastRun     = if ($info) { $now = Get-Date; ConvertTo-IsoString $(if ($info.LastRunTime -gt $now) { $now } else { $info.LastRunTime }) } else { $null }
    nextRun     = if ($info) { ConvertTo-IsoString $info.NextRunTime } else { $null }
    lastResult  = if ($info) { [int64]$info.LastTaskResult } else { $null }
    triggers    = @($triggers)
    actions     = @($actions)
  }
}

[pscustomobject]@{ items = @($items) } | ConvertTo-Json -Depth 6 -Compress
