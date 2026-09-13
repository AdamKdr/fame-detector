# Setup Guide

This guide takes a clean machine to a running Fame Detector (API + n8n + UI).

Every command below is taken from the project as delivered. Paths starting
with `D:\` are the paths used on the reference machine; override them with the
environment variables documented in step 7 if you install elsewhere.

> **TODO — Requires confirmation:** the reference machine is Windows with n8n
> installed on `D:\`. Linux/macOS paths are given as `${N8N_HOME}` etc. and
> have **not** been tested end-to-end; only the bash launcher scripts
> (`scripts/start-n8n.sh`, `scripts/publish-workflow.sh`) are provided.

---

## 1. Prerequisites

### 1.1 Knowledge

- Comfortable with the command line, `.env` files, and HTTP/JSON.
- No n8n experience required for the API; basic n8n familiarity (importing a
  workflow, activating it) is needed for the orchestration layer.

### 1.2 Accounts (you must obtain these yourself)

| Service                                | Needed for                                  | Without it                                                                                                                                            |
| -------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [SerpAPI](https://serpapi.com/)        | Google search results + Knowledge Graph     | `searchPresence` and `knowledgeGraph` score 0; the search-based social-discovery fallback stops working                                               |
| [NewsAPI](https://newsapi.org/)        | Recent news volume                          | `newsCoverage` scores 0                                                                                                                               |
| [SocialCrawl](https://socialcrawl.dev) | Follower counts and verification ticks      | Social handles are still found, but `socialScore` falls back to presence-only                                                                         |
| [Ollama](https://ollama.com/)          | Local LLM for ambiguous identity resolution | **Optional** — set `OLLAMA_ENABLED=false`. The system falls back to deterministic resolution and, below the confidence threshold, returns `ambiguous` |

### 1.3 Network

Outbound HTTPS to: `serpapi.com`, `newsapi.org`, `www.socialcrawl.dev`,
`wikidata.org`, `wikipedia.org`, `wikimedia.org`, `query.wikidata.org`.
All of them are called over the public internet; nothing is tunnelled.

> **Proxy warning.** If your environment sets `HTTP_PROXY` / `http_proxy`,
> localhost traffic will be routed through it and **every** API call from n8n
> to the analyzer (and every `curl` you run) will fail. Both n8n launchers set
> `NO_PROXY=localhost,127.0.0.1`; for manual `curl`, add `--noproxy '*'`.

---

## 2. Required software

| Software        | Version                                                        | Required?                                       | Verify with                               |
| --------------- | -------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| Node.js         | `>=18` (reference machine: **v22.22.2**; CI matrix: 20 and 22) | **Yes**                                         | `node --version`                          |
| npm             | ships with Node (reference: 10.9.7)                            | **Yes**                                         | `npm --version`                           |
| Git             | any recent                                                     | **Yes** (for cloning Social Analyzer; see §6.3) | `git --version`                           |
| n8n             | **2.29.10**                                                    | Only for the orchestration layer and the web UI | `node node_modules/n8n/bin/n8n --version` |
| Ollama          | any recent                                                     | Optional                                        | `ollama --version`                        |
| Social Analyzer | **2.0.32**                                                     | Optional (see §6.3)                             | `node app.js --version` in its folder     |

The project has no native dependencies and no build step — it is plain
CommonJS Node.

---

## 3. Dependency installation

```bash
cd fame-detector
npm install          # or: npm ci   (uses package-lock.json)
```

`npm install` also runs `prepare`, which installs Husky git hooks:

```json
"prepare": "husky || true"
```

> **Note:** the delivered tree is **not** a git repository, so the Husky hooks
> and the GitHub Actions workflow are inert until you run `git init`. They are
> shipped ready to activate, not silently doing nothing.

Verify:

```bash
npm run lint
npm run format:check
npm test
```

---

## 4. Environment setup

```bash
cp .env.example .env
```

Then open `.env` and fill in the three API keys. `.env` is listed in
`.gitignore` and must never be committed.

A full annotated copy of `.env.example` is in the root of this delivery
package (`DELIVERY/.env.example`); every variable is explained in
[configuration.md](configuration.md).

---

## 5. Environment variables

Minimum set to get a working system:

```ini
PORT=3000
SERPAPI_KEY=your_serpapi_key
NEWS_API_KEY=your_newsapi_key
SOCIALCRAWL_API_KEY=sc_your_socialcrawl_key
SOCIAL_ENABLED=true
OLLAMA_ENABLED=true
```

Optional but recommended:

```ini
# Path to the Social Analyzer clone (see §6.3). Leave blank to skip it.
SOCIAL_ANALYZER_HOME=D:\social-analyzer
# Where n8n's production webhook lives.
N8N_WEBHOOK_URL=http://localhost:5678/webhook/fame-detector
# Wikimedia rate-limits generic agents; put a real contact address here.
USER_AGENT=FameDetector/1.0 (Company Name; contact: ops@company.example)
```

Everything else has a working default. See [configuration.md](configuration.md)
for the complete table.

---

## 6. API credentials

### 6.1 Obtaining the keys

| Service     | Where                                | Notes                                                                                                                         |
| ----------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| SerpAPI     | <https://serpapi.com/manage-api-key> | Free tier is 100 searches/month. One analysis consumes at least one search.                                                   |
| NewsAPI     | <https://newsapi.org/register>       | The free developer tier restricts `/everything` on some plans; if `newsCoverage` always scores 0, check `npm run check:news`. |
| SocialCrawl | <https://socialcrawl.dev> dashboard  | Key format `sc_...`. Roughly 1 credit per profile; metrics are cached 24 h per profile (`SOCIAL_METRICS_TTL_MS`).             |

### 6.2 Where the keys live

**Only** in `.env`. The analyzer reads them through `dotenv` in
`src/config.js`. No key is referenced from `n8n/*.json` — **the two n8n
workflows use no credentials at all**, because they only ever talk to
`http://localhost:3000`.

Verify nothing leaked:

```bash
npm run check:secrets
```

### 6.3 Social Analyzer (optional, improves discovery)

Without it, social handles come from the SerpAPI results the analyzer already
fetches (free, lower confidence). With it, YouTube and X/Twitter are actively
probed.

```bash
git clone https://github.com/qeeqbox/social-analyzer D:\social-analyzer
cd D:\social-analyzer
npm install --force          # --force is required on Windows: the `n` dependency refuses to install on win32
```

Then point the analyzer at it:

```ini
SOCIAL_ANALYZER_HOME=D:\social-analyzer
SOCIAL_ANALYZER_COMMAND=node app.js
```

> **What Social Analyzer can and cannot reach from this network:** Instagram
> (login wall), TikTok (1.4 KB stub) and LinkedIn (HTTP 999) return the same
> interstitial for **every** username, which produces constant-confidence false
> positives. They are deliberately excluded from `SOCIAL_ANALYZER_SITES`
> (default `youtube twitter`). Their handles come from search results and
> Wikidata, and are measured by SocialCrawl, which can read them. Do not add
> them back without re-running the diagnosis in
> `docs/social-discovery-diagnosis.md`.

### 6.4 Ollama (optional)

```bash
ollama pull llama3.1:8b
ollama serve                 # if not already running as a service
```

Verify:

```bash
npm run check:ollama
```

Ollama is **off by default** (`OLLAMA_ENABLED=false`) because on a CPU-only
host it makes a batch ~9x slower without changing any verdict — see
[configuration.md §13](configuration.md#13-ollama-local-llm). Nothing above is
required to run the system.

To use it, set `OLLAMA_ENABLED=true` in `.env`. It is only worth doing if the
model can answer in a few seconds (GPU, or a model much smaller than 8B);
otherwise the calls time out and the run pays the wait for nothing.

---

## 7. n8n setup

### 7.1 Install n8n into a dedicated folder

Do **not** use `npx n8n`. `npx` pulls a second copy into
`%LOCALAPPDATA%\npm-cache\_npx` and you end up with two instances fighting
over the same user folder.

```powershell
mkdir D:\n8n-local
cd D:\n8n-local
npm init -y
npm install n8n@2.29.10
```

Linux/macOS:

```bash
mkdir -p /opt/n8n-local && cd /opt/n8n-local
npm init -y
npm install n8n@2.29.10
```

The launchers expect `node_modules/n8n/bin/n8n` inside the folder. Override
the location with:

| Variable          | Default                               |
| ----------------- | ------------------------------------- |
| `N8N_HOME`        | `D:\n8n-local` (bash: `/d/n8n-local`) |
| `N8N_USER_FOLDER` | `D:\n8n-data`                         |
| `N8N_PORT`        | `5678`                                |

`N8N_USER_FOLDER` holds n8n's SQLite database, config and encryption key.
Back it up (see [maintenance.md](maintenance.md)).

### 7.2 Start n8n

```bash
npm run n8n
```

which runs `scripts/start-n8n.ps1` (or `.sh` on bash). The launchers set
`N8N_SECURE_COOKIE=false` and `NO_PROXY=localhost,127.0.0.1` before starting
n8n — both are required on a proxied machine.

First start creates the owner account at <http://localhost:5678>.

### 7.3 Import the workflows

1. Open <http://localhost:5678>.
2. **Workflows → Add workflow → ⋯ → Import from File**.
3. Import `n8n/fame-detector.json` (single person) and
   `n8n/traveler-workflow.json` (batch).
4. Save each one.

Both are also copied into this package under `DELIVERY/workflows/`.

### 7.4 Activate them — read this before you click Active

> **This is the single most common setup failure.**

Activating from the editor is fine **the first time** for a freshly imported
workflow. It is _not_ fine to use `n8n import:workflow` or
`n8n update:workflow` against a **running** instance: those write straight to
the `workflow_entity` table and bypass n8n's publication service, leaving a
**zombie-active** workflow — the editor shows _Active_, but no webhook is
registered and every call 404s.

The safe path, with **n8n stopped**:

```bash
npm run n8n:publish      # scripts/publish-workflow.ps1 publish
npm run n8n:unpublish    # scripts/publish-workflow.ps1 unpublish
```

`WORKFLOW_ID` overrides which workflow is published (default
`1fc43317-7240-4fdb-b9cb-50aee64206e0`, the Fame Detector). The CLI only
touches the database, so **restart n8n afterwards** — a running instance keeps
serving its stale in-memory webhook registry and will not notice.

### 7.5 The two workflows at a glance

| Workflow             | Webhook path              | Input                                                                                                                  | Output adds                         |
| -------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Fame Detector        | `/webhook/fame-detector`  | `{"name": "..."}` or `{"firstName","lastName"}`                                                                        | `verdict`, `message`, `needsReview` |
| Traveler Batch Check | `/webhook/traveler-check` | `{"travelers": [...]}` (max 25), or `{"names": [...]}`, `{"people": [...]}`, a bare array, or a single `{"name": ...}` | `summary`, `message`                |

Both call `http://localhost:3000` — the URL is hardcoded in the workflow JSON.
n8n blocks `$env` access in node expressions (`N8N_BLOCK_ENV_ACCESS_IN_NODE`
defaults to true), so it cannot be made configurable from inside a node.
**If you run the API on a different host or port, edit the URL in the workflow
before activating it.**

---

## 8. Running the project

### 8.1 All three at once (recommended)

```powershell
npm run start:all
```

This opens Ollama, the analyzer API and n8n — each in its own window — and
then polls `/health` (90 s) and `/healthz` (180 s) until both answer. It
prints a green `ready` line per service, the URLs, and a ready-to-paste curl.

```powershell
npm run start:all:dry      # report what would start, start nothing
```

Re-running it is safe. A port that already has a listener is reported as
`already listening` and left alone; the script never kills a process.

Or invoke the script directly, which also accepts `-NoOllama`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1
powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1 -NoOllama
```

If a service does not answer in time, the script says which window to read
rather than failing silently — each process runs with `-NoExit`, so a startup
error stays visible.

### 8.2 Or start them yourself

Three processes, in this order:

```bash
# 1. Ollama — optional, skip if OLLAMA_ENABLED=false
ollama serve

# 2. The analyzer API
npm start                    # production
npm run dev                  # node --watch, for development

# 3. n8n — optional, only for the workflow layer
npm run n8n
```

Order matters: n8n's workflows call the API, so the API should be listening
before anything POSTs a webhook.

If you start the API by hand in a shell that has `HTTP_PROXY` set, export
`NO_PROXY=localhost,127.0.0.1` first — otherwise every localhost call is sent
to the proxy and times out even though the server is healthy. The launcher
sets this for you.

The analyzer also serves the web UI at `http://localhost:3000/` from
`public/`. `RUN.md` in the project root is a short version of this section.

---

## 9. Verification

Run these in order. Each one narrows the problem if it fails.

### 9.1 Static checks (no network, no credentials)

```bash
npm run verify
```

This runs, in sequence: `lint` → `format:check` → `test` → `check:secrets` →
`check:workflow`. On the reference machine immediately before packaging:
**213 tests passing**, lint clean, formatting clean, **no secrets found across
94 files**, and both workflows valid (`fame-detector.json`: 8 nodes,
7 connected; `traveler-workflow.json`: 6 nodes, 5 connected).

**Why 94 and not 97.** The bundle ships 97 files; the scanner reads 94 of
them. It skips `node_modules/` (and `coverage/`, `dist/`, `build/`), plus
`package-lock.json`, `scripts/check-secrets.js` (it holds patterns, not
credentials), binary assets — here only `public/ram-logo.png` — and `.env`,
which is reported separately as the advisory note below. `result.json` is
skipped too, when present.

Your number will differ, and that is expected. The count tracks whatever sits
in the folder at scan time, so local artefacts move it: creating `.env` does
not change it (skipped), but a log file does. Two real measurements:

| Where                     | Files on disk | Reported |
| ------------------------- | ------------- | -------- |
| Bundle, freshly unzipped  | 97            | 94       |
| Working copy, mid-session | 101           | 96       |

The working copy carries `.env`, `n8n.log`, `server.log` and `result.json` —
none of which ship. A clean-room run that redirects `npm run verify` into
`verify.log` reports 95, because that log exists by the time the scanner runs.
Judge the result by `no secrets detected`, not by matching the number.

If `npm run verify` fails on a clean checkout, stop — do not continue to the
network steps.

### 9.2 The API is up

```bash
curl -s --noproxy '*' http://localhost:3000/health
```

```json
{
  "status": "ok",
  "uptimeSeconds": 42,
  "cache": { "size": 0, "enabled": true },
  "config": {
    "fameThreshold": 60,
    "identityConfidenceThreshold": 0.7,
    "ollamaEnabled": false
  }
}
```

### 9.3 Each external dependency separately

```bash
npm run check:news      # NewsAPI reachable + returns articles
npm run check:ollama    # Ollama reachable + model responds
npm run check:entity    # Wikidata + Wikipedia reachable
```

### 9.4 One known-famous person

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
```

Expect `fame.score` in the high 90s, `classification: "global_fame"`,
`person.wikidataId: "Q10738"`, `decision.action: "FLAG"`. The full response is
in [`../examples/responses/analyze-famous.json`](../examples/responses/analyze-famous.json).

### 9.5 One private individual

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Mildred Thistlewaite"}'
```

Expect `status: "not_found"`, `fame.score: 0`, `decision.action: "PASS"`.

> This is the negative control. If an invented name comes back famous, the
> scoring is mis-calibrated or a source is returning junk — see
> [troubleshooting.md](troubleshooting.md).

### 9.6 The social rescue

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Achraf Sabiri"}'
```

Expect `status: "famous"`, `fame.score` around 77,
`meta.resolution: "social"`, `person.wikidataId: null`. This exercises the
path where encyclopedic sources have nothing but social reach is measurable.
Requires a working SocialCrawl key.

### 9.7 End-to-end through n8n

```bash
curl -s --noproxy '*' -X POST http://localhost:5678/webhook/fame-detector \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
```

Expect `verdict: "FAMOUS"` and
`message: "Dwayne Johnson scored 98/100 (global_fame)"`.

```bash
curl -s --noproxy '*' -X POST http://localhost:5678/webhook/traveler-check \
  -H 'Content-Type: application/json' \
  -d '{"travelers": ["Dwayne Johnson", "Mildred Thistlewaite"]}'
```

Expect
`message: "2 traveler(s) analyzed: 1 famous, 0 not famous, 0 ambiguous, 1 not found, 0 error(s)"`.

### 9.8 The web UI

Open <http://localhost:3000/>. Enter a name, submit, and confirm a verdict
card renders. The UI posts to `/api/check`, which proxies to n8n server-side
(n8n's CORS preflight only advertises `OPTIONS`, so a browser cannot POST to
it directly). Add `?via=api` to bypass n8n when diagnosing.

### 9.9 End-to-end without HTTP

Useful when localhost is proxied or you want to skip Express entirely:

```bash
npm run smoke                                  # 5 built-in names
npm run smoke -- "Ada Lovelace" "The Rock"     # plus your own
```

Prints a table of input / status / resolved name / score / classification /
coverage / degraded sources / verdict / resolution / duration. Exits non-zero
if any name crashed.

### 9.10 Throughput

```bash
npm run benchmark
```

---

## 10. If something fails

See [troubleshooting.md](troubleshooting.md) — it is organised as
_Problem → Possible cause → How to diagnose → Solution_.
