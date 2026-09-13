# Starts n8n from the D-drive install. Do NOT use `npx n8n` - that pulls a
# second copy into %LOCALAPPDATA%\npm-cache\_npx on C: and you end up with two
# instances fighting over the same user folder.
$ErrorActionPreference = 'Stop'

$N8N_HOME = if ($env:N8N_HOME) { $env:N8N_HOME } else { 'D:\n8n-local' }
$N8N_USER_FOLDER = if ($env:N8N_USER_FOLDER) { $env:N8N_USER_FOLDER } else { 'D:\n8n-data' }
$N8N_PORT = if ($env:N8N_PORT) { $env:N8N_PORT } else { '5678' }

$env:N8N_USER_FOLDER = $N8N_USER_FOLDER
$env:N8N_PORT = $N8N_PORT
$env:N8N_SECURE_COOKIE = 'false'
# Without this, an inherited HTTP_PROXY sends webhook traffic to the API at
# http://localhost:3000 through the proxy instead of straight to localhost.
$env:NO_PROXY = 'localhost,127.0.0.1'
$env:no_proxy = 'localhost,127.0.0.1'

Set-Location $N8N_HOME
node node_modules/n8n/bin/n8n
