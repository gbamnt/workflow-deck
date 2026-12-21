$ErrorActionPreference = 'Stop'
$a = $env:WD_ARGS | ConvertFrom-Json

$cut = $a.id.LastIndexOf('\')
$path = $a.id.Substring(0, $cut + 1)
$name = $a.id.Substring($cut + 1)

switch ($a.action) {
  'run'     { Start-ScheduledTask   -TaskName $name -TaskPath $path }
  'stop'    { Stop-ScheduledTask    -TaskName $name -TaskPath $path }
  'enable'  { Enable-ScheduledTask  -TaskName $name -TaskPath $path | Out-Null }
  'disable' { Disable-ScheduledTask -TaskName $name -TaskPath $path | Out-Null }
  default   { throw "Unknown action: $($a.action)" }
}
