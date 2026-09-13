#!/usr/bin/env bash
# Starts n8n from the D-drive install. Do NOT use `npx n8n` - that pulls a
# second copy into %LOCALAPPDATA%\npm-cache\_npx on C: and you end up with two
# instances fighting over the same user folder.
set -euo pipefail

N8N_HOME="${N8N_HOME:-/d/n8n-local}"
N8N_USER_FOLDER="${N8N_USER_FOLDER:-D:\\n8n-data}"
N8N_PORT="${N8N_PORT:-5678}"

export N8N_USER_FOLDER N8N_PORT
export N8N_SECURE_COOKIE=false
# Without this, an inherited HTTP_PROXY sends webhook traffic to the API at
# http://localhost:3000 through the proxy instead of straight to localhost.
export NO_PROXY='localhost,127.0.0.1'
export no_proxy='localhost,127.0.0.1'

cd "$N8N_HOME"
exec node node_modules/n8n/bin/n8n
