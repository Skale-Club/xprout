param([ValidateRange(1024,65535)][int]$Port = 5194)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$env:UI_EXPLORER_PORT = "$Port"
Push-Location $projectRoot
try { & node ui-explorer/server.mjs; exit $LASTEXITCODE }
finally { Pop-Location }
