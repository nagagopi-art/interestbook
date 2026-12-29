# Saves a copy of the online database on this PC. Windows Task Scheduler runs it every week
# (task "Interest Book weekly backup"). The result of each run is added to backup-log.txt.
$folder = "$env:USERPROFILE\Documents\InterestBook-Backups"
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force $folder | Out-Null
$ErrorActionPreference = 'Continue'
$out = & node --disable-warning=ExperimentalWarning --env-file=../.env.local src/backup.js $folder 2>&1 | Out-String
$code = $LASTEXITCODE
# The database address contains a password and must not get into the log.
$out = ($out -replace 'postgres(ql)?://\S+', '<hidden>').Trim()
$word = if ($code -eq 0) { 'OK' } else { 'FAILED' }
Add-Content -Encoding utf8 "$folder\backup-log.txt" "$(Get-Date -Format 'yyyy-MM-dd HH:mm') $word $out"
exit $code
