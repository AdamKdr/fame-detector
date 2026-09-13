# Runnable request examples for the Fame Detector API (Windows / PowerShell).
#
# Prerequisites: the API is running (npm start) and, for the last two, n8n is
# running with both workflows published.
#
# NO_PROXY is set first because an inherited HTTP_PROXY sends localhost
# traffic through the proxy and every call fails with a connection error.

$ErrorActionPreference = 'Stop'
$env:NO_PROXY = 'localhost,127.0.0.1'
$env:no_proxy = 'localhost,127.0.0.1'

$API = if ($env:API) { $env:API } else { 'http://localhost:3000' }
$N8N = if ($env:N8N) { $env:N8N } else { 'http://localhost:5678' }

function Post($url, $body) {
  Invoke-RestMethod -Method Post -Uri $url `
    -ContentType 'application/json' -Body $body | ConvertTo-Json -Depth 12
}

Write-Host '== 1. Health =='
(Invoke-RestMethod -Uri "$API/health") | ConvertTo-Json -Depth 6

Write-Host "`n== 2. Analyze one person =="
Post "$API/analyze" '{"name": "Dwayne Johnson"}'

Write-Host "`n== 3. Analyze a batch (max 25 items) =="
Post "$API/analyze/batch" '{"travelers": ["Dwayne Johnson", "Mildred Thistlewaite"]}'

Write-Host "`n== 4. Browser-facing route, through n8n (default) =="
Post "$API/api/check" '{"name": "Dwayne Johnson"}'

Write-Host "`n== 5. Browser-facing route, bypassing n8n =="
Post "$API/api/check?via=api" '{"name": "Dwayne Johnson"}'

Write-Host "`n== 6. n8n webhook: Fame Detector =="
Post "$N8N/webhook/fame-detector" '{"name": "Dwayne Johnson"}'

Write-Host "`n== 7. n8n webhook: Traveler Batch Check =="
Post "$N8N/webhook/traveler-check" '{"travelers": ["Dwayne Johnson", "Mildred Thistlewaite"]}'
