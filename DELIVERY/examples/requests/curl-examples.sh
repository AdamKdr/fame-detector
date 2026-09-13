#!/usr/bin/env bash
# Runnable request examples for the Fame Detector API.
#
# Prerequisites: the API is running (npm start) and, for the last two, n8n is
# running with both workflows published.
#
# If your shell has HTTP_PROXY / http_proxy set, add --noproxy '*' to every
# curl call below (already included here). Without it, localhost traffic is
# sent to the proxy and every call fails with a connection error. On Windows
# PowerShell use: curl.exe --noproxy '*' ...  or set $env:NO_PROXY first.

set -euo pipefail

API="${API:-http://localhost:3000}"
N8N="${N8N:-http://localhost:5678}"

echo "== 1. Health =="
curl -s --noproxy '*' "$API/health"
echo

echo
echo "== 2. Analyze one person (single 'name' field) =="
curl -s --noproxy '*' -X POST "$API/analyze" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
echo

echo
echo "== 3. Analyze one person (split fields) =="
curl -s --noproxy '*' -X POST "$API/analyze" \
  -H 'Content-Type: application/json' \
  -d '{"firstName": "Dwayne", "lastName": "Johnson"}'
echo

echo
echo "== 4. Analyze a batch (max 25 items) =="
curl -s --noproxy '*' -X POST "$API/analyze/batch" \
  -H 'Content-Type: application/json' \
  -d '{"travelers": ["Dwayne Johnson", "Mildred Thistlewaite"]}'
echo

echo
echo "== 5. Browser-facing route, through n8n (default) =="
curl -s --noproxy '*' -X POST "$API/api/check" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
echo

echo
echo "== 6. Browser-facing route, bypassing n8n =="
curl -s --noproxy '*' -X POST "$API/api/check?via=api" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
echo

echo
echo "== 7. n8n webhook: Fame Detector (single person) =="
curl -s --noproxy '*' -X POST "$N8N/webhook/fame-detector" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
echo

echo
echo "== 8. n8n webhook: Traveler Batch Check =="
curl -s --noproxy '*' -X POST "$N8N/webhook/traveler-check" \
  -H 'Content-Type: application/json' \
  -d '{"travelers": ["Dwayne Johnson", "Mildred Thistlewaite"]}'
echo
