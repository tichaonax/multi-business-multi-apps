<#
  MBM-379: rebuild and restart MBM on this workstation (stop -> migrations ->
  build -> start), with the "MBM is being updated" page (deploy/server/
  maintenance-page.js) answering on MBM's address while it is down. The new
  build takes the port back from it as it starts. Step times are kept in
  %LOCALAPPDATA%\MBM\rebuild-timings.json for the "back in about N min" estimate.

    powershell -NoProfile -ExecutionPolicy Bypass -File deploy\workstation\rebuild-app.ps1
#>
param(
  [string]$Service = 'multibusinesssyncservice.exe'
)
$ErrorActionPreference = 'Continue'
$Repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location $Repo
$t0 = Get-Date

$State = Join-Path $env:LOCALAPPDATA 'MBM'
if (-not (Test-Path $State)) { New-Item -ItemType Directory $State -Force | Out-Null }
$StatusFile = Join-Path $State 'rebuild-status.json'
$TimingsFile = Join-Path $State 'rebuild-timings.json'
$Steps = @(
  @{ key = 'migrate'; label = 'Updating the database'; default = 20 },
  @{ key = 'build'; label = 'Building the new version'; default = 540 },
  @{ key = 'start'; label = 'Starting MBM'; default = 300 }   # the service migrates, seeds and checks the build first (~5 min)
)
$stepAt = @{}
$maint = $null

function Expected-Sec($key, $default) {
  if (-not (Test-Path $TimingsFile)) { return $default }   # first run: no times yet
  try {
    $t = Get-Content -Raw $TimingsFile | ConvertFrom-Json
    $runs = @($t.$key) | Where-Object { $_ -gt 0 }
    if ($runs.Count) { return [int](($runs | Measure-Object -Average).Average) }
  } catch {}
  return $default
}
function Set-Status($key) {
  $now = (Get-Date).ToUniversalTime().ToString('o')
  $script:stepAt[$key] = Get-Date
  $s = @{
    title = 'MBM is being updated'; startedAt = $t0.ToUniversalTime().ToString('o'); current = $key; currentStartedAt = $now
    steps = @($Steps | ForEach-Object { @{ key = $_.key; label = $_.label; expectedSec = (Expected-Sec $_.key $_.default) } })
  }
  [IO.File]::WriteAllText($StatusFile, ($s | ConvertTo-Json -Depth 4 -Compress))
}
function Stop-Maintenance {
  if ($script:maint -and -not $script:maint.HasExited) { try { Stop-Process -Id $script:maint.Id -Force -ErrorAction Stop } catch {} }
  Remove-Item $StatusFile -Force -ErrorAction SilentlyContinue
}
function Health {
  $j = (& curl.exe -sk --max-time 3 https://127.0.0.1:8080/api/health) 2>$null
  if (-not $j) { $j = (& curl.exe -sk --max-time 3 http://127.0.0.1:8080/api/health) 2>$null }
  return $j
}

"== stop"
Set-Status 'migrate'
Stop-Service -Name $Service -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 60; $i++) { if ((Get-Service $Service).Status -eq 'Stopped') { break }; Start-Sleep 2 }
(Get-Service $Service).Status
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'multi-business-multi-apps' -and $_.CommandLine -match 'server.js' } | ForEach-Object { "killing $($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 1

# the "being updated" page on MBM's address while it is down
$js = Join-Path $Repo 'deploy\server\maintenance-page.js'
$maint = Start-Process node -ArgumentList @("`"$js`"", '--app', "`"$Repo`"", '--status', "`"$StatusFile`"", '--log', "`"$State\maintenance-page.log`"") -WorkingDirectory $State -WindowStyle Hidden -PassThru
for ($i = 0; $i -lt 10; $i++) { Start-Sleep 1; if ((Health) -match '"maintenance"\s*:\s*true') { "the 'being updated' page answers"; break } }

"== migrate"
Get-Content .env.local | ForEach-Object { if ($_ -match '^\s*DATABASE_URL\s*=\s*"?([^"]*)"?\s*$') { $env:DATABASE_URL = $Matches[1] } }
# MBM-393: the system database and every organization's database too (as install-release.ps1)
if (-not $env:DATABASE_URL) { "DATABASE_URL not found in .env.local" }
elseif (Test-Path 'scripts\organizations-db.js') { node scripts\organizations-db.js migrate 2>&1 | Select-Object -Last 12; "migrate exit $LASTEXITCODE" }
else { npx prisma migrate deploy 2>&1 | Select-Object -Last 8; "migrate exit $LASTEXITCODE" }

"== build"
Set-Status 'build'
npm run build 2>&1 | Select-Object -Last 15
"build exit $LASTEXITCODE"

"== start"
Set-Status 'start'
Start-Service $Service
(Get-Service $Service).Status
# the new build takes the port from the page as it starts; wait for MBM itself
$deadline = (Get-Date).AddMinutes(10)
do { Start-Sleep 5; $h = Health } while (-not ($h -match '"status"\s*:\s*"healthy"') -and (Get-Date) -lt $deadline)
if ($h -match '"status"\s*:\s*"healthy"') {
  "MBM answers"
  # keep the step times for the next estimate
  try {
    $t = @{}
    if (Test-Path $TimingsFile) { $o = Get-Content -Raw $TimingsFile | ConvertFrom-Json; foreach ($p in $o.PSObject.Properties) { $t[$p.Name] = @($p.Value) } }
    $keys = @($Steps | ForEach-Object { $_.key })
    for ($i = 0; $i -lt $keys.Count; $i++) {
      $k = $keys[$i]; if (-not $stepAt[$k]) { continue }
      $end = if ($i + 1 -lt $keys.Count) { $stepAt[$keys[$i + 1]] } else { Get-Date }
      $t[$k] = @(@($t[$k]) + [int]($end - $stepAt[$k]).TotalSeconds | Where-Object { $_ -ne $null } | Select-Object -Last 5)
    }
    [IO.File]::WriteAllText($TimingsFile, ($t | ConvertTo-Json -Compress))
  } catch {}
} else { "MBM didn't answer within 10 minutes: see the service logs" }
Stop-Maintenance
"downtime: $([int]((Get-Date)-$t0).TotalMinutes)m"
