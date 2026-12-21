$ErrorActionPreference = 'Stop'
$a = $env:WD_ARGS | ConvertFrom-Json

$cut = $a.id.LastIndexOf('\')
$path = $a.id.Substring(0, $cut + 1)
$name = $a.id.Substring($cut + 1)

$task = Get-ScheduledTask -TaskName $name -TaskPath $path
$triggers = New-Object System.Collections.ArrayList
foreach ($existing in @($task.Triggers)) {
  if ($null -ne $existing) { [void]$triggers.Add($existing) }
}

$index = [int]$a.index

if ($null -eq $a.spec) {
  if ($index -ge $triggers.Count) { throw 'Trigger index out of range' }
  $triggers.RemoveAt($index)
} else {
  $s = $a.spec
  $at = [datetime]::ParseExact("$($s.date) $($s.time)", 'yyyy-MM-dd HH:mm', [System.Globalization.CultureInfo]::InvariantCulture)
  switch ($s.kind) {
    'daily'    { $new = New-ScheduledTaskTrigger -Daily -At $at -DaysInterval ([int]$s.daysInterval) }
    'weekly'   { $new = New-ScheduledTaskTrigger -Weekly -At $at -DaysOfWeek @($s.daysOfWeek) }
    'once'     { $new = New-ScheduledTaskTrigger -Once -At $at }
    'interval' {
      $new = New-ScheduledTaskTrigger -Once -At $at `
        -RepetitionInterval (New-TimeSpan -Minutes ([int]$s.everyMinutes)) `
        -RepetitionDuration (New-TimeSpan -Days 3650)
    }
    default    { throw "Unknown schedule kind: $($s.kind)" }
  }
  # Changing the time or days must not silently drop the other options of a daily or weekly trigger.
  if ($index -lt $triggers.Count -and $s.kind -in 'daily', 'weekly') {
    $old = $triggers[$index]
    if ($old.CimClass.CimClassName -in 'MSFT_TaskDailyTrigger', 'MSFT_TaskWeeklyTrigger') {
      foreach ($property in 'Repetition', 'EndBoundary', 'ExecutionTimeLimit', 'RandomDelay', 'Enabled') {
        $new.$property = $old.$property
      }
    }
  }
  if ($index -lt $triggers.Count) { $triggers[$index] = $new }
  elseif ($index -eq $triggers.Count) { [void]$triggers.Add($new) }
  else { throw 'Trigger index out of range' }
}

if ($triggers.Count -gt 0) {
  Set-ScheduledTask -TaskName $name -TaskPath $path -Trigger @($triggers) | Out-Null
} else {
  $task.Triggers = [Microsoft.Management.Infrastructure.CimInstance[]]@()
  Set-ScheduledTask -InputObject $task | Out-Null
}
