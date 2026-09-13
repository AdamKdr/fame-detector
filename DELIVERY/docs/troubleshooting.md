# Troubleshooting

Every entry is **Problem → Possible cause → How to diagnose → Solution**.
Diagnoses are given in the order they should be tried — the first one is the
most common.

---

## Quick triage

Run these four commands before anything else. They take under a minute and
isolate the problem to one layer.

```bash
curl -s --noproxy '*' http://localhost:3000/health    # is the API up?
npm run check:news                                    # is NewsAPI working?
npm run check:ollama                                  # is Ollama working?
npm run check:entity                                  # are Wikidata/Wikipedia working?
```

| Health | check:news | Most likely problem                                       |
| ------ | ---------- | --------------------------------------------------------- |
| ✅     | ✅         | Application logic or calibration — jump to §11            |
| ✅     | ❌         | Credentials or network — §1, §2, §3                       |
| ❌     | —          | The API is not running, or localhost is proxied — §5, §10 |

> **`--noproxy '*'` is not optional** on a machine with `HTTP_PROXY` set.
> Without it, `curl` sends localhost traffic to the proxy and times out even
> though the server is perfectly healthy. This is the most common false alarm.

---

## 1. Invalid or missing API credentials

### Symptoms

- `fame.degradedSources` contains `news`, `search` or `social`.
- `fame.coverage` well below 1.
- Well-known people score far lower than expected, or come back `not_found`.
- Logs contain `401`, `403`, or `Invalid API key`.

### Possible causes

1. `.env` does not exist (only `.env.example` was copied, or it was never
   renamed).
2. A key is present but wrong, truncated, or has a stray space/quote.
3. The key was revoked or the account was suspended.
4. The variable name does not match (`SERPAPI_KEY`, `NEWS_API_KEY`,
   `SOCIALCRAWL_API_KEY` — note the inconsistent naming).

### Diagnose

```bash
ls -la .env                       # does it exist?
npm run check:news                # isolates NewsAPI
curl -s --noproxy '*' http://localhost:3000/health
```

Then check the specific key without exposing it:

```bash
node -e "require('dotenv').config();
  for (const k of ['SERPAPI_KEY','NEWS_API_KEY','SOCIALCRAWL_API_KEY']) {
    const v = process.env[k];
    console.log(k, v ? `set (${v.length} chars, prefix ${v.slice(0,3)}...)` : 'MISSING');
  }"
```

This prints lengths and prefixes only — never the key itself.

Check `fame.degradedSources` in a real response to confirm which service is
failing.

### Solution

1. `cp .env.example .env` if `.env` is missing.
2. Paste the key again directly from the provider's dashboard. Watch for
   trailing whitespace and for smart quotes if it came through a chat app.
3. Restart the API — `dotenv` is read once at startup.
4. Verify with `npm run check:news` (NewsAPI) or by re-running a known name.

The system **degrades rather than fails**: a missing key zeroes that
component and renormalises the score across what remains. That is why
credential problems look like _scoring_ problems.

---

## 2. External API unavailable

### Symptoms

- Intermittent `fame.degradedSources` entries that come and go.
- Logs contain `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, or 5xx.
- Scores fluctuate for the same name across runs.

### Possible causes

1. Upstream outage (SerpAPI, NewsAPI, SocialCrawl, Wikimedia).
2. DNS or local network problem.
3. **A proxy intercepting outbound HTTPS.**
4. Wikimedia rate-limiting a generic User-Agent.

### Diagnose

Test each host directly:

```bash
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' --max-time 15 https://www.wikidata.org/w/api.php
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' --max-time 15 https://en.wikipedia.org/w/api.php
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' --max-time 15 https://serpapi.com/
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' --max-time 15 https://newsapi.org/
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' --max-time 15 https://www.socialcrawl.dev/
```

Then check the proxy variables:

```bash
env | grep -i proxy
```

`HTTP_PROXY` being set is expected on a corporate network; it only becomes a
problem when it captures localhost (see §5) or when it blocks egress.

### Solution

1. Confirm whether it is an outage — check the provider's status page before
   changing anything.
2. The built-in retry (`HTTP_MAX_RETRIES`, default 3, exponential backoff with
   jitter) already covers 408/425/429/500/502/503/504 and transient socket
   errors. If failures persist past that, it is not transient.
3. Ensure `NO_PROXY=localhost,127.0.0.1` is set for the **n8n** process (the
   launchers do this) and use `--noproxy '*'` for manual curl.
4. For Wikimedia specifically, set a real `USER_AGENT` with a contact address
   in `.env`. Generic agents are aggressively rate-limited.
5. If SocialCrawl is the only failing host, confirm you are on the **`www`**
   host: `SOCIALCRAWL_BASE_URL=https://www.socialcrawl.dev`.
   `api.socialcrawl.dev` returns 525 behind Cloudflare.

---

## 3. Rate limits and quota exhaustion

### Symptoms

- Everything worked, then progressively stopped over hours or days.
- `newsCoverage` or `searchPresence` scores 0 for everyone.
- Logs contain `429` or a quota-exceeded message.

### Possible causes

1. SerpAPI free tier is 100 searches/month — one analysis consumes at least
   one.
2. NewsAPI developer tier restricts `/everything` on some plans.
3. SocialCrawl credits exhausted (~1 credit per profile).
4. A batch job burned the quota in one run.

### Diagnose

```bash
npm run check:news
```

Look at `fame.coverage` across a few runs — a sudden drop to ~0.5 with
`news` and `search` in `degradedSources` points at quota, not at the code.

Check your usage on each provider's dashboard.

### Solution

1. Confirm which quota is exhausted on the provider's dashboard.
2. Enable or extend caching. `CACHE_TTL_MS` defaults to 6 hours; social
   metrics are cached 24 h (`SOCIAL_METRICS_TTL_MS`). Raising these reduces
   consumption at the cost of freshness.
3. Reduce batch sizes or frequency. `BATCH_MAX_ITEMS` and
   `BATCH_CONCURRENCY` bound a single call but not the number of calls.
4. Upgrade the plan, or accept the degradation — the score renormalises, it
   just rests on less evidence and `fame.reliable` will flip to `false` if
   coverage drops below 0.5.

---

## 4. n8n execution failures

### Symptoms

- The n8n **Executions** list shows red entries.
- The webhook returns `{"code":404,...,"not registered"}`.
- The editor shows **Active** but calls 404.
- `Cannot POST /webhook/fame-detector`.

### Possible causes

1. **Zombie-active workflow** — the most common. `import:workflow` or
   `update:workflow` against a _running_ n8n writes straight to
   `workflow_entity` and bypasses the publication service. The editor shows
   Active, but no webhook is registered.
2. The workflow was never published after import.
3. **Two n8n instances on port 5678** — one bound to `[::]`, one to
   `0.0.0.0`. The port-conflict warning leaves the newer instance
   half-started.
4. A stale/swollen SQLite `-wal` file (see §9).

### Diagnose

```bash
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' http://localhost:5678/healthz
curl -s --noproxy '*' -X POST http://localhost:5678/webhook/fame-detector \
  -H 'Content-Type: application/json' -d '{"name": "Dwayne Johnson"}'
```

Then check whether any process is holding the port twice:

```powershell
netstat -ano | findstr 5678
```

Inspect the database (copy it first — see the warning in §9):

```
workflow_entity.active  = 1  but  webhook_entity is empty   →  zombie-active
workflow_entity.active  = 1  and  webhook_entity populated  →  NOT zombie-active
```

### Solution

**Zombie-active:** restart n8n. At startup it re-activates every workflow
flagged active and re-registers its webhooks — this alone usually heals it.

If a clean single-instance restart does not, cycle the publication with n8n
**stopped**:

```bash
npm run n8n:unpublish
npm run n8n:publish
```

Then start n8n. The CLI only touches the database, so a restart afterwards is
mandatory.

**Two instances:** stop n8n, kill **every** n8n PID, confirm
`netstat -ano | findstr 5678` is empty, then start once.

> **Do not diagnose with `workflow_published_version`.** It stays empty even
> on a healthy, activated instance. Publishing is recorded on
> `workflow_entity` (`updatedAt` bump) and `workflow_publish_history`.

---

## 5. Timeouts

### Symptoms

- Requests hang and eventually fail.
- `ETIMEDOUT`, `ECONNABORTED`, or a socket hang-up.
- n8n executions fail at the HTTP Request node.
- **`curl` to a healthy localhost server times out.**

### Possible causes

1. **An inherited `HTTP_PROXY` routing localhost through the proxy.** By far
   the most common cause of "localhost times out".
2. Ollama cold-start on a cold 8B model.
3. Social Analyzer probing many candidates.
4. `N8N_TIMEOUT_MS` (180 s) shorter than the real worst case.
5. The n8n node timeout shorter than the analyzer's worst case.

### Diagnose

```bash
env | grep -i proxy
curl -v --noproxy '*' http://localhost:3000/health      # works
curl -v http://localhost:3000/health                     # hangs → proxy
```

If the first works and the second hangs, it is the proxy.

For slow-but-working requests, read `meta.durationMs` in the response, and
compare against `SOCIAL_ANALYZER_TIMEOUT_MS` × `ceil(BATCH_MAX_ITEMS /
BATCH_CONCURRENCY)` for batches.

### Solution

1. Always pass `--noproxy '*'` to curl, or set
   `NO_PROXY=localhost,127.0.0.1` in the shell. In n8n-bound code, the
   analyzer already uses `axios.create({ proxy: false })` for the n8n hop —
   do not remove it.
2. Keep `SOCIAL_ANALYZER_TIMEOUT_MS` low (default 45 s). The worst-case batch
   time is `ceil(BATCH_MAX_ITEMS / BATCH_CONCURRENCY) × timeout`, which must
   stay under the n8n node timeout in `n8n/traveler-workflow.json`
   (`900000` ms).
3. For Ollama cold starts, raise `OLLAMA_TIMEOUT_MS` (default 90 s) or set
   `OLLAMA_ENABLED=false`, which is already the default.
4. Make sure `N8N_TIMEOUT_MS` exceeds the analyzer's worst case.

> **`host.docker.internal` is not localhost on this machine** — it resolves to
> a public IP. Use `localhost` or `127.0.0.1` explicitly.

---

## 6. Missing dependencies

### Symptoms

- `Error: Cannot find module 'express'` (or `axios`, `dotenv`).
- `node app.js` fails inside the Social Analyzer folder.
- `node node_modules/n8n/bin/n8n` is not found.
- `npm run lint` / `npm test` fail immediately.
- Git hooks silently do nothing.

### Possible causes

1. `npm install` was never run, or was run in the wrong folder.
2. Social Analyzer was cloned but never installed.
3. n8n was installed elsewhere than `N8N_HOME` points to.
4. The tree is not a git repository, so Husky and CI never activated.

### Diagnose

```bash
node --version          # must be >= 18
npm --version
ls node_modules | head
ls node_modules/.bin
git status              # "not a git repository" is expected on delivery
```

### Solution

```bash
npm install
```

For Social Analyzer (inside its own folder):

```bash
cd D:\social-analyzer
npm install --force     # --force is required on Windows: the `n` dependency refuses to install on win32
```

For n8n, install it into the folder `N8N_HOME` points at:

```powershell
cd D:\n8n-local
npm install n8n@2.29.10
```

> **Never install n8n with `npx n8n`.** `npx` pulls a second copy into
> `%LOCALAPPDATA%\npm-cache\_npx`, and you end up with two instances fighting
> over the same user folder.

To activate the git hooks and CI:

```bash
git init
npm install            # re-run so `prepare` installs Husky
```

> **Note:** the delivered tree is **not** a git repository. The Husky hooks
> and `.github/workflows/ci.yml` are shipped ready but inert until
> `git init && npm install`.

---

## 7. Invalid input

### Symptoms

- HTTP **400** with
  `Provide firstName + lastName, or a single name containing both`.
- HTTP **400** `Batch too large: N items, maximum is 25.`
- HTTP **400** `No valid traveler in the batch.`
- HTTP **404** `Unknown route: GET /something`.

### Possible causes

1. A mononym (`Cher`, `Madonna`) — cannot be split into two parts.
2. `name` used where the code expects `firstName`/`lastName` (or vice versa) —
   actually both are accepted, so this is usually a typo in the key.
3. More than `BATCH_MAX_ITEMS` entries.
4. Wrong HTTP method or path.

### Diagnose

Echo back exactly what you sent:

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}' -w '\nHTTP %{http_code}\n'
```

Confirm the `Content-Type: application/json` header is present — without it
`req.body` is empty and the request is rejected as unparseable.

### Solution

| Error              | Fix                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Needs first + last | Supply two tokens. For a mononym there is currently no supported input — **TODO — Requires confirmation:** mononym support would need a code change.   |
| Batch too large    | Split into chunks of ≤ `BATCH_MAX_ITEMS`.                                                                                                              |
| No valid traveler  | Every entry needs a full name with a space, or explicit `firstName` + `lastName`. Invalid entries are reported in `errors` and do not abort the batch. |
| Unknown route      | The routes are `GET /health`, `GET /` (UI), `POST /analyze`, `POST /analyze/batch`, `POST /api/check`.                                                 |

Request bodies are capped at **64 KB** (`express.json({ limit: '64kb' })`).

---

## 8. Ollama / LLM unavailable

### Symptoms

- Logs contain `ECONNREFUSED` to `localhost:11434`.
- Names that used to resolve now come back `ambiguous`.
- Slow responses (tens of seconds) on the first call after a restart.

### Possible causes

1. `ollama serve` is not running.
2. The model was never pulled (`llama3.1:8b`).
3. The model is cold-loading.
4. Ollama is enabled but deliberately unreachable.

### Diagnose

```bash
npm run check:ollama
curl -s --noproxy '*' -o /dev/null -w '%{http_code}\n' http://localhost:11434/api/tags
```

### Solution

```bash
ollama serve
ollama pull llama3.1:8b
```

If you do not want the LLM at all:

```ini
OLLAMA_ENABLED=false
```

The system then resolves deterministically and, below the confidence
threshold, returns `ambiguous` rather than guessing. That is the correct
behaviour — **an `ambiguous` result is not a failure**; it means the tool
refused to attribute a name to one person without enough evidence.

If cold starts are the problem, raise `OLLAMA_TIMEOUT_MS` (default 120 s).

---

## 9. n8n fails to start / no webhooks registered

### Symptoms

- Startup takes minutes instead of ~45 s.
- Logs show `Database ping failed (1..3): Database connection timed out`
  followed by `503 Database is not ready!`.
- n8n still reports _ready on port 5678_, but POSTing a webhook returns
  `Cannot POST /webhook/fame-detector`.

### Cause

A **swollen stale SQLite `-wal` file**. On the reference machine this
presented with a 4.1 MB `-wal` against a 3.1 MB `database.sqlite`.

This is **not** the zombie-active case: `workflow_entity.active=1` **and**
`webhook_entity` is fully populated. Re-publishing will not help.

### Diagnose

Compare file sizes in `N8N_USER_FOLDER\.n8n\`:

```bash
ls -la "D:/n8n-data/.n8n/database.sqlite"*
```

A `-wal` comparable to or larger than the database is the smoking gun,
especially if n8n was repeatedly killed with `Stop-Process -Force`.

### Solution

1. Stop n8n — **gracefully**. `Stop-Process -Force` skips the graceful WAL
   checkpoint, which is how the file grows in the first place.
2. Back up `database.sqlite`, `database.sqlite-wal` and `database.sqlite-shm`.
3. Checkpoint the WAL. n8n ships no `sqlite3` CLI; Python's stdlib works:

```bash
python -c "
import sqlite3
c = sqlite3.connect(r'D:\n8n-data\.n8n\database.sqlite')
c.execute('PRAGMA wal_checkpoint(TRUNCATE)')
c.close()
print('checkpointed')
"
```

4. Start n8n. Startup dropped from ~5 minutes with failures to ~45 s clean.

> **Reading the n8n DB read-only while n8n is stopped is unreliable** — an
> `OPEN_READONLY` connection can silently miss WAL content. Copy
> `database.sqlite` + `-wal` + `-shm` to a scratch directory and open that
> copy `OPEN_READWRITE` instead.

---

## 10. Output failures — no result, or an empty result

### Symptoms

- The UI spinner never resolves.
- An empty `{}` response.
- HTTP 200 with a body that has no `fame` key.
- HTTP 500 with `Failed to analyze this person.`

### Possible causes

1. `fame` is legitimately `null` — the result was `ambiguous`.
2. `fame.score` is legitimately `0` — the result was `not_found`.
3. A proxy swallowing the response.
4. An unhandled exception in the analyzer.

### Diagnose

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}' -w '\nHTTP %{http_code}\n'
```

Compare against `?via=api`, which bypasses n8n:

```bash
curl -s --noproxy '*' -X POST 'http://localhost:3000/api/check?via=api' \
  -H 'Content-Type: application/json' -d '{"name": "Dwayne Johnson"}'
```

If `via=api` works and the default does not, the problem is n8n (§4).

Bypass HTTP entirely:

```bash
npm run smoke
```

### Solution

- `status: "ambiguous"` → `fame` is `null` **by design**. Not a bug. Add a
  distinguishing detail or send it to human review.
- `status: "not_found"` → `fame.score` is `0` **by design**, never computed.
- HTTP 500 → read `details` in the body and the stack in the server log.
- Empty body over a proxy → add `--noproxy '*'`.

If the UI renders nothing at all, hard-refresh the page. Browser code must
not call n8n directly: n8n answers a CORS preflight with
`Access-Control-Allow-Methods: OPTIONS`, so a browser POST is rejected. The
UI posts to `/api/check`, which proxies server-side.

---

## 11. The score looks wrong

Not an error — but the question that gets asked most.

### "A famous person scored low"

1. Check `fame.degradedSources`. A missing key is the usual cause (§1, §3).
2. Check `fame.coverage`. Below 0.5 → `reliable: false`, treat as provisional.
3. Check `fame.lanes`. If `media` is high and `social` is `null`, no social
   profile was found and the social component contributed nothing.

### "An ordinary person scored high"

1. Read `person.canonicalName` and `person.wikidataId`. You are probably
   looking at a **namesake** collision, not a bad score.
2. Read `meta.resolution`. `social` means the verdict rests entirely on
   online reach — real followers, no encyclopedic corroboration.
3. Check `fame.lanes` to see which lane carried it.

### "The same name gives different scores on different days"

Expected. Wikipedia pageviews, news volume, search counts and follower counts
all move. The **structure** is stable; the **values** are not.

### Recalibration

`FAME_THRESHOLD` (60), `CROSS_LANE_BONUS` (0.35) and the whole social curve
are documented in [configuration.md](configuration.md). Tune them against a
labelled set of names, not against one anecdote — `npm run smoke` and
`npm run benchmark` exist for exactly this.

---

## 12. Environment-specific gotchas

Recorded because each one cost real debugging time.

| Gotcha                                                               | Consequence                                                                                                                                              |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HTTP_PROXY` set in the environment                                  | Every localhost call fails. Use `curl --noproxy '*'`, `$env:NO_PROXY`, and `axios.create({ proxy: false })`.                                             |
| `npx n8n`                                                            | Installs a second n8n on C:. Use the `N8N_HOME` install and the launcher scripts.                                                                        |
| `n8n import:workflow` / `update:workflow` against a running instance | Zombie-active workflow: Active in the editor, 404 on the wire.                                                                                           |
| `Stop-Process -Force` on n8n                                         | Skips the graceful WAL checkpoint; the `-wal` file grows until startup breaks.                                                                           |
| Reading the n8n DB read-only while stopped                           | Can silently miss WAL content. Copy the three files first.                                                                                               |
| `workflow_published_version`                                         | Red herring — empty even when healthy.                                                                                                                   |
| `host.docker.internal`                                               | Resolves to a **public IP** here, not localhost.                                                                                                         |
| `/tmp` under Git Bash                                                | Not resolvable by Node. Put scratch files in the project directory.                                                                                      |
| `chmod` on a OneDrive filesystem                                     | Silently a no-op. Do not rely on the executable bit.                                                                                                     |
| Two n8n instances on 5678                                            | The port-conflict warning leaves the newer one half-started.                                                                                             |
| `api.socialcrawl.dev`                                                | 525s behind Cloudflare. Use `www.socialcrawl.dev`.                                                                                                       |
| Social Analyzer `--method find` / `--options`                        | Silently drop detections. Never pass them.                                                                                                               |
| Social Analyzer without `--profiles all`                             | Defaults to `detected`, and app.js deletes the `unknown` and `failed` arrays before printing, so "not found" and "blocked" look identical.               |
| Instagram / TikTok / LinkedIn probes                                 | Every username returns the same interstitial at a constant confidence — pure false positives. They are excluded from `SOCIAL_ANALYZER_SITES` on purpose. |

---

## 13. Escalating

When you report a problem, include:

1. The exact input.
2. The **complete** JSON response (redact nothing — it contains no secrets).
3. `fame.degradedSources`, `fame.coverage`, `fame.lanes`, `meta.resolution`.
4. The relevant server log lines (`LOG_LEVEL=debug` gives more).
5. The n8n execution ID, if the call went through a workflow.
6. `node --version`, `npm --version`, and the n8n version.

That is enough to reproduce almost everything above.
