#Requires -RunAsAdministrator
<#
  MBM-389: NOT NEEDED ANY MORE for the upgrade: the server does this itself at
  its first start after the release (server.ts), and the system administrator
  is created in the app (an admin's dashboard note). Kept for -VerifyOnly and
  as a fallback.

  MBM-384: the ONE-TIME step that makes this server's database the default
  organization (HXI), so more organizations can be registered from /system.
  Run it after a release with organizations is installed (install-release.ps1
  has already created and migrated the system database).

    powershell -ExecutionPolicy Bypass -File C:\MBM\setup\adopt-organizations.ps1 [-Name HXI] [-Slug hxi] [-Yes]
    powershell -ExecutionPolicy Bypass -File C:\MBM\setup\adopt-organizations.ps1 -VerifyOnly

  1. checks the installed release has organizations and the system database exists;
  2. backs up every database first (backup-now.ps1), and stops if that fails;
  3. asks y/n, then creates the organization: no data moves (it points at
     today's database), every module licensed, every user in the sign-in
     directory; refused if any organization exists already;
  4. checks the result and saves the report in C:\MBM\logs\;
  5. restarts the service, so it uses the organization at once.
  Nothing changes for users while HXI is the only organization. Then create
  the system administrator (you type the password):
    cd C:\MBM\app; node scripts\create-system-admin.js
  Undo (before a second organization is registered): restore the backup from
  step 2's system dump, or ask the AI.
#>
param(
  [string]$Name = 'HXI',
  [string]$Slug = 'hxi',
  [string]$Root = 'C:\MBM',
  [string]$Service = 'multibusinesssyncservice.exe',
  [switch]$VerifyOnly,
  [switch]$NoRestart,
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$App = Join-Path $Root 'app'

function Step($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  OK    $t" -ForegroundColor Green }
function Halt($t) { Write-Host ""; Write-Host "  STOP  $t" -ForegroundColor Red; exit 1 }
# -Yes: answered y (the AI over SSH, at your word); the question is still printed
function Ask($q) { if ($Yes) { Write-Host "$q [y/n]: y (-Yes)"; return $true }; (Read-Host "$q [y/n]") -match '^[yY]' }

Step "1. This server"
$script = Join-Path $App 'dist\scripts\adopt-default-organization.js'
$lister = Join-Path $App 'scripts\organizations-db.js'
if (-not (Test-Path $script) -or -not (Test-Path $lister)) { Halt "the installed release has no organizations yet: install one first (install-release.ps1)." }
if ($Slug -notmatch '^[a-z0-9][a-z0-9-]{1,30}$') { Halt "-Slug: lower-case letters, digits and - only (e.g. hxi)" }
Push-Location $App
try { $dbs = & node $lister databases; $listExit = $LASTEXITCODE } finally { Pop-Location }
if ($listExit -ne 0) { Halt "couldn't read the databases (above)." }
if (-not ($dbs | Where-Object { $_ -like "system`t*" })) { Halt "there is no system database: install-release.ps1 creates it (step 6). Install the release again." }
if ($dbs | Where-Object { $_ -like "org`t*" }) { Write-Host "  note: other organizations' databases exist: the step was done already" }
Ok (($dbs | ForEach-Object { ($_ -split "`t")[0..1] -join ' ' }) -join ', ')

$logs = Join-Path $Root 'logs'
$report = Join-Path $logs ("adopt-default-organization-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".txt")
function Run-Adopt([string[]]$extra) {
  Push-Location $App
  $env:TS_NODE_PROJECT = 'tsconfig.server.json'; $env:TS_NODE_BASEURL = './dist'; $env:NODE_ENV = 'production'
  # Out-Host: shown, not returned (a function returns all its output)
  try { & node -r tsconfig-paths/register $script @extra --report $report | Out-Host; return $LASTEXITCODE } finally { Pop-Location }
}

if ($VerifyOnly) {
  Step "Checking only"
  $code = Run-Adopt @('--verify')
  if ($code -ne 0) { Halt "a check failed (above); report: $report" }
  Ok "report: $report"; exit 0
}

Step "2. Backup first"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup-now.ps1') -Root $Root -Quiet
if ($LASTEXITCODE -eq 2) { Halt "the database is empty: nothing to make an organization of." }
elseif ($LASTEXITCODE -ne 0) { Halt "the backup failed: nothing was changed." }

Step "3. The default organization"
if (-not (Ask "Make this server's database the organization '$Name' ($Slug)?")) { Write-Host "Nothing was changed."; exit 0 }
$code = Run-Adopt @('--name', $Name, '--slug', $Slug, '--by', "$env:USERNAME on $env:COMPUTERNAME")

Step "4. Result"
if ($code -ne 0) { Halt "the step was refused or a check failed (above). Report: $report. The service was not restarted; send the lines above to the AI." }
Ok "report: $report"

Step "5. Restart"
if ($NoRestart -or -not (Get-Service $Service -ErrorAction SilentlyContinue)) { Write-Host "  not restarted: the server picks the organization up within a few minutes" }
else { Restart-Service $Service -Force; Ok "service restarted" }

Write-Host ""
Write-Host "Next: the system administrator (you type the password): cd $App; node scripts\create-system-admin.js" -ForegroundColor Cyan
