#Requires -RunAsAdministrator
<#
  MBM-391: restore a whole backup (every database of one backup-now.ps1 run)
  onto this server, prove it is identical, and only then put it in place.
  For moving to a new server (prod -> SRV1) and for rehearsals.

    restore-set.ps1 -Backup C:\MBM\incoming\mbm-OLD-20261206-220000.dump -VerifyOnly
    restore-set.ps1 -Backup C:\MBM\incoming\mbm-OLD-20261206-220000.dump
    restore-set.ps1 -PutBack 20261206231500

  -Backup: the main dump; the set is every <same name>.<tag>.dump beside it,
  each with its .sha256 and .manifest.json (backup-now.ps1 of this version).

  1. checks every file (SHA-256) and that the set is complete;
  2. checks the names: the main dump must go into the database this server's
     .env.local names (the system database keeps each organization's database
     name, so the names must not change);
  3. restores each into a NEW database <name>__restoring (one transaction each);
  4. verifies each against its manifest: every table (rows and content) and
     sequence. Any difference: the new databases are dropped and this
     server's databases were never touched.
  -VerifyOnly stops here (and drops them): proves the backup restores exactly.
  5. stops the service, renames this server's databases to
     <name>__before_<time> (kept: the way back), renames the restored ones into
     place. A backup from before organizations (no system dump): this server's
     system database is put aside too, so the next start makes the restored
     database the organization HXI with its own users (MBM-389).
  6. migrates (organizations-db.js migrate), starts the service, compares the
     app's files with the backup's, and reports.
  -CheckFiles: only compares the app's files (uploads, exports, data) with
     the backup's server's, e.g. after copying them.
  -PutBack <time>: undoes step 5 (the restored databases are kept as
     <name>__replaced_<now>).
  -NoService: don't stop or start the service (tests).
#>
param(
  [string]$Backup = '', [switch]$VerifyOnly, [switch]$CheckFiles, [string]$PutBack = '',
  [string]$Root = 'C:\MBM', [string]$App = '', [string]$Service = 'multibusinesssyncservice.exe', [switch]$NoService, [switch]$Yes
)
$ErrorActionPreference = 'Stop'
if (-not $App) { $App = Join-Path $Root 'app' }

function Step($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  OK    $t" -ForegroundColor Green }
function Warn($t) { Write-Host "  WARN  $t" -ForegroundColor Yellow }
function Halt($t) { Write-Host ""; Write-Host "  STOP  $t" -ForegroundColor Red; exit 1 }
function Ask($q) { if ($Yes) { Write-Host "$q [y/n]: y (-Yes)"; return $true }; (Read-Host "$q [y/n]") -match '^[yY]' }

. (Join-Path $PSScriptRoot 'db-fingerprint.ps1')

# ---------------------------------------------------------------- this server
$envFile = Join-Path $App '.env.local'
if (-not (Test-Path $envFile)) { Halt "$envFile is missing: run 04-configure.ps1 first" }
function EnvValue($key) {
  $m = Select-String -Path $envFile -Pattern "^\s*$key\s*=\s*(.*)$" | Select-Object -Last 1
  if ($m) { ($m.Matches[0].Groups[1].Value.Trim().Trim('"').Trim("'") -split '\?')[0] } else { $null }
}
$url = EnvValue 'DATABASE_URL'
if (-not $url) { Halt "no DATABASE_URL in $envFile" }
$mainName = ([Uri]$url).AbsolutePath.Trim('/')
$sysUrl = EnvValue 'SYSTEM_DATABASE_URL'
$sysName = if ($sysUrl) { ([Uri]$sysUrl).AbsolutePath.Trim('/') } else { $mainName + '_system' }
$bin = Split-Path (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_restore.exe' | Sort-Object FullName -Descending | Select-Object -First 1).FullName
function UrlFor($db) { $b = New-Object UriBuilder ([Uri]$url); $b.Path = '/' + $db; $b.Uri.AbsoluteUri }
$adminUrl = UrlFor 'postgres'
# Through a file: Windows PowerShell 5.1 drops the double quotes of an argument
function Sql($q, $db = 'postgres') { Invoke-FpSql $bin (UrlFor $db) ("SET client_min_messages = warning;`n" + $q) }
function Exists($db) { [bool](Sql "SELECT 1 FROM pg_database WHERE datname = '$db'") }
function Ident($db) { '"' + $db.Replace('"', '""') + '"' }
function Rename($from, $to) {
  Sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$from' AND pid <> pg_backend_pid()" | Out-Null
  Sql "ALTER DATABASE $(Ident $from) RENAME TO $(Ident $to)" | Out-Null
}
function DropDb($db) { Sql "DROP DATABASE IF EXISTS $(Ident $db) WITH (FORCE)" | Out-Null }

function Stop-Mbm {
  if ($NoService) { return }
  $s = Get-Service $Service -ErrorAction SilentlyContinue
  if (-not $s) { Warn "no service $Service here"; return }
  if ($s.Status -ne 'Stopped') { Stop-Service $Service -Force; $s.WaitForStatus('Stopped', [TimeSpan]::FromMinutes(3)); Ok "service stopped" }
}
function Start-Mbm {
  if ($NoService) { Write-Host "  (no service started: -NoService)"; return }
  if (Get-Service $Service -ErrorAction SilentlyContinue) { Start-Service $Service; Ok "service starting (the first start after a backup from before organizations sets up HXI: a minute or two)" }
}

# ---------------------------------------------------------------- -PutBack
if ($PutBack) {
  $recFile = Join-Path $Root "backups\restore-$PutBack.json"
  if (-not (Test-Path $recFile)) { Halt "$recFile is missing: no restore with that time on this server" }
  $rec = Get-Content $recFile -Raw | ConvertFrom-Json
  Step "Put back the databases from before the restore of $($rec.backup)"
  foreach ($a in $rec.movedAside) { if (-not (Exists $a.keptAs)) { Halt "$($a.keptAs) is missing: can't put back. Nothing was changed." } }
  $now = Get-Date -Format 'yyyyMMddHHmmss'
  Write-Host "  in place now, kept as <name>__replaced_${now}: $(@($rec.inPlace) -join ', ')"
  Write-Host "  put back: $(@($rec.movedAside | ForEach-Object { $_.database }) -join ', ')"
  if (-not (Ask "Put them back?")) { Write-Host "Nothing was changed."; exit 0 }
  Stop-Mbm
  foreach ($n in $rec.inPlace) { if (Exists $n) { Rename $n "${n}__replaced_$now"; Ok "$n -> ${n}__replaced_$now" } }
  foreach ($a in $rec.movedAside) { Rename $a.keptAs $a.database; Ok "$($a.keptAs) -> $($a.database)" }
  Start-Mbm
  Write-Host ""; Write-Host "The databases from before the restore are back. The restored ones: <name>__replaced_$now (drop them when sure)." -ForegroundColor Cyan
  exit 0
}

# ---------------------------------------------------------------- 1. the set
Step "1. The backup set"
if (-not $Backup -or -not (Test-Path $Backup)) { Halt "-Backup <main .dump> is missing" }
$dir = Split-Path (Resolve-Path $Backup).Path
$stamp = [IO.Path]::GetFileNameWithoutExtension($Backup)
$mainManifestFile = Join-Path $dir "$stamp.manifest.json"
if (-not (Test-Path $mainManifestFile)) { Halt "$stamp.manifest.json is missing. Make the backup with backup-now.ps1 of this version (MBM-391): it writes the fingerprint restore-set checks against." }
$mainManifest = Get-Content $mainManifestFile -Raw | ConvertFrom-Json
if (-not $mainManifest.set) { Halt "$stamp.manifest.json doesn't list the set: it isn't a main database's manifest" }
$parts = @()
foreach ($s in $mainManifest.set) {
  $f = Join-Path $dir $s.dump
  foreach ($need in @($f, [IO.Path]::ChangeExtension($f, 'sha256'), [IO.Path]::ChangeExtension($f, 'manifest.json'))) {
    if (-not (Test-Path $need)) { Halt "the set is incomplete: $(Split-Path $need -Leaf) is missing. Nothing was changed." }
  }
  $want = ((Get-Content -Raw ([IO.Path]::ChangeExtension($f, 'sha256'))).Trim() -split '\s+')[0].ToLower()
  $got = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower()
  if ($got -ne $want) { Halt "$($s.dump): SHA-256 differs, the copy is damaged. Copy it again. Nothing was changed." }
  $man = Get-Content -Raw ([IO.Path]::ChangeExtension($f, 'manifest.json')) | ConvertFrom-Json
  if ($man.sha256 -and $man.sha256 -ne $got) { Halt "$($s.dump) isn't the file its manifest was made for. Nothing was changed." }
  $source = ((& "$bin\pg_restore.exe" -l $f | Select-String -Pattern '^;\s+dbname:\s*(\S+)' | Select-Object -First 1).Matches.Groups[1].Value)
  if ($source -ne $s.database) { Halt "$($s.dump) was made from $source, its manifest says $($s.database). Nothing was changed." }
  $parts += [pscustomobject]@{ tag = $s.tag; file = $f; source = $source; manifest = $man; temp = $null }
  Ok "$($s.dump): SHA-256 ok, $($man.tableCount) tables, $($man.rowCount) rows"
}
$others = @(Get-ChildItem $dir -Filter "$stamp.*.dump" | Where-Object { $_.Name -notin @($mainManifest.set | ForEach-Object { $_.dump }) })
if ($others.Count) { Halt "dumps of this backup that its manifest doesn't list: $(($others | ForEach-Object Name) -join ', '). Nothing was changed." }
$hasSystem = [bool]($parts | Where-Object { $_.tag -eq 'system' })

# The app's own files (uploads, exports, data) against the backup's server
function Compare-Files {
  if (-not $mainManifest.files) { Write-Host "  (the backup has no file list)"; return $true }
  $here = Get-FilesFingerprint $App; $same = $true
  foreach ($p in $mainManifest.files.PSObject.Properties) {
    $h = $here[$p.Name]
    if ($h.hash -eq $p.Value.hash) { Ok "files $($p.Name): the same ($($h.files) files)" }
    else { $same = $false; Warn "files $($p.Name): $($h.files) files ($($h.bytes) bytes) here, $($p.Value.files) ($($p.Value.bytes) bytes) on $($mainManifest.computer). Copy the folder from it (robocopy /MIR), then: restore-set.ps1 -Backup <this dump> -CheckFiles" }
  }
  return $same
}
if ($CheckFiles) {
  Step "Files in $App against the backup"
  if (Compare-Files) { Write-Host ""; Write-Host "  OK    the files are the same as on $($mainManifest.computer)" -ForegroundColor Green; exit 0 }
  exit 1
}
Ok ("made on $($mainManifest.computer) at $($mainManifest.madeAt)" + $(if ($mainManifest.release) { " (release $($mainManifest.release))" }) + $(if ($hasSystem) { "; with organizations" } else { "; from before organizations (one database)" }))

# ---------------------------------------------------------------- 2. names
Step "2. This server's databases"
foreach ($p in $parts) {
  $p | Add-Member target $(if ($p.tag -eq 'main') { $mainName } elseif ($p.tag -eq 'system') { $sysName } else { $p.source })
  if ($p.source -ne $p.target) {
    Halt "the $($p.tag) dump was made from the database $($p.source); this server's is $($p.target) ($envFile). Keep the old server's name: set DATABASE_URL's database to $($p.source). Nothing was changed."
  }
  if ($p.target -notmatch '^[a-z0-9_]{1,40}$') { Halt "database name $($p.target): only a-z, 0-9 and _ (up to 40) are handled here. Nothing was changed." }
}
$dbUser = (Sql "SELECT current_user").Trim()
foreach ($p in $parts) { Write-Host ("  {0,-8} {1,-30} {2}" -f $p.tag, $p.target, $(if (Exists $p.target) { 'exists now: will be kept as ' + $p.target + '__before_<time>' } else { 'new' })) }
if (-not $hasSystem -and (Exists $sysName)) { Write-Host ("  {0,-8} {1,-30} {2}" -f 'system', $sysName, 'exists now: kept aside too; the next start rebuilds it from the restored users') }

# ---------------------------------------------------------------- 3. restore into new databases
Step "3. Restore into new databases (this server's are not touched)"
function Drop-Temps { foreach ($p in $parts) { if ($p.temp) { try { DropDb $p.temp } catch { Write-Host "  could not drop $($p.temp): $($_.Exception.Message)" -ForegroundColor Red } } } }
# Any unexpected error in steps 3-4: drop the new databases (this server's are untouched)
try {
foreach ($p in $parts) {
  $p.temp = "$($p.target)__restoring"
  DropDb $p.temp   # left over from an interrupted run: ours by its name
  Sql "CREATE DATABASE $(Ident $p.temp)" | Out-Null
  Write-Host "  restoring $(Split-Path $p.file -Leaf) into $($p.temp) ..."
  & "$bin\pg_restore.exe" -d (UrlFor $p.temp) --no-owner --no-privileges --role=$dbUser --single-transaction --exit-on-error $p.file
  if ($LASTEXITCODE -ne 0) { Drop-Temps; Halt "restoring $(Split-Path $p.file -Leaf) failed (above). The new databases were dropped; this server's were not touched." }
  Ok "$($p.temp) restored"
}

# ---------------------------------------------------------------- 4. verify
Step "4. Verify every table against the backup's fingerprint"
$bad = $false
foreach ($p in $parts) {
  $got = ConvertTo-FpObject (Get-DbFingerprint $bin (UrlFor $p.temp))
  $diff = Compare-DbFingerprint $p.manifest $got
  if ($diff.Count) {
    $bad = $true
    Write-Host "  DIFF  $($p.tag) ($($p.temp)): $($diff.Count) differences" -ForegroundColor Red
    $diff | Select-Object -First 20 | ForEach-Object { Write-Host "          $_" -ForegroundColor Red }
  } else { Ok "$($p.tag): identical, $($got.tableCount) tables, $($got.rowCount) rows, $(@($got.sequences.PSObject.Properties).Count) sequences" }
}
if ($bad) { Drop-Temps; Halt "the restore is not identical to the backup (above). The new databases were dropped; this server's were not touched. Send the lines above to the AI." }
if ($hasSystem) {
  $sysPart = $parts | Where-Object { $_.tag -eq 'system' }
  $orgs = @(Sql "SELECT slug || '|' || `"databaseName`" || '|' || `"isDefault`" FROM organizations ORDER BY `"createdAt`"" $sysPart.temp)
  foreach ($o in $orgs) {
    $f = $o -split '\|'
    if ($f[2] -eq 't' -and $f[1] -ne $mainName) { Drop-Temps; Halt "the default organization's database is $($f[1]), this server's main one is $mainName. Nothing was changed." }
    if ($f[1] -ne $mainName -and -not ($parts | Where-Object { $_.target -eq $f[1] })) { Drop-Temps; Halt "organization $($f[0]) ($($f[1])) has no dump in this backup. Nothing was changed." }
  }
  Ok "every organization in the system database has its database in the set ($($orgs.Count))"
}
} catch {
  Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
  Drop-Temps
  Halt "unexpected error (above). The new databases were dropped; this server's were not touched. Send the lines above to the AI."
}

if ($VerifyOnly) {
  Drop-Temps
  Write-Host ""; Write-Host "  OK    the backup restores exactly (every table and sequence). Nothing on this server was changed." -ForegroundColor Green
  exit 0
}

# ---------------------------------------------------------------- 5. swap
Step "5. Put the restored databases in place"
$now = Get-Date -Format 'yyyyMMddHHmmss'
$aside = @($parts | Where-Object { Exists $_.target } | ForEach-Object { $_.target })
if (-not $hasSystem -and (Exists $sysName)) { $aside += $sysName }
if (-not (Ask "Replace this server's databases ($(@($parts | ForEach-Object target) -join ', ')) with the verified restore? Today's are kept as <name>__before_$now")) { Drop-Temps; Write-Host "Nothing was changed (the new databases were dropped)."; exit 0 }
Stop-Mbm
$done = @()
try {
  foreach ($n in $aside) { Rename $n "${n}__before_$now"; $done += @{ from = $n; to = "${n}__before_$now" }; Ok "$n -> ${n}__before_$now" }
  foreach ($p in $parts) { Rename $p.temp $p.target; $done += @{ from = $p.temp; to = $p.target }; Ok "$($p.temp) -> $($p.target)" }
} catch {
  Write-Host "  renaming failed: $($_.Exception.Message); undoing" -ForegroundColor Red
  [array]::Reverse($done)
  foreach ($d in $done) { try { Rename $d.to $d.from } catch { Write-Host "  could not undo $($d.to) -> $($d.from)" -ForegroundColor Red } }
  Start-Mbm
  Halt "the databases are as before (see above). Send the lines above to the AI."
}
$inPlace = @($parts | ForEach-Object { $_.target })
if (-not $hasSystem) { $inPlace += $sysName }   # the migrations create a new one
$rec = [ordered]@{ backup = (Split-Path $Backup -Leaf); at = (Get-Date).ToString('o'); inPlace = $inPlace; movedAside = @($aside | ForEach-Object { @{ database = $_; keptAs = "${_}__before_$now" } }) }
$recDir = Join-Path $Root 'backups'; if (-not (Test-Path $recDir)) { New-Item -ItemType Directory $recDir | Out-Null }
$rec | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $recDir "restore-$now.json") -Encoding ascii

# ---------------------------------------------------------------- 6. migrate, start, files
Step "6. Migrations, start, files"
Push-Location $App
try {
  if (Test-Path 'scripts\organizations-db.js') { & node scripts\organizations-db.js migrate } else { & node node_modules\prisma\build\index.js migrate deploy }
  $migExit = $LASTEXITCODE
} finally { Pop-Location }
if ($migExit -ne 0) { Halt "the migrations failed (above); the service was not started. The way back: restore-set.ps1 -PutBack $now" }
Ok "migrations applied"
Start-Mbm
Compare-Files | Out-Null

Write-Host ""
Write-Host "  OK    restored and verified: $(@($parts | ForEach-Object { $_.target + ' identical' }) -join ', ')" -ForegroundColor Green
Write-Host "        kept: $(@($aside | ForEach-Object { $_ + '__before_' + $now }) -join ', ')$(if (-not $aside.Count) { '(nothing was here)' })"
Write-Host "        the way back: restore-set.ps1 -PutBack $now"
