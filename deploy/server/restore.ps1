#Requires -RunAsAdministrator
<#
  MBM: restore a database backup (from backup-now.ps1) into an EMPTY database.
  For moving to a new server: after 03 and 04, before 05.

    powershell -ExecutionPolicy Bypass -File C:\MBM\setup\restore.ps1 -Dump C:\MBM\incoming\mbm-OLD-20261123-0400.dump

  - checks the dump's SHA-256 (its .sha256 beside it);
  - REFUSES a database that has any table: it never overwrites data;
  - asks y/n, then restores in one transaction (all or nothing), owned by
    MBM's own database user;
  - shows the counts of a few main tables, to compare with the old server.
  05-install.ps1 then applies only the migrations newer than the backup.

  MBM-384, a server with organizations: backup-now.ps1 also makes
  mbm-<computer>-<date>.system.dump and one .<slug>.dump per other
  organization. Restore the main one as above, then each of those with
  -Database <its database name> (created if missing; same server and login):
    restore.ps1 -Dump ...\mbm-OLD-<date>.system.dump -Database <main name>_system
    restore.ps1 -Dump ...\mbm-OLD-<date>.acme.dump   -Database mbm_org_acme

  MBM-391: restore-set.ps1 restores a whole backup at once, proves every
  table identical first, and keeps the databases it replaces. Prefer it.
#>
param([Parameter(Mandatory = $true)][string]$Dump, [string]$Root = 'C:\MBM', [string]$Database = '', [switch]$Yes)
$ErrorActionPreference = 'Stop'
$App = Join-Path $Root 'app'

function Step($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  OK    $t" -ForegroundColor Green }
function Halt($t) { Write-Host ""; Write-Host "  STOP  $t" -ForegroundColor Red; exit 1 }
# -Yes: answered y (the AI over SSH); the question is still printed
function Ask($q) { if ($Yes) { Write-Host "$q [y/n]: y (-Yes)"; return $true }; (Read-Host "$q [y/n]") -match '^[yY]' }

Step "The backup"
if (-not (Test-Path $Dump)) { Halt "$Dump is missing" }
$sum = [IO.Path]::ChangeExtension($Dump, 'sha256')
if (-not (Test-Path $sum)) { Halt "$sum is missing: copy the backup with its SHA-256" }
$want = ((Get-Content -Raw $sum).Trim() -split '\s+')[0].ToLower()
$got = (Get-FileHash $Dump -Algorithm SHA256).Hash.ToLower()
if ($got -ne $want) { Halt "SHA-256 differs: the copy is damaged. Copy it again." }
Ok ("SHA-256 " + $got.Substring(0, 16) + "..., " + [math]::Round((Get-Item $Dump).Length / 1MB) + " MB")

Step "The database"
$envFile = Join-Path $App '.env.local'
if (-not (Test-Path $envFile)) { Halt "$envFile is missing: run 04-configure.ps1 first" }
$m = Select-String -Path $envFile -Pattern '^\s*DATABASE_URL\s*=\s*(.*)$' | Select-Object -Last 1
$url = ($m.Matches[0].Groups[1].Value.Trim().Trim('"').Trim("'") -split '\?')[0]
$bin = Split-Path (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_restore.exe' | Sort-Object FullName -Descending | Select-Object -First 1).FullName
# MBM-388: an organization's (or the system) dump only goes back into that same
# database: the dump records the database it was made from. The main database
# may be named differently on a new server, so main -> main is allowed.
$target = if ($Database) { $Database } else { ([Uri]$url).AbsolutePath.Trim('/') }
$source = ((& "$bin\pg_restore.exe" -l $Dump | Select-String -Pattern '^;\s+dbname:\s*(\S+)' | Select-Object -First 1).Matches.Groups[1].Value)
if (-not $source) { Halt "can't read which database $(Split-Path $Dump -Leaf) was made from (pg_restore -l)" }
$special = { param($n) $n -match '^mbm_org_' -or $n -match '_system$' }
if ($source -ne $target -and ((& $special $source) -or (& $special $target))) {
  Halt "$(Split-Path $Dump -Leaf) was made from the database $source; it can only be restored into $source, not into $target. Nothing was changed."
}
Ok "made from $source; restoring into $target"
if ($Database) {
  # MBM-384: another database on the same server (the system database, an organization's)
  if ($Database -notmatch '^[a-z0-9_]{1,63}$') { Halt "-Database: lower-case letters, digits and _ only" }
  $b = New-Object UriBuilder ([Uri]$url)
  $b.Path = '/postgres'; $adminUrl = $b.Uri.AbsoluteUri
  $b.Path = '/' + $Database; $url = $b.Uri.AbsoluteUri
  $exists = (& "$bin\psql.exe" -d $adminUrl -tAc "SELECT 1 FROM pg_database WHERE datname = '$Database'")
  if ($LASTEXITCODE -ne 0) { Halt "can't reach the database server named in .env.local" }
  if (-not $exists) {
    & "$bin\psql.exe" -d $adminUrl -c "CREATE DATABASE `"$Database`"" | Out-Null
    if ($LASTEXITCODE -ne 0) { Halt "couldn't create the database $Database (above)" }
    Ok "created the empty database $Database"
  }
}
$tables = (& "$bin\psql.exe" -d $url -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
if ($LASTEXITCODE -ne 0) { Halt "can't reach the database named in .env.local" }
if ([int]$tables -gt 0) { Halt "the database has $tables tables already. Restore only goes into an empty database: nothing was changed." }
$dbUser = (& "$bin\psql.exe" -d $url -tAc "SELECT current_user").Trim()
Ok "empty; MBM's user is $dbUser"

if (-not (Ask "Restore $(Split-Path $Dump -Leaf) into it?")) { Write-Host "Nothing was changed."; exit 0 }

Step "Restore"
& "$bin\pg_restore.exe" -d $url --no-owner --no-privileges --role=$dbUser --single-transaction --exit-on-error $Dump
if ($LASTEXITCODE -ne 0) { Halt "the restore failed (above) and was undone: the database is empty again. Send the lines above to the AI." }
Ok "restored"

Step "Counts (compare with the old server)"
foreach ($t in 'users', 'businesses', 'employees', 'business_orders', 'images', '_prisma_migrations') {
  $n = (& "$bin\psql.exe" -d $url -tAc "SELECT count(*) FROM `"$t`"" 2>$null)
  if ($LASTEXITCODE -eq 0) { Write-Host ("  {0,-20} {1}" -f $t, $n.Trim()) }
}
Write-Host ""
Write-Host "Next: C:\MBM\setup\05-install.ps1" -ForegroundColor Cyan
