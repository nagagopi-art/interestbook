# Starts the server without a window. Windows runs this at sign-in (see the Startup folder shortcut).
# Messages go to data\server.log and data\server-error.log.
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue) { exit } # already running
New-Item -ItemType Directory -Force "$PSScriptRoot\data" | Out-Null
Start-Process $node -ArgumentList '--disable-warning=ExperimentalWarning', 'src/index.js' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
    -RedirectStandardOutput "$PSScriptRoot\data\server.log" -RedirectStandardError "$PSScriptRoot\data\server-error.log"
