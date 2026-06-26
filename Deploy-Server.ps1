$ErrorActionPreference = "Stop"

$Server = "user@your-server"
$LocalSrc = "C:\Users\OH\Desktop\MyScripts\FullStack\DumbEmail\src"
$RemoteProject = "/home/oh/Web-Servers/DumbEmail"
$TmuxSession = "dumbemail"

Write-Host "Deleting old src on server..." -ForegroundColor Cyan

ssh $Server "rm -rf $RemoteProject/src"

if ($LASTEXITCODE -ne 0) {
    throw "Failed to delete remote src"
}

Write-Host "Copying new src..." -ForegroundColor Cyan

scp -r "$LocalSrc" "${Server}:${RemoteProject}/"

if ($LASTEXITCODE -ne 0) {
    throw "SCP failed"
}

Write-Host "Restarting docker inside tmux..." -ForegroundColor Cyan

$cmd = "cd $RemoteProject && docker compose -f docker-compose.prod.yml build app && docker compose -f docker-compose.prod.yml up -d app && docker compose -f docker-compose.prod.yml logs -f app"

# kill old session (ignore errors if not exists)
ssh $Server "tmux kill-session -t $TmuxSession 2>/dev/null || true"

# start new session with full command in one shot
ssh $Server "tmux new-session -d -s $TmuxSession '$cmd'"

if ($LASTEXITCODE -ne 0) {
    throw "Failed to start tmux session"
}

Write-Host "Deployment completed successfully!" -ForegroundColor Green