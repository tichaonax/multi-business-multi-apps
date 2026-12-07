<#
  MBM-394: copy an organization's backup key from a server onto THIS
  workstation, so that organization's backups from the server restore here
  sealed (no "restore unsealed backup" confirmation).

    powershell -NoProfile -ExecutionPolicy Bypass -File deploy\workstation\copy-seal-key.ps1 -From prod -Organization hxi

  -From is a server in %USERPROFILE%\.mbm\deploy-targets.json (as deploy.ps1).
  The server needs a release with scripts\organization-seal-key.js (MBM-394).
  The key goes from the server's output straight into the import here: it is
  never shown or written to a file. Only fingerprints are shown.

  Afterwards, backups made earlier on THIS workstation (sealed with its old
  key) count as unsealed here: they still restore after typing the
  confirmation (default organization).
#>
param(
  [Parameter(Mandatory = $true)][string]$From,
  [Parameter(Mandatory = $true)][string]$Organization
)
$ErrorActionPreference = 'Continue'   # native errors are checked by exit code (5.1 turns stderr into exceptions)
$Repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location $Repo

if ($Organization -cnotmatch '^[a-z0-9][a-z0-9-]*$') { Write-Host "Organization must be its short code, lower case (for example hxi)." -ForegroundColor Red; exit 1 }

$TargetsFile = Join-Path $env:USERPROFILE '.mbm\deploy-targets.json'
$KnownHosts = Join-Path $env:USERPROFILE '.ssh\known_hosts_mbm'
$t = $null
if (Test-Path $TargetsFile) { $t = @((Get-Content -Raw $TargetsFile | ConvertFrom-Json).targets) | Where-Object { $_.name -eq $From } | Select-Object -First 1 }
if (-not $t) { Write-Host "No server '$From' in $TargetsFile (deploy.ps1 remembers servers there)." -ForegroundColor Red; exit 1 }

$ssh = @('-i', $t.key, '-o', 'IdentitiesOnly=yes', '-o', "UserKnownHostsFile=$KnownHosts", '-o', 'StrictHostKeyChecking=yes',
  '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'LogLevel=ERROR')
$remote = "cd /d C:\MBM\app && node scripts\organization-seal-key.js"

"== $From ($($t.host)): $Organization's key"
$theirs = & ssh.exe @ssh "$($t.user)@$($t.host)" "$remote fingerprint $Organization" 2>$null
$theirs
if ($LASTEXITCODE -ne 0) { Write-Host "Couldn't read it on $From (does its release have scripts\organization-seal-key.js? MBM-394)." -ForegroundColor Red; exit 1 }

"== this workstation, before"
node scripts\organization-seal-key.js fingerprint $Organization
if ($LASTEXITCODE -ne 0) { exit 1 }

"== copying"
$key = & ssh.exe @ssh "$($t.user)@$($t.host)" "$remote export $Organization"
$code = $LASTEXITCODE
if ($code -ne 0 -or -not $key) { $key = $null; Write-Host "The export on $From failed. Nothing changed." -ForegroundColor Red; exit 1 }
($key | Out-String).Trim() | node scripts\organization-seal-key.js import $Organization
$code = $LASTEXITCODE
$key = $null
if ($code -ne 0) { exit 1 }

"== this workstation, after"
$mine = node scripts\organization-seal-key.js fingerprint $Organization
$mine
if (($mine -split '\s+')[-1] -eq (($theirs | Select-Object -Last 1) -split '\s+')[-1]) {
  Write-Host "OK  $Organization's backups from $From now restore here sealed." -ForegroundColor Green
} else {
  Write-Host "The fingerprints differ: the key was not copied." -ForegroundColor Red; exit 1
}
