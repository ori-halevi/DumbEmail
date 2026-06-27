<#
.SYNOPSIS
  Safe, repeatable production deploy for DumbEmail (home server, Cloudflare Tunnel).

.DESCRIPTION
  Run this any time - it is designed to be worry-free:
    - Pre-flight: verifies local files exist, the server is reachable, and the
      server already has its .env (it NEVER creates or overwrites server secrets).
    - Sync: pushes exactly the files the Docker build needs (src/public/scripts +
      the build/config files). It does NOT push node_modules, .next, secrets, or
      host-only scripts.
    - Clean: removes stale/host-only junk from the prod dir so the build context
      stays minimal. It will NEVER touch .env or the data volume.
    - Backup: takes a consistent single-file snapshot of the DB to
      /home/oh/dumbemail-backups (keeping the newest few) before building. The DB
      lives in a Docker volume the deploy never touches, but this gives you a
      rolling rollback point for the durable data (accounts + prefs).
    - Build: if the image build FAILS, it aborts and leaves the currently-running
      container exactly as it was - production never goes down on a broken build.
    - Restart + health-check: recreates the app only after a good build, then polls
      /api/health and reports clearly. Exit code is non-zero on any failure.

  The mailbox data lives in the browser + a Docker volume; this script never wipes
  the DB. (To wipe, do that manually.)

  ASCII-only on purpose: Windows PowerShell 5.1 mis-decodes a BOM-less UTF-8 file,
  so avoiding non-ASCII glyphs keeps the script parsing correctly everywhere.

.PARAMETER Tail
  Follow the app logs after a successful deploy (Ctrl+C stops tailing; the
  container keeps running).

.PARAMETER SkipClean
  Skip removing stale files from the prod dir (just sync + build + restart).

.PARAMETER SkipBackup
  Skip the pre-deploy DB snapshot.

.PARAMETER BackupKeep
  How many DB snapshots to retain on the server (default 14).

.EXAMPLE
  .\Deploy-Server.ps1
.EXAMPLE
  .\Deploy-Server.ps1 -Tail
#>
[CmdletBinding()]
param(
  [switch]$Tail,
  [switch]$SkipClean,
  [switch]$SkipBackup,
  [int]$BackupKeep = 14
)

$ErrorActionPreference = "Stop"

# -- configuration -------------------------------------------------------------
$Server        = "user@your-server"
$LocalRoot     = $PSScriptRoot                       # this script sits in the repo root
$RemoteProject = "/home/oh/Web-Servers/DumbEmail"
$Compose       = "docker compose -f docker-compose.prod.yml"
$HealthUrl     = "http://localhost:48213/api/health"

# Directories mirrored wholesale (removed remotely, then re-copied) so that files
# deleted locally also disappear on the server.
$MirrorDirs = @("src", "public", "scripts")

# Individual files the Docker build / compose need (overwritten in place).
# NOTE: deploy.sh is intentionally NOT pushed - it is a server-side convenience and
# pushing it from Windows risks CRLF line-endings breaking bash.
$Files = @(
  "Dockerfile",
  "docker-compose.prod.yml",
  ".dockerignore",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "next-env.d.ts",
  "tsconfig.json",
  "postcss.config.mjs",
  "tailwind.config.ts"
)

# Stale / host-only paths that must never live in the prod build context.
# CRITICAL: never list ".env" or "data" here - those are live server state.
$Junk = @(
  ".next", "out", "build",
  "tsconfig.tsbuildinfo",
  "Deploy-Server.ps1", "Deploy-Server.bat", "run.bat",
  ".env.production", ".env.example",
  "README.md", "docs",
  ".gitattributes", ".gitignore", ".vscode"
)

# -- helpers -------------------------------------------------------------------
function Step($m) { Write-Host "`n> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "[OK] $m" -ForegroundColor Green }
function Die($m)  { Write-Host "[X] $m" -ForegroundColor Red; exit 1 }

# Run a remote command, aborting the deploy on a non-zero exit.
function Remote([string]$cmd) {
  ssh $Server $cmd
  if ($LASTEXITCODE -ne 0) { Die "remote command failed (exit $LASTEXITCODE): $cmd" }
}

# Run a remote command and RETURN its stdout (trimmed), without aborting.
function RemoteOut([string]$cmd) {
  $out = ssh -o BatchMode=yes $Server $cmd
  return ($out | Out-String).Trim()
}

# Run a remote command best-effort: returns $true on success, $false otherwise
# (never aborts the deploy). Used for the backup, which must never block a deploy.
function RemoteTry([string]$cmd) {
  ssh $Server $cmd | Out-Null
  return ($LASTEXITCODE -eq 0)
}

# -- pre-flight ----------------------------------------------------------------
Step "pre-flight checks"

foreach ($d in $MirrorDirs) {
  if (-not (Test-Path (Join-Path $LocalRoot $d))) { Die "missing local directory: $d" }
}
foreach ($f in $Files) {
  if (-not (Test-Path (Join-Path $LocalRoot $f))) { Die "missing local file: $f" }
}

ssh -o BatchMode=yes -o ConnectTimeout=10 $Server "test -d $RemoteProject" 2>$null
if ($LASTEXITCODE -ne 0) { Die "cannot reach $Server or $RemoteProject is missing" }

ssh -o BatchMode=yes $Server "test -f $RemoteProject/.env" 2>$null
if ($LASTEXITCODE -ne 0) {
  Die "server is missing $RemoteProject/.env - refusing to build without it (compose needs it for secrets + the tunnel token)"
}
Ok "local files present, server reachable, server .env in place"

# -- sync source ---------------------------------------------------------------
Step "syncing source to the server"

foreach ($d in $MirrorDirs) {
  Remote "rm -rf $RemoteProject/$d"
  scp -r -q (Join-Path $LocalRoot $d) "${Server}:${RemoteProject}/"
  if ($LASTEXITCODE -ne 0) { Die "scp failed for directory '$d' - server still runs the OLD image, nothing changed yet" }
  Write-Host "  - $d/"
}
foreach ($f in $Files) {
  scp -q (Join-Path $LocalRoot $f) "${Server}:${RemoteProject}/"
  if ($LASTEXITCODE -ne 0) { Die "scp failed for file '$f'" }
  Write-Host "  - $f"
}
Ok "source synced"

# -- backup the DB (consistent single-file snapshot; best-effort) ---------------
# The deploy never touches the DB volume, but a rolling pre-deploy snapshot means
# you can always roll back the durable data (accounts + prefs) if anything ever
# goes wrong. Runs AFTER sync so scripts/checkpoint.js is present on the server.
if (-not $SkipBackup) {
  Step "backing up the database"
  $running = RemoteOut "docker ps -q --filter name=dumbemail-app-1 --filter status=running"
  if (-not $running) {
    Write-Host "  app container not running - nothing to back up yet, continuing" -ForegroundColor Yellow
  }
  else {
    $bkDir = "/home/oh/dumbemail-backups"
    $ts    = Get-Date -Format "yyyyMMdd-HHmmss"
    $bk    = "$bkDir/dumbemail-$ts.db"
    # Checkpoint the WAL into the main DB (so a single .db copy is consistent),
    # then copy it out to the host. checkpoint.js is run from the writable volume.
    $okBackup =
      (RemoteTry "mkdir -p $bkDir") -and
      (RemoteTry "docker cp $RemoteProject/scripts/checkpoint.js dumbemail-app-1:/app/data/_ckpt.js") -and
      (RemoteTry "docker exec dumbemail-app-1 node /app/data/_ckpt.js") -and
      (RemoteTry "docker cp dumbemail-app-1:/app/data/dumbemail.db $bk")
    RemoteTry "docker exec dumbemail-app-1 rm -f /app/data/_ckpt.js" | Out-Null
    if ($okBackup) {
      # Keep the newest $BackupKeep snapshots; prune the rest.
      RemoteTry "ls -1t $bkDir/dumbemail-*.db 2>/dev/null | tail -n +$($BackupKeep + 1) | xargs -r rm -f" | Out-Null
      Ok "DB snapshot saved: $bk (keeping newest $BackupKeep)"
    }
    else {
      Write-Host "  [!] backup failed - continuing anyway (the live DB is untouched)" -ForegroundColor Yellow
    }
  }
}

# -- clean stale files (never .env / data) -------------------------------------
if (-not $SkipClean) {
  Step "removing stale / host-only files from the prod dir"
  $paths = ($Junk | ForEach-Object { "$RemoteProject/$_" }) -join " "
  Remote "rm -rf $paths"
  Ok "prod dir cleaned (kept .env and the data volume)"
}

# -- build (abort on failure, leaving prod untouched) --------------------------
# Retries up to 3 times: most build failures here are transient (apt/npm mirror
# hiccups, or an OOM-killed `next build` on a busy home server) and pass on a
# retry. Docker's layer cache makes a retry near-instant up to the failing step,
# so this is cheap. Only a genuinely-broken build fails all three and aborts -
# leaving the currently-running container exactly as it was.
Step "building the app image (this can take a few minutes)"
$built = $false
for ($b = 1; $b -le 3; $b++) {
  if ($b -gt 1) { Write-Host "  retrying build (attempt $b of 3 - cached layers make this fast)..." -ForegroundColor Yellow }
  ssh $Server "cd $RemoteProject && $Compose build app"
  if ($LASTEXITCODE -eq 0) { $built = $true; break }
  Write-Host "  build attempt $b failed (exit $LASTEXITCODE)" -ForegroundColor Yellow
  Start-Sleep -Seconds 4
}
if (-not $built) {
  Die "BUILD FAILED after 3 attempts - production is still running the previous image, nothing was restarted"
}
Ok "image built"

# -- restart + health-check ----------------------------------------------------
Step "restarting the app (DB volume + cloudflared stay up)"
Remote "cd $RemoteProject && $Compose up -d app"

Step "waiting for the app to report healthy"
$healthy = $false
for ($i = 1; $i -le 20; $i++) {
  $code = RemoteOut "curl -s -o /dev/null -w '%{http_code}' $HealthUrl"
  Write-Host "  try ${i}: health=$code"
  if ($code -eq "200") { $healthy = $true; break }
  Start-Sleep -Seconds 3
}

if (-not $healthy) {
  Write-Host "`n[X] app did not become healthy - last 40 log lines:" -ForegroundColor Red
  ssh $Server "cd $RemoteProject && $Compose logs app --tail 40"
  Die "deploy finished but the health check failed - investigate the logs above"
}

Ok "app is healthy"
Remote "cd $RemoteProject && $Compose ps"

if ($Tail) {
  Step "tailing logs (Ctrl+C stops tailing - the container keeps running)"
  ssh $Server "cd $RemoteProject && $Compose logs -f app"
}

Write-Host "`n[OK] Deployment complete." -ForegroundColor Green
