#Requires -RunAsAdministrator
<#
  MBM: back up the databases now. Asks nothing (install-release.ps1 runs it).

    powershell -ExecutionPolicy Bypass -File C:\MBM\setup\backup-now.ps1 [-App <folder>]

  pg_dump, custom format (every table, images included, and the migration
  history), each read back (pg_restore --list) before it counts as made, with
  its .sha256, in C:\MBM\backups:
    mbm-<computer>-<date>.dump          the main database (HXI's)
    mbm-<computer>-<date>.system.dump   MBM-384: the system database, once it exists
    mbm-<computer>-<date>.<slug>.dump   MBM-384: every other organization's database
  The list comes from the installed release's scripts/organizations-db.js; a
  release from before organizations has none: the main database only.
  -App: the app folder whose .env.local names the database (default C:\MBM\app;
  on the old server, its checkout, e.g. C:\Users\...\multi-business-multi-apps).

  Exit 0 made, 1 failed, 2 the main database is empty (nothing to back up).
#>
param([string]$Root = 'C:\MBM', [string]$App = '', [switch]$Quiet)
$ErrorActionPreference = 'Stop'
if (-not $App) { $App = Join-Path $Root 'app' }

function Ok($t) { Write-Host "  OK    $t" -ForegroundColor Green }
function Fail($t) { Write-Host "  STOP  $t" -ForegroundColor Red; exit 1 }

$envFile = Join-Path $App '.env.local'
if (-not (Test-Path $envFile)) { Fail "$envFile is missing" }
$m = Select-String -Path $envFile -Pattern '^\s*DATABASE_URL\s*=\s*(.*)$' | Select-Object -Last 1
if (-not $m) { Fail "no DATABASE_URL in $envFile" }
# libpq doesn't know Prisma's ?schema=... : drop the query part
$url = ($m.Matches[0].Groups[1].Value.Trim().Trim('"').Trim("'") -split '\?')[0]
# The same server and login, another database
function UrlFor($dbName) { $u = [Uri]$url; $b = New-Object UriBuilder $u; $b.Path = '/' + [Uri]::EscapeDataString($dbName); $b.Uri.AbsoluteUri }

$bin = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $bin) { Fail "pg_dump not found (PostgreSQL's bin folder)" }
$bin = Split-Path $bin.FullName

$tables = (& "$bin\psql.exe" -d $url -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") 2>$null
if ($LASTEXITCODE -ne 0) { Fail "can't reach the database named in $envFile" }
if ([int]$tables -eq 0) { if (-not $Quiet) { Write-Host "  the database is empty: nothing to back up" }; exit 2 }

# MBM-384: the other databases (names only) from the installed release
$extra = @()
$lister = Join-Path $App 'scripts\organizations-db.js'
if (Test-Path $lister) {
  Push-Location $App
  try { $lines = & node $lister databases; $listExit = $LASTEXITCODE } finally { Pop-Location }
  if ($listExit -ne 0) { Fail "couldn't list the organizations' databases (above): nothing was backed up" }
  foreach ($l in $lines) {
    $f = $l -split "`t"
    if ($f[0] -eq 'system') { $extra += @{ tag = 'system'; db = $f[1] } }
    elseif ($f[0] -eq 'org') { $extra += @{ tag = $f[1]; db = $f[2] } }
  }
}

$dir = Join-Path $Root 'backups'
if (-not (Test-Path $dir)) { New-Item -ItemType Directory $dir | Out-Null }
$stamp = "mbm-" + $env:COMPUTERNAME + "-" + (Get-Date -Format 'yyyyMMdd-HHmmss')

function Dump($dbUrl, $file, $what) {
  Write-Host "  backing up $what to $file ..."
  & "$bin\pg_dump.exe" -d $dbUrl -Fc -Z 6 -f $file
  if ($LASTEXITCODE -ne 0) { Remove-Item $file -ErrorAction SilentlyContinue; Fail "pg_dump failed for $what (above)" }
  & "$bin\pg_restore.exe" --list $file | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "the backup of $what can't be read back: $file" }
  $hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
  "$hash  $(Split-Path $file -Leaf)" | Set-Content -Path ([IO.Path]::ChangeExtension($file, 'sha256')) -Encoding ascii
  Ok ("backup " + (Split-Path $file -Leaf) + " (" + [math]::Round((Get-Item $file).Length / 1MB) + " MB, SHA-256 " + $hash.Substring(0, 16) + "...)")
}

foreach ($e in $extra) { Dump (UrlFor $e.db) (Join-Path $dir "$stamp.$($e.tag).dump") "the $($e.tag) database" }
# The main database last, so its line is the last "OK backup" one (deploy.ps1 reports them all)
Dump $url (Join-Path $dir "$stamp.dump") "$tables tables"

# Keep the newest 10 of each database (a backup per install adds up)
Get-ChildItem $dir -Filter 'mbm-*.dump' | Group-Object { if ($_.Name -match '^mbm-.+-\d{8}-\d{6}(\..+)?\.dump$') { $Matches[1] } else { '' } } | ForEach-Object {
  $_.Group | Sort-Object LastWriteTime -Descending | Select-Object -Skip 10 | ForEach-Object {
    Remove-Item $_.FullName, ([IO.Path]::ChangeExtension($_.FullName, 'sha256')) -ErrorAction SilentlyContinue
  }
}
exit 0
