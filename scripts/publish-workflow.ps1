# Publishes (activates) or unpublishes (deactivates) the Fame Detector workflow
# in the D-drive n8n install.
#
# Use this instead of import:workflow / update:workflow once the workflow
# exists. Those two write straight to workflow_entity and bypass n8n's
# publication service, which leaves a "zombie-active" workflow: the editor
# still shows Active, but no webhook is registered and every call 404s until
# n8n is restarted (startup re-registers webhooks for active workflows) or
# you cycle unpublish/publish.
#
# Stop n8n first. CLI commands only touch the database - a running instance
# keeps serving its stale in-memory webhook registry and won't notice.
$ErrorActionPreference = 'Stop'

$Action = if ($args[0]) { $args[0] } else { 'publish' }
if ($Action -notin @('publish', 'unpublish')) {
    Write-Error "usage: publish-workflow.ps1 [publish|unpublish]"
    exit 2
}

$N8N_HOME = if ($env:N8N_HOME) { $env:N8N_HOME } else { 'D:\n8n-local' }
$N8N_USER_FOLDER = if ($env:N8N_USER_FOLDER) { $env:N8N_USER_FOLDER } else { 'D:\n8n-data' }
$WORKFLOW_ID = if ($env:WORKFLOW_ID) { $env:WORKFLOW_ID } else { '1fc43317-7240-4fdb-b9cb-50aee64206e0' }

$env:N8N_USER_FOLDER = $N8N_USER_FOLDER

Set-Location $N8N_HOME
node node_modules/n8n/bin/n8n "${Action}:workflow" "--id=$WORKFLOW_ID"
