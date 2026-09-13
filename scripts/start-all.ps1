# Starts everything the project needs, each process in its own window, then
# waits until both HTTP services actually answer.
#
#   powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1 -NoOllama
#   powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1 -DryRun
#
# Order matters: n8n's workflows call the API, so the API should be listening
# before anyone POSTs a webhook.
#
# Ollama is opt-in: it is skipped unless OLLAMA_ENABLED=true is set in .env or
# in the environment, matching the default in src/config.js. Pass -NoOllama to
# be explicit. This launcher starts the API and n8n either way.
#
# Anything already listening on its port is left alone and reported as such;
# this script never kills a running process.

param(
  [switch]$NoOllama,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$apiPort = if ($env:PORT) { $env:PORT } else { '3000' }
$n8nPort = if ($env:N8N_PORT) { $env:N8N_PORT } else { '5678' }
$ollamaPort = '11434'

function Get-OllamaEnabled {
  # Mirrors the default in src/config.js: Ollama is OFF unless it is asked
  # for. Starting a window for a service the config ignores is just noise -
  # and as of 2026-09-10 the default is off because on a CPU-only host it
  # made a batch ~9x slower without changing a single verdict.
  if ($env:OLLAMA_ENABLED) {
    return ($env:OLLAMA_ENABLED -eq 'true' -or $env:OLLAMA_ENABLED -eq '1')
  }

  $envFile = Join-Path $root '.env'
  if (Test-Path $envFile) {
    $line = Get-Content $envFile |
      Where-Object { $_ -match '^\s*OLLAMA_ENABLED\s*=' } |
      Select-Object -First 1
    if ($line) {
      $value = ($line -split '=', 2)[1].Trim().Trim('"', "'")
      return ($value -eq 'true' -or $value -eq '1')
    }
  }

  return $false
}

function Test-Port($port) {
  # Returns $true when something is already listening on $port.
  #
  # Deliberately NOT filtered by LocalAddress. Express and n8n both bind to
  # '::' (all interfaces), not 127.0.0.1, so filtering on the loopback
  # address reports them as free and this script starts a duplicate that
  # dies instantly with EADDRINUSE. Ollama, by contrast, binds only to
  # 127.0.0.1 - which is why the bug hid during testing.
  $conn = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
  return [bool]$conn
}

function Wait-ForUrl($url, $name, $timeoutSec) {
  # Polls $url until it answers or the timeout expires. Reports failure but
  # does not throw - the child window stays open so you can read its error.
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  $proxy = New-Object System.Net.WebProxy($null)   # never send localhost via a proxy

  while ((Get-Date) -lt $deadline) {
    try {
      $req = [System.Net.HttpWebRequest]::Create($url)
      $req.Proxy = $proxy
      $req.Timeout = 3000
      $req.Method = 'GET'
      $resp = $req.GetResponse()
      $resp.Close()
      Write-Host ("  {0,-22} ready   {1}" -f $name, $url) -ForegroundColor Green
      return $true
    } catch {
      Start-Sleep -Seconds 2
    }
  }

  Write-Host ("  {0,-22} NO ANSWER after {1}s - check its window" -f $name, $timeoutSec) -ForegroundColor Yellow
  return $false
}

function Start-Panel($title, $command) {
  # Opens a new PowerShell window that runs $command and stays open (-NoExit)
  # so any startup error is visible instead of vanishing.
  $args = @('-NoExit', '-NoProfile', '-Command', "`$Host.UI.RawUI.WindowTitle = '$title'; $command")
  if ($DryRun) {
    Write-Host ("  [dry-run] would start: {0}" -f $title) -ForegroundColor DarkGray
    return
  }
  Start-Process -FilePath 'powershell' -ArgumentList $args -WorkingDirectory $root | Out-Null
}

Write-Host ''
Write-Host 'Fame Detector - starting' -ForegroundColor Cyan
if ($DryRun) { Write-Host '(dry run - nothing will be started)' -ForegroundColor DarkGray }
Write-Host ''

# --- Ollama (optional) ----------------------------------------------------
if ($NoOllama) {
  Write-Host '  Ollama                  skipped (-NoOllama)' -ForegroundColor DarkGray
} elseif (-not (Get-OllamaEnabled)) {
  Write-Host '  Ollama                  skipped (OLLAMA_ENABLED is not true - the default)' -ForegroundColor DarkGray
} elseif (Test-Port $ollamaPort) {
  Write-Host "  Ollama                  already listening on $ollamaPort - leaving it alone" -ForegroundColor DarkGray
} elseif (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  Write-Host '  Ollama                  not installed - set OLLAMA_ENABLED=false in .env' -ForegroundColor Yellow
} else {
  Start-Panel 'Fame Detector - Ollama' "ollama serve"
  Write-Host "  Ollama                  starting on $ollamaPort"
}

# --- Analyzer API ---------------------------------------------------------
if (Test-Port $apiPort) {
  Write-Host "  Analyzer API            already listening on $apiPort" -ForegroundColor DarkGray
} else {
  # NO_PROXY is set here as well as in the n8n launcher: an inherited
  # HTTP_PROXY sends localhost traffic through the proxy and every call
  # times out even though the server is healthy.
  $cmd = "`$env:NO_PROXY='localhost,127.0.0.1'; `$env:no_proxy='localhost,127.0.0.1'; npm start"
  Start-Panel 'Fame Detector - API' $cmd
  Write-Host "  Analyzer API            starting on $apiPort"
}

# --- n8n ------------------------------------------------------------------
if (Test-Port $n8nPort) {
  Write-Host "  n8n                     already listening on $n8nPort - leaving it alone" -ForegroundColor DarkGray
} else {
  $n8nLauncher = Join-Path $PSScriptRoot 'start-n8n.ps1'
  $args = @('-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$n8nLauncher`"")
  if ($DryRun) {
    Write-Host '  [dry-run] would start: n8n' -ForegroundColor DarkGray
  } else {
    Start-Process -FilePath 'powershell' -ArgumentList $args -WorkingDirectory $root | Out-Null
    Write-Host "  n8n                     starting on $n8nPort"
  }
}

if ($DryRun) {
  Write-Host ''
  Write-Host 'Dry run complete - nothing was started.' -ForegroundColor Cyan
  exit 0
}

# --- Wait for both HTTP services -----------------------------------------
Write-Host ''
Write-Host 'Waiting for services' -ForegroundColor Cyan
Start-Sleep -Seconds 3
$apiUp = Wait-ForUrl "http://localhost:$apiPort/health" 'Analyzer API' 90
$n8nUp = Wait-ForUrl "http://localhost:$n8nPort/healthz" 'n8n' 180

Write-Host ''
Write-Host 'URLs' -ForegroundColor Cyan
Write-Host "  Web UI           http://localhost:$apiPort/"
Write-Host "  Single check     http://localhost:$n8nPort/webhook/fame-detector"
Write-Host "  Batch check      http://localhost:$n8nPort/webhook/traveler-check"
Write-Host ''

if (-not ($apiUp -and $n8nUp)) {
  Write-Host 'At least one service did not answer. Each has its own window - read it.' -ForegroundColor Yellow
  exit 1
}

Write-Host 'All services up. Quick check:' -ForegroundColor Green
Write-Host "  curl --noproxy '*' -X POST http://localhost:$n8nPort/webhook/fame-detector -H 'Content-Type: application/json' -d '{\""name\"":\""Cristiano Ronaldo\""}'"
Write-Host ''
