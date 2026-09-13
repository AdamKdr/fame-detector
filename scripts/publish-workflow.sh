#!/usr/bin/env bash
# Publishes (activates) or unpublishes (deactivates) the Fame Detector workflow
# in the D-drive n8n install.
#
# Use this instead of import:workflow / update:workflow once the workflow
# exists. Those two write straight to workflow_entity and bypass n8n's
# publication service, which leaves a "zombie-active" workflow: the editor
# still shows Active, but no webhook is registered and every call 404s until
# you unpublish and publish again.
#
# Stop n8n first. CLI commands only touch the database - a running instance
# keeps serving its stale in-memory webhook registry and won't notice.
set -euo pipefail

ACTION="${1:-publish}"

case "$ACTION" in
  publish | unpublish) ;;
  *)
    echo "usage: $0 [publish|unpublish]" >&2
    exit 2
    ;;
esac

N8N_HOME="${N8N_HOME:-/d/n8n-local}"
N8N_USER_FOLDER="${N8N_USER_FOLDER:-D:\\n8n-data}"
WORKFLOW_ID="${WORKFLOW_ID:-1fc43317-7240-4fdb-b9cb-50aee64206e0}"

export N8N_USER_FOLDER

cd "$N8N_HOME"
node node_modules/n8n/bin/n8n "${ACTION}:workflow" --id="$WORKFLOW_ID"
