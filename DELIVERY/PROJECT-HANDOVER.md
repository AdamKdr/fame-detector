# Project Handover — Fame Detector

|                     |                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Project name**    | Fame Detector                                                                                                                                                        |
| **Version**         | 1.0.0                                                                                                                                                                |
| **Package name**    | `fame-detector`                                                                                                                                                      |
| **Handover date**   | 2026-09-02                                                                                                                                                           |
| **Delivery status** | **Code complete and operational.** Deployed and verified on the development machine. Requires company-owned API credentials and a target host before production use. |

---

## 1. Project Information

### Purpose

Fame Detector is a **public-recognition screening service**. Given a person's
name, it returns a 0–100 score, a classification band, a yes/no verdict, and a
full evidence breakdown.

It is designed for **bulk operational screening** — checking names on a travel
manifest or freight booking for public profiles — and for being driven by n8n
so the check can be embedded in a larger workflow.

### What it actually measures

Public **recognition**, not importance, not merit, not risk. The system
deliberately makes no judgement beyond "how widely known is this name".

### Technologies

Node.js ≥ 18 · Express 5 · Axios · n8n 2.29.10 · Wikidata · Wikipedia ·
Wikimedia Pageviews · SerpAPI · NewsAPI · SocialCrawl · Social Analyzer
(optional) · Ollama / llama3.1:8b (optional) · node:test + nock ·
ESLint + Prettier + Husky

**There is no application database.** The service is stateless; n8n keeps its
own SQLite store for workflows and execution history.

---

## 2. Scope

### Delivered

A complete, runnable system: HTTP API, scoring engine, identity resolution,
social discovery, two n8n workflows, a browser UI, a 213-test suite, quality
gates wired into git hooks and CI, and this documentation package.

### Explicitly not delivered

| Not included          | Note                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Production hosting    | No Dockerfile, container manifest, reverse-proxy config or process manager is included.                    |
| Authentication        | The API has **no authentication and no rate limiting**. It is designed for localhost or a trusted network. |
| Persistent storage    | No database, no audit trail beyond logs, no execution history outside n8n.                                 |
| User accounts / RBAC  | Single shared endpoint. No concept of users.                                                               |
| Alerting / monitoring | No metrics endpoint beyond `/health`, no dashboards.                                                       |
| Company API accounts  | All credentials currently belong to the developer. See §5.                                                 |
| Load or soak testing  | Not performed.                                                                                             |
| Penetration testing   | Not performed.                                                                                             |
| Licence               | No `LICENSE` file exists. `TODO — Requires confirmation.`                                                  |

---

## 3. Delivered Components

| Component                       | Location                                       | Status                            |
| ------------------------------- | ---------------------------------------------- | --------------------------------- |
| **HTTP API** (Express)          | `api/server.js` (769 lines)                    | Complete                          |
| **Scoring engine**              | `src/scoring/`                                 | Complete                          |
| **Identity resolution**         | `services/entityResolver.js`                   | Complete                          |
| **Social discovery**            | `services/socialAnalyzer.js` (884 lines)       | Complete                          |
| **Social metrics**              | `services/socialMetrics.js`                    | Complete                          |
| **Data-source clients**         | `services/{wikidata,wikipedia,search,news}.js` | Complete                          |
| **LLM integration**             | `services/ollama.js`                           | Complete, optional                |
| **In-process cache**            | `services/cache.js`                            | Complete                          |
| **HTTP reliability layer**      | `utils/http.js`                                | Complete                          |
| **n8n workflow — single check** | `workflows/fame-detector.json` (8 nodes)       | Complete, export-ready            |
| **n8n workflow — batch check**  | `workflows/traveler-workflow.json` (6 nodes)   | Complete, export-ready            |
| **Browser UI**                  | `public/`                                      | Complete                          |
| **Unit + contract tests**       | `tests/` — 16 files, 213 tests                 | Complete, passing                 |
| **Secret scanner**              | `scripts/check-secrets.js`                     | Complete                          |
| **Workflow validator**          | `scripts/validate-workflow.js`                 | Complete                          |
| **One-command stack launcher**  | `scripts/start-all.ps1` (`npm run start:all`)  | Complete                          |
| **Run guide**                   | `RUN.md`                                       | Complete                          |
| **CI pipeline**                 | `.github/workflows/ci.yml`                     | Complete                          |
| **Git hooks**                   | `.husky/`                                      | Complete (inert until `git init`) |
| **Configuration template**      | `.env.example`                                 | Complete                          |
| **Documentation**               | this package                                   | Complete                          |

### API surface

| Method | Path             | Purpose                                                  |
| ------ | ---------------- | -------------------------------------------------------- |
| `GET`  | `/health`        | Liveness, uptime, cache stats, key thresholds            |
| `POST` | `/analyze`       | Analyse one person                                       |
| `POST` | `/analyze/batch` | Analyse up to 25 people, bounded concurrency             |
| `POST` | `/api/check`     | Browser-facing proxy; `?via=n8n` (default) or `?via=api` |
| `GET`  | `/`              | Serves the browser UI                                    |

### n8n webhook endpoints

| Webhook                        | Workflow             | Payload                                                                  |
| ------------------------------ | -------------------- | ------------------------------------------------------------------------ |
| `POST /webhook/fame-detector`  | Fame Detector        | `{ "name": "Full Name" }` or `{ "firstName": "...", "lastName": "..." }` |
| `POST /webhook/traveler-check` | Traveler Batch Check | `{ "travelers": ["A B", { "firstName": "A", "lastName": "B" }] }`        |

---

## 4. Dependencies

### Runtime dependencies (3)

| Package   | Version | Purpose                          |
| --------- | ------- | -------------------------------- |
| `axios`   | ^1.20.0 | All outbound HTTP                |
| `dotenv`  | ^17.4.2 | Loads `.env`                     |
| `express` | ^5.2.1  | HTTP server, static file serving |

### Development dependencies (7)

| Package           | Version  | Purpose                  |
| ----------------- | -------- | ------------------------ |
| `eslint`          | ^9.39.5  | Linting                  |
| `eslint-plugin-n` | ^18.3.0  | Node-specific lint rules |
| `globals`         | ^17.11.0 | Lint globals             |
| `husky`           | ^9.1.7   | Git hooks                |
| `lint-staged`     | ^16.4.0  | Staged-file checks       |
| `nock`            | ^14.0.17 | HTTP mocking in tests    |
| `prettier`        | ^3.9.6   | Formatting               |

### External services

SerpAPI · NewsAPI · SocialCrawl · Wikidata Action API · English Wikipedia
Action API · Wikimedia Pageviews API

### Optional local components

- **n8n 2.29.10** — required only for the workflow layer. The API stands alone.
- **Social Analyzer 2.0.32** — OSINT username verification. One of three
  discovery sources; the other two work without it.
- **Ollama with `llama3.1:8b`** — LLM disambiguation. Without it, ambiguous
  names fall back to the most notable Wikidata candidate, clearly labelled.

---

## 5. Required Accounts & API Credentials

> **Important.** All credentials in the developer's working copy are
> **personal developer accounts**. They are supplied so the company can verify
> the system immediately, and they **must be replaced with company-owned
> accounts before any production use**. Every key below should be owned,
> billed and rotatable by the company.

| Service                              | Purpose                                                                                       | Required              | Credential needed                                           | Who should own it      |
| ------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------- | ---------------------- |
| **SerpAPI**                          | Google result counts, Knowledge Graph panel, organic links (used for social-handle discovery) | **Yes** (in practice) | API key                                                     | **Company**            |
| **NewsAPI**                          | Recent news article volume                                                                    | Recommended           | API key                                                     | **Company**            |
| **SocialCrawl**                      | Social follower counts and verification                                                       | Recommended           | API key (`sc_…`)                                            | **Company**            |
| **Wikidata / Wikipedia / Wikimedia** | Entity search, notability, article traffic                                                    | No account            | None — but a descriptive `User-Agent` is required by policy | n/a                    |
| **Ollama**                           | Local LLM disambiguation                                                                      | No                    | None (local install)                                        | Company infrastructure |
| **Social Analyzer**                  | OSINT username verification                                                                   | No                    | None (local checkout)                                       | Company infrastructure |
| **n8n**                              | Workflow orchestration                                                                        | No                    | n8n instance owner account (if using n8n Cloud)             | **Company**            |

### Why SerpAPI is effectively mandatory

The SerpAPI response feeds **three** things: the search-presence score (10),
the Knowledge Graph score (5), and — critically — the **public-presence gate**.
Without it, the gate can reach at most 40 of its 30-point threshold from
Wikidata alone, and only for people who have a Wikidata entry. Most names will
return `not_found`. The system degrades correctly; it just cannot answer the
question.

### Credential inventory in the developer's working copy

An audit of the delivered environment found **three live API keys** in the
developer's `.env`:

| File   | Keys present                  | Tracked by git?                                                                     |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------- |
| `.env` | SerpAPI, NewsAPI, SocialCrawl | **No** — `.gitignore` covers `.env`, and the tree is not currently a git repository |

**No credential values appear anywhere in the source code, the n8n workflow
JSON, the tests, the documentation, or the logs.** The automated scanner
(`npm run check:secrets`) reports the tree as clean across 94 files.

> **Also:** an older archive, `fame-detector.rar`, was found on the developer's
> Desktop during packaging. It contains a copy of `.env` and pre-dates all
> delivery work. It is **not** part of this delivery. Delete it, and treat any
> key it held as compromised if that archive ever left the machine.

**Required action:** treat these three keys as compromised — they have lived in
a cloud-synced folder. Rotate all three and provision company-owned
replacements. See [`docs/security.md`](docs/security.md).

---

## 6. Deployment Procedure

The system is two processes on one host. The API is authoritative; n8n is an
optional orchestration layer on top.

### 6.1 Provision the host

- Node.js ≥ 18 (20 or 22 recommended — CI covers both).
- Outbound HTTPS to SerpAPI, NewsAPI, SocialCrawl, Wikidata, Wikipedia and
  Wikimedia.
- If the host sits behind an HTTP proxy, see §6.6 — there is a known failure
  mode.

### 6.2 Install

```bash
git clone <company-repo-url> fame-detector
cd fame-detector
npm ci            # or `npm install` if no lockfile is committed
```

### 6.3 Configure

```bash
cp .env.example .env
```

Edit `.env`. The minimum for a functioning system:

```env
PORT=3000
SERPAPI_KEY=<company key>
NEWS_API_KEY=<company key>
SOCIALCRAWL_API_KEY=<company key>
USER_AGENT=FameDetector/1.0 (company-name; contact: ops@company.example)
```

> **Set `USER_AGENT`.** The default contains a placeholder address. Wikimedia
> rate-limits or blocks generic agents, and their policy requires a real
> contact.

See [`docs/configuration.md`](docs/configuration.md) for every variable.

### 6.4 Initialise git (the hooks are currently inert)

The delivered tree is **not** a git repository, so the Husky hooks and the CI
workflow are not active. To enable them:

```bash
git init
git add .
git commit -m "Initial import"
npm install          # runs `prepare`, which installs Husky
```

### 6.5 Start the API

The whole stack comes up with one command:

```powershell
npm run start:all          # Ollama + API + n8n, each in its own window
npm run start:all:dry      # report what would start, start nothing
```

It polls `/health` and `/healthz` until both answer, then prints the URLs. A
port already in use is reported and skipped, never killed, so it is safe to
re-run. To start only the API:

```bash
npm start           # production
npm run dev         # auto-restart on file change
```

Full detail in [`docs/setup.md` §8](docs/setup.md#8-running-the-project); the
short version is `RUN.md` in the project root.

Verify:

```bash
curl http://localhost:3000/health
```

### 6.6 If the host has an HTTP proxy

Two places bypass localhost traffic, and both matter:

- The API's n8n client is created with `axios.create({ proxy: false })`, so an
  inherited `HTTP_PROXY` cannot hijack the hop to n8n.
- The n8n launchers (`scripts/start-n8n.sh` / `.ps1`) export
  `NO_PROXY=localhost,127.0.0.1` for the same reason.

If you add new outbound calls, follow the same pattern.

### 6.7 Reverse proxy (recommended for anything beyond localhost)

The API has no authentication. If it must be reachable beyond the host, put it
behind a reverse proxy that terminates TLS and enforces access control.
`TODO — Requires confirmation:` the company's chosen proxy, auth mechanism and
network zone.

---

## 7. n8n Configuration

### 7.1 How to import

1. Open the n8n editor.
2. **Workflows** → **Add workflow** → **⋯** → **Import from File**.
3. Select `workflows/fame-detector.json`. Repeat for
   `workflows/traveler-workflow.json`.
4. Save each workflow.

Validate before importing (catches malformed JSON, dangling connections and
unreachable nodes):

```bash
npm run check:workflow
```

Expected output:

```
  fame-detector.json valid (8 nodes, 7 connected)
  traveler-workflow.json valid (6 nodes, 5 connected)
```

### 7.2 Credentials

**Neither workflow uses any n8n credential.** Both call the local Fame
Detector API over plain HTTP with no authentication, because the API is
designed to run on the same host. There is nothing to create in
**Credentials**.

### 7.3 Nodes and what they use

**Fame Detector** (`fame-detector.json`) — 8 nodes:

| Node               | Type                     | Role                                                                                   |
| ------------------ | ------------------------ | -------------------------------------------------------------------------------------- |
| Webhook            | `n8n-nodes-base.webhook` | `POST`, path `fame-detector`, responds via the Respond node                            |
| Parse Name         | Code                     | Accepts `{name}` or `{firstName,lastName}`; throws a clear error if neither works      |
| Analyze Person     | HTTP Request             | `POST http://localhost:3000/analyze`, 300 s timeout, `neverError: true`, retries twice |
| Is Famous?         | IF                       | Branches on `decision.isFamous`                                                        |
| Build Famous Alert | Set                      | Adds `verdict: FAMOUS`, a human `message`, and `needsReview`                           |
| Build Pass Result  | Set                      | Adds `verdict` of `NOT_FAMOUS` / `AMBIGUOUS` / `NOT_FOUND` and `needsReview`           |
| API Error          | Set                      | Error branch: adds `verdict: ERROR` and the requested name                             |
| Respond            | Respond to Webhook       | Returns the JSON body                                                                  |

**Traveler Batch Check** (`traveler-workflow.json`) — 6 nodes: Webhook
(`traveler-check`) → Parse Batch → Analyze Batch
(`POST http://localhost:3000/analyze/batch`, 900 s timeout, retries twice) →
Build Batch Summary or API Error → Respond.

### 7.4 Settings that must be changed

| Setting     | Where                                                       | Change to                                                                 |
| ----------- | ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| **API URL** | `Analyze Person` node, `url` field                          | Change `http://localhost:3000/analyze` if the API is not on the same host |
| **API URL** | `Analyze Batch` node, `url` field                           | Change `http://localhost:3000/analyze/batch` likewise                     |
| Batch limit | `Parse Batch` Code node, hardcoded `25`                     | Must stay ≤ the API's `BATCH_MAX_ITEMS`                                   |
| Timeouts    | `Analyze Person` (300 000 ms), `Analyze Batch` (900 000 ms) | Raise only if `SOCIAL_ANALYZER_TIMEOUT_MS` is raised too — see below      |

> **Do not** make the API URL configurable with
> `={{ $env.FAME_API_URL || '...' }}`. n8n blocks `$env` inside node
> expressions by default (`N8N_BLOCK_ENV_ACCESS_IN_NODE` defaults to `true`),
> so the node fails with _"access to env vars denied"_. Turning that flag off
> weakens every workflow on the instance to make one URL configurable. Edit
> the field.
>
> **Do not** assume `host.docker.internal` resolves to your machine. Without
> Docker installed it can be answered by a DNS wildcard and point somewhere
> public. Use the host's real LAN IP.

### 7.5 Environment variables on the n8n side

n8n needs no Fame Detector environment variables. It only needs its own:

| Variable                | Value                 | Note                                       |
| ----------------------- | --------------------- | ------------------------------------------ |
| `N8N_USER_FOLDER`       | e.g. `D:\n8n-data`    | Where n8n stores its SQLite database       |
| `N8N_PORT`              | `5678`                |                                            |
| `N8N_SECURE_COOKIE`     | `false`               | For plain-HTTP local access                |
| `NO_PROXY` / `no_proxy` | `localhost,127.0.0.1` | Stops a proxy hijacking the hop to the API |

The API, not n8n, holds every third-party key. `N8N_WEBHOOK_URL` and
`N8N_TIMEOUT_MS` are API-side variables that tell it where n8n is.

### 7.6 Activating the workflow

**In the editor:** open the workflow and toggle **Active**.

**Via the CLI** (the path used in this project, because it avoids a known
pitfall):

```powershell
npm run n8n:publish      # activate
npm run n8n:unpublish    # deactivate
```

> **Why not `import:workflow --active=true`?** The n8n CLI writes only to the
> database. Importing into a _running_ instance bypasses the publication
> service and can leave a **zombie-active** workflow: the editor shows Active,
> `workflow_entity.active=1`, but no webhook is registered and every call
> returns 404 `{"code":404,...,"not registered"}`. A clean restart heals it,
> because n8n re-registers webhooks for active workflows at startup. Stop n8n
> before using the CLI, and use `publish:workflow` / `unpublish:workflow`
> rather than `import:workflow` / `update:workflow`.

### 7.7 Test execution

**In the editor:** open the workflow, click **Execute Workflow**, then POST to
the test URL.

**Against the production URL:**

```bash
curl -X POST http://localhost:5678/webhook/fame-detector \
  -H 'Content-Type: application/json' \
  -d '{"firstName": "Dwayne", "lastName": "Johnson"}'
```

Expected (values will drift as external data changes):

```json
{
  "verdict": "FAMOUS",
  "message": "Dwayne Johnson scored 98/100 (global_fame)",
  "needsReview": false,
  "status": "famous"
}
```

Batch:

```bash
curl -X POST http://localhost:5678/webhook/traveler-check \
  -H 'Content-Type: application/json' \
  -d '{"travelers": ["Dwayne Johnson", "Ada Lovelace"]}'
```

---

## 8. Verification

Run these in order. Steps 1–4 need no third-party credentials.

### Step 1 — Quality gates

```bash
npm run verify
```

Expected: lint clean, format clean, **213 tests passing**, no secrets detected,
both workflow files valid.

### Step 2 — Liveness

```bash
curl http://localhost:3000/health
```

### Step 3 — Webhook registration (n8n path only)

```bash
curl -X POST http://localhost:5678/webhook/fame-detector \
  -H 'Content-Type: application/json' -d '{"name": "Dwayne Johnson"}'
```

A `404 {"code":404,...,"not registered"}` while the editor shows Active means
the workflow is zombie-active — restart n8n (§7.6).

### Step 4 — Known-good analyses

Against a fully configured system, the following were observed on
2026-09-02. **Use them as directional checks, not exact assertions** — the
inputs are live external data and every number moves.

| Name                    | Score | Classification  | Resolution      |
| ----------------------- | ----- | --------------- | --------------- |
| Dwayne Johnson          | 98    | `global_fame`   | `deterministic` |
| Cristiano Ronaldo       | 99    | `global_fame`   | `deterministic` |
| Barack Obama            | 100   | `global_fame`   | `deterministic` |
| Albert Einstein         | 86    | `highly_famous` | `deterministic` |
| An obscure private name | 0     | `unknown`       | `gate`          |

### Step 5 — Bulk path

```bash
curl -X POST http://localhost:3000/analyze/batch \
  -H 'Content-Type: application/json' \
  -d '{"travelers": ["Dwayne Johnson", "Ada Lovelace"]}'
```

Check `summary.analyzed` equals the input count and `summary.errors` is small.

### Step 6 — Degradation

Unset `NEWS_API_KEY`, restart, re-run a known name. `fame.degradedSources`
must contain `newsCoverage`, coverage must fall below 1, and the request must
still succeed. This is the single most important behaviour to confirm — it is
what stops a dead API from silently lowering everyone's score.

### Step 7 — Browser UI

Open `http://localhost:3000`. The status pill should read connected; a search
should render a result card. Toggle the route to **API** and repeat — if the
n8n route fails and the API route works, the fault is in n8n.

---

## 9. Known Limitations

Limitations observed in the delivered code and during verification.

### Functional

1. **The encyclopedic gate is blind to social media.** It counts only
   Wikidata, Wikipedia and Knowledge Graph evidence. A social-only public
   figure scores at most 10 against a threshold of 30 and would be rejected —
   which is why a **social rescue** path exists: when the gate is about to
   reject, discovery runs anyway and the case is reopened if the top account
   has ≥ 25 000 followers or any verified account. This works, but it is a
   mitigation layered on a gate that was not designed for it.

2. **A social rescue is a name-to-profile match, not an identity.**
   `resolution: "social"` means no Wikidata Q-id was found. Confidence is set
   to 0.7 rather than claimed as certain. For a distinctive name this is
   strong; for a common one it could match the wrong person's large account.

3. **Instagram, TikTok and LinkedIn cannot be scraped from an anonymous
   server.** Measured 2026-08-31: Instagram returns the same login wall for
   every username, TikTok a 1.4 KB stub, LinkedIn HTTP 999 + reCAPTCHA. Their
   "detections" carry no information. Handles for these platforms come only
   from Wikidata claims or search results, and metrics only from SocialCrawl.

4. **Wikidata social coverage is uneven.** Measured on 16 well-known entities:
   11 carried at least one social property. Living celebrities are well
   covered; **historical figures carry none at all.**

5. **Accounts for deceased people are not filtered.** A YouTube channel found
   for someone who died in 1955 is a tribute page. The signal exists —
   `socialDiagnostics.wikidata.deceased`, from Wikidata `P570` — but is
   surfaced for the operator and never acted on. Acting on it is a product
   decision the company should make.

6. **English-language bias.** Wikipedia search is English-only, NewsAPI is
   queried with `language=en`, and Wikidata labels are requested in English.
   Public figures with a strong Arabic, French or Spanish footprint and a thin
   English presence will score low.

7. **SerpAPI free tier is 100 searches/month**, and each analysis issues 1–2.
   The 6-hour cache helps; a 25-name batch still costs materially.

8. **NewsAPI's free plan caps `totalResults` at 100** and blocks `/everything`
   on some plans. The response flags this via `evidence.news.capped`.

9. **Google result counts are inflated.** Search presence is capped at 10
   points deliberately, and can never clear the public-presence gate alone.

10. **Cache is per-process and in-memory.** A restart clears it; there is no
    Redis and no shared cache across instances.

### Non-functional

11. **No authentication or rate limiting** on any endpoint.
12. **No horizontal scaling story.** The in-process cache means two instances
    each pay for their own external calls.
13. **No load or soak testing** has been performed.
14. **The tree is not a git repository**, so git hooks and CI are inert until
    `git init` (§6.4).
15. **n8n startup is sensitive to a stale SQLite WAL.** A swollen `-wal` file
    has been observed to block webhook registration at startup while n8n still
    reports "ready". See [`docs/troubleshooting.md`](docs/troubleshooting.md).

---

## 10. Future Improvements

Ordered by the value they would deliver relative to the work involved. Each is
grounded in something visible in the current code.

**High value, contained**

1. **Reverse the encyclopedic gate's blind spot properly.** Make social
   evidence a first-class input to `assessPublicPresence()` rather than a
   rescue bolted on afterwards. The rescue works; the design would be cleaner
   if the gate simply knew about social from the start.

2. **Act on the `deceased` flag.** Discount or flag accounts discovered for
   someone with a Wikidata date of death. The data is already fetched and
   surfaced; only the policy is missing.

3. **Add authentication and rate limiting.** An API-key middleware and a
   per-key request budget would make the service safe to expose beyond
   localhost. This is the largest gap between the current state and a
   production deployment.

4. **Persist results.** An append-only store of analyses would give an audit
   trail, enable trend detection, and make the cache survive restarts.

**Medium value**

5. **Multi-language evidence.** Query Wikipedia and news in more than English,
   and request Wikidata labels in several languages. Directly addresses
   limitation 6.

6. **Replace the in-process cache with Redis.** Removes limitation 10 and
   makes horizontal scaling viable.

7. **A `/metrics` endpoint.** Request counts, per-source failure rates,
   coverage distribution, latency percentiles. Right now the only health
   signal is `/health`.

8. **Structured logging.** The logger writes human-readable lines to stdout.
   JSON-formatted logs with a correlation ID per request would make a bulk run
   far easier to debug.

9. **Widen social discovery.** The OSINT tool's detection signatures are stale
   (its repository's last commit predates several platform changes). Either
   contribute updates upstream, or lean harder on Wikidata and first-party
   platform APIs.

**Lower priority**

10. **Containerise.** A `Dockerfile` and `compose` file would make deployment
    reproducible. Not currently present.
11. **Calibrate the score against a labelled dataset.** The thresholds are
    reasoned, not fitted. A few hundred hand-labelled names would let the
    weights and thresholds be tuned empirically.
12. **Cost controls.** A per-run external-call budget would make overruns
    visible before the SerpAPI bill arrives.

---

## 11. Security / Credentials

Full detail in [`docs/security.md`](docs/security.md). Summary of the audit
performed for this handover:

| Finding                                                                       | Severity | Action                                                                                           |
| ----------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| Three live API keys (SerpAPI, NewsAPI, SocialCrawl) in the developer's `.env` | **High** | Rotate all three; provision company-owned accounts. Git-ignored, but the folder is cloud-synced. |
| No authentication on the API                                                  | **High** | Keep on localhost or place behind an authenticating reverse proxy.                               |
| Default `USER_AGENT` contains a placeholder contact                           | Medium   | Set a real contact address. Wikimedia policy requires it; blocks are possible otherwise.         |
| No credentials in source, workflows, tests, docs or logs                      | —        | Confirmed clean by `npm run check:secrets` across 94 files.                                      |
| n8n workflows contain no credential references                                | —        | Confirmed by inspection of both workflow files.                                                  |

No credential value appears anywhere in this delivery package.

---

## 12. Final Deployment Checklist

```
PREPARATION
[x] Source code delivered
[x] n8n workflows exported and validated
[x] Dependencies documented (3 runtime, 7 dev)
[x] Environment variables documented (.env.example)
[x] Required APIs identified
[x] Test suite passing (213 tests)
[x] Secret scan clean across tracked files

CREDENTIALS
[ ] Company SerpAPI account created
[ ] Company NewsAPI account created
[ ] Company SocialCrawl account created
[ ] Developer keys rotated / revoked
[ ] Keys written to company .env (never committed)
[ ] n8n credentials configured  — NONE REQUIRED (workflows use no credentials)

DEPLOYMENT
[ ] Host provisioned (Node >= 18, outbound HTTPS)
[ ] Dependencies installed (npm ci)
[ ] .env created from .env.example
[ ] USER_AGENT set to a real contact address
[ ] n8n installed (if using the workflow layer)
[ ] Workflows imported
[ ] Workflow API URLs updated if not co-located
[ ] Workflows activated
[ ] API started under a process manager   — TODO: no supervisor config supplied

VALIDATION
[ ] GET /health returns ok
[ ] Single analysis returns a sane result
[ ] Webhook POST returns verdict FAMOUS for a known name
[ ] Batch endpoint returns expected summary
[ ] Degradation verified (unset a key, confirm renormalisation)
[ ] Browser UI reachable and functional
[ ] Company confirms expected behaviour

HARDENING (before production)
[ ] Authentication added or reverse proxy configured
[ ] Rate limiting configured
[ ] Log retention and rotation agreed
[ ] n8n database backup scheduled
[ ] Key rotation owners and cadence assigned
```

---

## 13. Final Deployment Readiness Summary

### Current status

**Code complete and operational.** The system is running on the development
machine and has been verified end to end: 213 tests pass, the secret scan is
clean, both n8n workflows validate, and live analyses return sensible results
for globally famous, moderately famous and unknown individuals.

The gap is not in the software. It is in **credentials, hosting and
hardening** — all of which belong to the company.

### Company-provided requirements

| Requirement                     | Notes                                                                 |
| ------------------------------- | --------------------------------------------------------------------- |
| A host                          | Node ≥ 18, outbound HTTPS. Co-located with n8n, or reachable from it. |
| Three API accounts              | SerpAPI, NewsAPI, SocialCrawl — company-owned and billed              |
| A `User-Agent` contact address  | Required by Wikimedia policy                                          |
| A process manager               | None supplied. `TODO — Requires confirmation.`                        |
| A reverse proxy with auth       | Required if the API is reachable beyond localhost                     |
| Licence terms                   | No `LICENSE` file exists. `TODO — Requires confirmation.`             |
| Decision on `deceased` handling | Policy choice, see limitation 5                                       |

### Credentials required

| Credential      | Required                    | Owner today | Should be   |
| --------------- | --------------------------- | ----------- | ----------- |
| SerpAPI key     | Yes (in practice)           | Developer   | **Company** |
| NewsAPI key     | Recommended                 | Developer   | **Company** |
| SocialCrawl key | Recommended                 | Developer   | **Company** |
| n8n instance    | Only for the workflow layer | Developer   | **Company** |

### Deployment steps remaining

1. Provision the host and install Node ≥ 18.
2. Create the three company API accounts; **rotate the developer keys**.
3. `npm ci`, then create `.env` from `.env.example` with company keys and a
   real `USER_AGENT`.
4. `git init` to activate the Husky hooks and CI.
5. Install n8n if the workflow layer is wanted; import and activate both
   workflows; update the API URLs if not co-located.
6. Start the API under a process manager.
7. Run the §8 verification sequence.
8. Harden: authentication, rate limiting, log rotation, n8n database backup.

### Known limitations the company should read first

- The API has **no authentication**. Do not expose it directly.
- The encyclopedic gate is English-biased and blind to social-only fame; the
  social rescue mitigates the latter but is a name-to-profile match, not a
  confirmed identity.
- Instagram, TikTok and LinkedIn cannot be scraped directly; their coverage
  depends entirely on Wikidata claims and search results.
- Accounts found for deceased people are not filtered.
- SerpAPI's free tier (100 searches/month) will not sustain bulk screening.
- The score is calibrated by reasoning, not fitted to a labelled dataset.

### Recommended next steps

**Immediately after handover**

1. Rotate all three developer keys and provision company accounts.
2. Stand up a development instance and run the §8 verification sequence with
   company credentials.
3. Decide the hosting and process-supervision approach.

**Before any production traffic**

4. Add authentication and rate limiting, or place the API behind an
   authenticating reverse proxy.
5. Decide the policy for `deceased`, and for how `resolution: "social"`
   results should be handled operationally.
6. Agree log retention and schedule n8n database backups.

**First improvement cycle**

7. Implement structured logging and a `/metrics` endpoint — without them,
   diagnosing a bulk run means reading stdout.
8. Make social evidence a first-class input to the public-presence gate.
9. Assess the English-language bias against the company's real name
   population, and add languages if the gap is material.

---

_No API key, token, password or secret is reproduced anywhere in this
document. Items that could not be determined from the delivered source are
marked `TODO — Requires confirmation.`_
