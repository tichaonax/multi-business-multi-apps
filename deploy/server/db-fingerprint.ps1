<#
  MBM-391: what a database holds, to prove a backup and its restore are the same.
  Dot-sourced by backup-now.ps1 and restore-set.ps1 (Windows PowerShell 5.1).

  Get-DbFingerprint  per table: row count and a content hash (md5 of each row's
                     text, sorted, hashed again); per sequence: its last value.
                     One read-only, repeatable-read transaction (with -Snapshot: the very
                     snapshot pg_dump reads, Open-DbSnapshot), with fixed
                     time zone / date / float settings so two servers agree.
  Compare-DbFingerprint  the differences (none = identical).
  Get-FilesFingerprint   the app's own files (uploads, exports, data): count,
                     bytes and a hash per folder.
#>

function Invoke-FpSql([string]$Bin, [string]$Url, [string]$Sql) {
  $f = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($f, $Sql, (New-Object Text.UTF8Encoding $false))
    $out = & "$Bin\psql.exe" -X -q -tA -F '|' -v ON_ERROR_STOP=1 -d $Url -f $f
    if ($LASTEXITCODE -ne 0) { throw "psql failed on $(([Uri]$Url).AbsolutePath.Trim('/'))" }
    return @($out | Where-Object { $_ -ne '' })
  } finally { Remove-Item $f -ErrorAction SilentlyContinue }
}

<#
  A snapshot held open by a psql session: pg_dump --snapshot and the
  fingerprint read exactly the same data, even on a server in use.
#>
function Open-DbSnapshot([string]$Bin, [string]$Url) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "$Bin\psql.exe"
  $psi.Arguments = "-X -q -tA -v ON_ERROR_STOP=1 -d `"$Url`""
  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
  $p = [Diagnostics.Process]::Start($psi)
  $p.StandardInput.WriteLine("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;")
  $p.StandardInput.WriteLine("SELECT pg_export_snapshot();")
  $p.StandardInput.Flush()
  $id = $null
  while (-not $id) { $line = $p.StandardOutput.ReadLine(); if ($null -eq $line) { break }; if ($line.Trim()) { $id = $line.Trim() } }
  if (-not $id) { throw "couldn't open a snapshot on $(([Uri]$Url).AbsolutePath.Trim('/'))" }
  @{ process = $p; id = $id }
}
function Close-DbSnapshot($s) {
  if (-not $s) { return }
  try { $s.process.StandardInput.WriteLine("COMMIT;"); $s.process.StandardInput.WriteLine("\q"); $s.process.StandardInput.Close() } catch {}
  if (-not $s.process.WaitForExit(30000)) { $s.process.Kill() }
}

function Get-DbFingerprint([string]$Bin, [string]$Url, [string]$Snapshot = '') {
  $settings = "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 3; SET bytea_output = 'hex';`n"
  $begin = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;`n" + $(if ($Snapshot) { "SET TRANSACTION SNAPSHOT '$Snapshot';`n" } else { '' })
  $tables = Invoke-FpSql $Bin $Url ($settings + $begin + "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;`nCOMMIT;")
  $parts = @()
  foreach ($t in $tables) {
    $q = '"' + $t.Replace('"', '""') + '"'
    $lit = "'" + $t.Replace("'", "''") + "'"
    $parts += "SELECT 'T', $lit, count(*)::text, md5(coalesce(string_agg(h, '' ORDER BY h), '')) FROM (SELECT md5(x::text) AS h FROM $q x) s"
  }
  $parts += "SELECT 'S', sequencename::text, coalesce(last_value::text, '-'), '' FROM pg_sequences WHERE schemaname = 'public'"
  $sql = $settings + $begin + ($parts -join "`nUNION ALL`n") + ";`nCOMMIT;"
  $rows = Invoke-FpSql $Bin $Url $sql
  $tab = [ordered]@{}; $seq = [ordered]@{}; $total = 0
  foreach ($r in ($rows | Sort-Object)) {
    $f = $r -split '\|'
    if ($f[0] -eq 'T') { $tab[$f[1]] = [ordered]@{ rows = [long]$f[2]; hash = $f[3] }; $total += [long]$f[2] }
    elseif ($f[0] -eq 'S') { $seq[$f[1]] = $f[2] }
  }
  [ordered]@{ database = ([Uri]$Url).AbsolutePath.Trim('/'); tableCount = $tab.Count; rowCount = $total; tables = $tab; sequences = $seq }
}

# The same shape as a manifest read back from JSON (PSCustomObject), for comparing
function ConvertTo-FpObject($fp) { $fp | ConvertTo-Json -Depth 6 -Compress | ConvertFrom-Json }

# $Want: the manifest (from JSON); $Got: a fresh fingerprint (ConvertTo-FpObject)
function Compare-DbFingerprint($Want, $Got) {
  $diff = @()
  $gotTables = @{}; foreach ($p in $Got.tables.PSObject.Properties) { $gotTables[$p.Name] = $p.Value }
  foreach ($p in $Want.tables.PSObject.Properties) {
    $w = $p.Value; $g = $gotTables[$p.Name]
    if (-not $g) { $diff += "table $($p.Name): missing"; continue }
    if (-not ($g.rows -eq $w.rows -and $g.hash -eq $w.hash)) { $diff += "table $($p.Name): $($g.rows) rows, expected $($w.rows)$(if ($g.rows -eq $w.rows) { ' (same count, different content)' })" }
    $gotTables.Remove($p.Name)
  }
  foreach ($n in $gotTables.Keys) { $diff += "table ${n}: not in the backup" }
  $gotSeq = @{}; foreach ($p in $Got.sequences.PSObject.Properties) { $gotSeq[$p.Name] = $p.Value }
  foreach ($p in $Want.sequences.PSObject.Properties) {
    if ($gotSeq[$p.Name] -ne $p.Value) { $diff += "sequence $($p.Name): $($gotSeq[$p.Name]), expected $($p.Value)" }
  }
  return ,$diff
}

$FpFolders = 'public\uploads', 'public\exports', 'data'

function Get-FilesFingerprint([string]$App) {
  $out = [ordered]@{}
  foreach ($d in $FpFolders) {
    $root = Join-Path $App $d
    $files = @(if (Test-Path $root) { Get-ChildItem $root -Recurse -File -Force -ErrorAction SilentlyContinue })
    $lines = foreach ($f in $files) {
      $rel = $f.FullName.Substring($root.Length).TrimStart('\').ToLower()
      "$rel|$($f.Length)|$((Get-FileHash $f.FullName -Algorithm SHA256).Hash)"
    }
    $text = (@($lines) | Sort-Object) -join "`n"
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)) | ForEach-Object { $_.ToString('x2') })
    $out[$d] = [ordered]@{ files = $files.Count; bytes = [long](($files | Measure-Object Length -Sum).Sum); hash = $hash }
  }
  $out
}
