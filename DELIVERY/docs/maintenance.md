# Maintenance

Routine operational tasks. For break/fix work see
[troubleshooting.md](troubleshooting.md); for credentials see
[security.md](security.md).

---

## 0. Maintenance calendar

| Frequency          | Task                                                                           | Section |
| ------------------ | ------------------------------------------------------------------------------ | ------- |
| Weekly             | Check API quota usage; review `fame.coverage` trends; glance at n8n executions | §4, §5  |
| Monthly            | `npm outdated` / `npm audit`; prune n8n executions; rotate logs                | §1, §5  |
| Quarterly          | Rotate all three API keys; verify backups restore; test the WAL checkpoint     | §3, §8  |
| On provider notice | Re-verify SocialCrawl endpoints against `/v1/openapi.json`                     | §9      |
| Annually           | Re-run the social-discovery diagnosis                                          | §9      |

---

## 1. Dependency updates

### 1.1 Runtime dependencies

Only three, plus seven dev dependencies. Check and update:

```bash
npm outdated          # what is behind
npm audit             # known vulnerabilities
npm update            # patch + minor, respects semver ranges
```

For a major bump (e.g. Express 5 → 6):

```bash
npm install express@latest
npm run verify        # lint + format + 213 tests + secrets + workflow
npm run smoke         # end-to-end against live APIs
```

**Never run `npm install` in a deployment.** Use `npm ci` so you get exactly
the tree in the committed `package-lock.json`.

### 1.2 Node.js

`engines: >=18`. CI tests on **20 and 22**; the reference machine runs
**v22.22.2**.

When upgrading Node, run CI on the new version **before** upgrading
production. The CI matrix (`fail-fast: false`) exists so a version-specific
failure is visible rather than hidden.

### 1.3 n8n

Pinned to **2.29.10**.

```powershell
cd $env:N8N_HOME          # default D:\n8n-local
npm install n8n@<new-version>
```

Then:

1. **Stop n8n.**
2. **Back up `N8N_USER_FOLDER`** (default `D:\n8n-data`) — the whole folder.
   n8n migrations are one-way; a bad upgrade with no backup is
   unrecoverable.
3. Start n8n and watch the log for migration messages.
4. Re-verify both webhooks (§7.4).

> **n8n CLI commands only touch the database.** After any CLI operation,
> restart n8n or the webhook will not register.

> **Do not use `npx n8n`.** It installs a second copy into
> `%LOCALAPPDATA%\npm-cache\_npx` and you end up with two instances fighting
> over the same user folder.

### 1.4 Social Analyzer

Cloned at `D:\social-analyzer`, pinned at **v2.0.32**.

```bash
cd D:\social-analyzer
git pull
npm install --force     # --force is required on Windows: `n` refuses to install on win32
```

⚠️ **Upstream detection rules go stale.** This is not hypothetical: at
v2.0.32 the repo's last commit was 2026-01-12, Instagram's positive
detection rule is `og:title` — which its login wall also emits, so it matches
_every_ username at a constant 33.33% — and LinkedIn has **no** positive rule
at all.

**After any update, re-run the diagnosis** in
`docs/social-discovery-diagnosis.md` before trusting the new version. A
silent regression here does not fail tests; it just quietly stops finding
accounts.

---

## 2. Workflow updates

The two workflows under `n8n/` are **shipped artefacts, not documentation**.

### 2.1 Editing a workflow

1. Edit in the n8n editor and test there.
2. **Export it back to `n8n/*.json`** (⋯ → Download) and commit it. The
   editor is not the source of truth — the JSON file is.
3. Run the validator:

```bash
npm run check:workflow
```

It checks: valid JSON, unique node names, exactly one webhook trigger, at
least one Respond node, connections pointing at real nodes, **reachability
from the trigger**, no dead-end nodes, and that Code node JavaScript parses
(wrapped the way n8n wraps it, so a top-level `return` is legal).

4. Run `npm run verify` — `tests/workflow.test.js` covers the validator's
   negative cases, and CI runs the check on every push.

### 2.2 Activating a changed workflow

> **The zombie-active trap.** `n8n import:workflow` and
> `n8n update:workflow` against a **running** instance write straight to
> `workflow_entity` and bypass the publication service. The editor shows
> _Active_, but no webhook is registered and every call 404s.

The safe procedure, **with n8n stopped**:

```bash
npm run n8n:unpublish
npm run n8n:publish
# then start n8n
```

`WORKFLOW_ID` selects which workflow (default
`1fc43317-7240-4fdb-b9cb-50aee64206e0`, the Fame Detector).

Because the CLI only touches the database, **restart n8n afterwards** or the
running instance keeps serving its stale in-memory webhook registry.

### 2.3 If the API moves hosts

The URL `http://localhost:3000` is **hardcoded** in both workflow JSON files.
n8n blocks `$env` access inside node expressions
(`N8N_BLOCK_ENV_ACCESS_IN_NODE` defaults to `true`), so it cannot be made
configurable from within a node. Edit the JSON directly:

- `n8n/fame-detector.json` — the **Analyze Person** node
- `n8n/traveler-workflow.json` — the **Analyze Batch** node

Then update `N8N_WEBHOOK_URL` in `.env` to match.

### 2.4 Node timeouts

Keep the n8n HTTP-node timeout longer than the analyzer's worst case:

```
worst case ≈ ceil(BATCH_MAX_ITEMS / BATCH_CONCURRENCY) × SOCIAL_ANALYZER_TIMEOUT_MS
           = ceil(25 / 3) × 45 s = 9 × 45 s = 405 s
```

`n8n/traveler-workflow.json` sets `900000` ms (900 s) — comfortably above.
`n8n/fame-detector.json` sets `300000` ms for a single person.

**If you raise `SOCIAL_ANALYZER_TIMEOUT_MS` or `BATCH_MAX_ITEMS`, recompute
this.** Exceeding it makes n8n replay the whole batch and spend the SerpAPI
quota twice.

---

## 3. Credential and key rotation

All three keys live in `.env` and are read once at startup, so rotation is
always: **regenerate → edit `.env` → restart the API**.

```bash
# 1. Regenerate in the provider's dashboard
# 2. Edit .env
# 3. Restart the API
# 4. Verify
npm run check:news          # for NewsAPI
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' -d '{"name": "Dwayne Johnson"}'
```

**Cadence:** every 90 days, and immediately on any suspected exposure.

| Credential            | Where to rotate                      |
| --------------------- | ------------------------------------ |
| `SERPAPI_KEY`         | <https://serpapi.com/manage-api-key> |
| `NEWS_API_KEY`        | <https://newsapi.org/> dashboard     |
| `SOCIALCRAWL_API_KEY` | <https://socialcrawl.dev> dashboard  |

Because the keys only buy API quota (they expose no stored data), a leak is
**financial**, not a data breach — but an unthrottled attacker can exhaust
your quota and take the service down. See
[security.md §7](security.md#7-credential-rotation).

After rotating, confirm `npm run check:secrets` is still clean.

---

## 4. Monitoring executions

### 4.1 n8n Executions list

<http://localhost:5678/executions>

This is the **primary** operational view. It shows every webhook call, per
node, with inputs and outputs — including the error branch. The analyzer has
no equivalent; it keeps no history.

What to look for:

| Signal                                           | Meaning                                                 |
| ------------------------------------------------ | ------------------------------------------------------- |
| Red executions                                   | Workflow failure — open it and find the failing node    |
| Executions ending at **API Error**               | The analyzer was unreachable or returned non-2xx        |
| `verdict: "ERROR"` in the response body          | Same, from the caller's side                            |
| Rising execution duration                        | Usually Social Analyzer probing, or Ollama cold-loading |
| Repeated identical executions with the same name | Someone is polling; consider caching at the caller      |

### 4.2 Health endpoint

```bash
curl -s --noproxy '*' http://localhost:3000/health
```

```json
{
  "status": "ok",
  "uptimeSeconds": 68622,
  "cache": { "size": 76, "enabled": true },
  "config": {
    "fameThreshold": 60,
    "identityConfidenceThreshold": 0.7,
    "ollamaEnabled": false
  }
}
```

Watch `cache.size`. If it is 0 on a warm server, either caching is disabled
or the process just restarted — and you are re-paying for every lookup.

### 4.3 The signal worth trending: `fame.coverage`

`fame.coverage` is the fraction of evidence sources that actually answered.
It is the best early-warning metric this system has:

| Trend                               | Likely cause                                                        |
| ----------------------------------- | ------------------------------------------------------------------- |
| Drops to ~0.83 for everyone         | One component is degraded — usually Wikipedia pageviews             |
| Drops to ~0.5 for everyone          | Two or more sources down; `fame.reliable` flips to `false`          |
| Drops to ~0.65 and `social` is null | SocialCrawl key exhausted or the service is down                    |
| Drops to 0                          | The encyclopedic gate is rejecting everything — check SerpAPI first |

Sample it periodically:

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' -d '{"name": "Dwayne Johnson"}' \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);
      console.log(new Date().toISOString(), 'score', r.fame.score,
      'coverage', r.fame.coverage, 'degraded', r.fame.degradedSources.join(',')||'none');})"
```

### 4.4 Cost monitoring

Every analysis spends at least one SerpAPI search; every measured profile
spends ~1 SocialCrawl credit. Check both dashboards weekly against your
request volume. SerpAPI's free tier is **100 searches/month** — roughly 100
analyses.

---

## 5. Logs

### 5.1 Where they are

| Log                     | Contents                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| API stdout              | `utils/logger.js`, level from `LOG_LEVEL` (default `info`). Errors include the name being analysed. |
| `server.log`, `n8n.log` | Captured stdout from earlier runs; both git-ignored.                                                |
| n8n stdout              | n8n's own startup, webhook registration, and errors.                                                |
| n8n SQLite              | Execution history — the only persistent record of who was checked.                                  |

### 5.2 Levels

`error` · `warn` · `info` · `debug`. Set with `LOG_LEVEL`.

> **Keep `LOG_LEVEL` at `info` or lower in production.** SerpAPI and NewsAPI
> keys travel as **query parameters**, so at `debug` level a full upstream URL
> can reach the log — and that URL contains your key. See
> [security.md §1.2](security.md#12-how-the-secret-is-transmitted).

### 5.3 Reading them

Error lines carry a message plus the error object (stack included):

```
[2026-09-01T14:22:31.004Z] ERROR Analysis failed for "First Last" <stack>
[2026-09-01T14:22:31.004Z] ERROR n8n unreachable at http://localhost:5678/webhook/fame-detector
[2026-09-01T14:22:31.004Z] ERROR Batch analysis failed for traveler #3
```

`utils/http.js` **never throws** — it returns `{ ok: false, error }` and logs.
So a single dead source does not produce a stack trace; it produces an entry
in `fame.degradedSources`. **Do not grep logs for exceptions to find API
problems; look at `degradedSources` instead.**

### 5.4 Retention

Nothing rotates automatically. `server.log` and `n8n.log` grow without
limit. Both contain **names**, so:

- Rotate them (logrotate, or your process manager's rotation).
- Encrypt backups that include them.
- Align retention with your privacy notice.

n8n execution pruning is configured in n8n's settings — enable it. The
execution history is the only place the system persists personal data.

---

## 6. Handling failures

### 6.1 Triage order

1. `curl -s --noproxy '*' http://localhost:3000/health` — is the API up?
2. `fame.degradedSources` — which source is missing?
3. `fame.coverage` — how much evidence is left? Below 0.5 → unreliable.
4. n8n Executions — did the workflow fail, or the analyzer?
5. `?via=api` — bypass n8n to isolate which layer broke.

Full procedures in [troubleshooting.md](troubleshooting.md).

### 6.2 Expected behaviour — not incidents

| Result                           | Why it is correct                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `status: "not_found"`            | No public footprint. The score is 0 **by construction**, never computed.                                         |
| `status: "ambiguous"`            | Several real candidates, none dominant. `fame` is **deliberately null** — a number would imply false certainty.  |
| `fame.degradedSources` non-empty | A source failed; the score was **renormalised** across what remained.                                            |
| `meta.resolution: "social"`      | No encyclopedic record, but measurable social reach. Real followers, no notability corroboration.                |
| Score drifts for the same name   | Pageviews, news volume, search counts and follower counts all move. The structure is stable; the values are not. |

A component switched off by **configuration** (`SOCIAL_ENABLED=false`) is
**not** listed in `degradedSources` — it shrinks the instrument rather than
breaking it.

### 6.3 Real incidents

| Symptom                                                | Section                                                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook 404 while the editor says Active               | [troubleshooting §4](troubleshooting.md#4-n8n-execution-failures)                                                                           |
| n8n takes minutes to start, then registers no webhooks | [troubleshooting §9](troubleshooting.md#9-n8n-fails-to-start--no-webhooks-registered)                                                       |
| Everything scores 0                                    | [troubleshooting §1](troubleshooting.md#1-invalid-or-missing-api-credentials) / [§3](troubleshooting.md#3-rate-limits-and-quota-exhaustion) |
| Localhost calls time out                               | [troubleshooting §5](troubleshooting.md#5-timeouts) — it is the proxy                                                                       |

### 6.4 Restarting cleanly

```bash
# Stop the API
# Stop n8n GRACEFULLY - Stop-Process -Force skips the WAL checkpoint
npm start
npm run n8n
```

Or bring the whole stack back with `npm run start:all`, which starts Ollama,
the API and n8n in separate windows and waits until both HTTP services
answer. It skips any port that is already listening, so it will not start a
duplicate if something is still running.

⚠️ **`Stop-Process -Force` on n8n skips the graceful SQLite WAL
checkpoint.** Do that repeatedly and the `-wal` file grows until n8n fails to
start (observed: 4.1 MB `-wal` against a 3.1 MB database). Stopping
gracefully, or checkpointing manually afterwards, prevents it — see
[maintenance §7](#7-database-maintenance-n8n-sqlite).

---

## 7. Database maintenance (n8n SQLite)

n8n stores everything in `N8N_USER_FOLDER\.n8n\database.sqlite`
(default `D:\n8n-data\.n8n\`). There is **no application database** — the
analyzer persists nothing.

### 7.1 Symptoms of a swollen WAL

- Startup takes minutes instead of ~45 s.
- Logs show `Database ping failed (1..3): Database connection timed out` then
  `503 Database is not ready!`.
- n8n reports _ready on port 5678_ but POSTing a webhook returns
  `Cannot POST /webhook/fame-detector`.

This is **not** the zombie-active case: `workflow_entity.active=1` **and**
`webhook_entity` is populated. Re-publishing will not help.

### 7.2 Checkpoint the WAL

Quarterly, or whenever startup slows:

1. Stop n8n **gracefully**.
2. Back up `database.sqlite`, `database.sqlite-wal`, `database.sqlite-shm`.
3. Checkpoint (n8n ships no `sqlite3` CLI; Python's stdlib works):

```bash
python -c "
import sqlite3
c = sqlite3.connect(r'D:\n8n-data\.n8n\database.sqlite')
c.execute('PRAGMA wal_checkpoint(TRUNCATE)')
c.close()
print('checkpointed')
"
```

4. Start n8n. Startup went from ~5 minutes with failures to ~45 s clean.

### 7.3 Reading the database

> **Reading it read-only while n8n is stopped is unreliable** — an
> `OPEN_READONLY` connection can silently miss WAL content. Copy
> `database.sqlite` + `-wal` + `-shm` to a scratch directory and open the
> copy `OPEN_READWRITE`.

Two tables matter for diagnostics:

| Table             | Use                                                                            |
| ----------------- | ------------------------------------------------------------------------------ |
| `workflow_entity` | `active` flag. `active=1` with an empty `webhook_entity` → zombie-active.      |
| `webhook_entity`  | Registered webhooks. Empty while a workflow is flagged active → zombie-active. |

> **`workflow_published_version` is a red herring.** It stays empty even on a
> healthy, activated instance. Publishing is recorded on `workflow_entity`
> (`updatedAt` bump) and `workflow_publish_history`.

### 7.4 Backing up

Back up the **whole `N8N_USER_FOLDER`**, with n8n stopped. It contains the
encryption key as well as the database — losing the key means losing any
n8n-stored credential (there are none today) and any encrypted data.

⚠️ **Encrypt the backup.** Execution history contains the names of everyone
checked.

---

## 8. Workflow backups

Two independent copies; keep both.

| Copy                               | How                                               |
| ---------------------------------- | ------------------------------------------------- |
| **Version control** — `n8n/*.json` | Commit every change. This is the source of truth. |
| **n8n's own database**             | Covered by the `N8N_USER_FOLDER` backup (§7.4).   |

Export from the editor after any change (⋯ → Download) and commit. Also
refresh the copies in `DELIVERY/workflows/` if that package is still being
distributed.

Verify the backup restores:

```bash
npm run check:workflow     # validates the committed JSON
```

Then, on a scratch n8n instance, import it and confirm every node and
connection survives.

---

## 9. External API and AI model changes

### 9.1 SocialCrawl — verify endpoints, do not guess

> **Get the authoritative endpoint list from
> `GET https://www.socialcrawl.dev/v1/openapi.json`. Do not guess paths.**

**The spec's path keys omit the `/v1` prefix.** The key `/youtube/channel` is
really `/v1/youtube/channel`; `/v1/credits/balance` is declared under the key
`/credits/balance`. The `endpoint` example inside each schema gives the true
path — trust it, not the key. Calling the unprefixed form does not fail
usefully: it answers with a 404 **HTML** page, not JSON, so a client expecting
an error envelope sees garbage.

Two endpoints were wrong for an entire release and **failed silently**:

| Wrong                          | Right                       | Silent failure                                                                           |
| ------------------------------ | --------------------------- | ---------------------------------------------------------------------------------------- |
| `/v1/youtube/profile`          | `/v1/youtube/channel`       | 404 "Unknown endpoint" → every YouTube channel scored 0 while looking merely "not found" |
| `/v1/linkedin/profile?handle=` | `/v1/linkedin/profile?url=` | 400 "Unknown query parameter"                                                            |

Other facts that matter:

- Base URL is **`https://www.socialcrawl.dev`**. `api.socialcrawl.dev` returns
  525 behind Cloudflare.
- Auth is the **`x-api-key`** header.
- YouTube returns `author.followers` (= subscribers) and `author.username`
  **with a leading `@`** — the code strips it.
- LinkedIn needs a **full profile URL**, not a handle.
- ~1 credit per profile; 100 free to start.

**On any provider notice, or quarterly:** fetch the OpenAPI document and diff
the paths in `services/socialMetrics.js` against it.

### 9.2 Wikidata properties

`services/wikidata.js` reads:

| Property | Meaning                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------- |
| P2002    | X / Twitter username                                                                                    |
| P2003    | Instagram username                                                                                      |
| P7085    | TikTok username                                                                                         |
| P6634    | LinkedIn ID                                                                                             |
| P2397    | YouTube **channel ID** — matched against `/^UC[\w-]{20,}$/`, kept as `channelId` rather than a username |
| P31      | Instance-of; human = **Q5**                                                                             |
| P106     | Occupation                                                                                              |
| P570     | Date of death                                                                                           |

These are stable, but the endpoint behaviour is not: Wikidata is community
edited, and deprecated claims must keep being filtered (an office account like
`@POTUS` versus the person's `@BarackObama`). Preferred-rank claims sort
first. `tests/wikidata.test.js` covers both.

### 9.3 SerpAPI and NewsAPI

Watch for response-shape changes. Both are consumed defensively: failures
degrade rather than throw, and the affected component drops out of both the
earned total and the maximum, so the score renormalises. Symptoms of a shape
change are therefore **scoring** changes, not crashes:

- `newsCoverage` or `searchPresence` scoring 0 for everyone → check the shape
  first, then the key.
- `npm run check:news` isolates NewsAPI.

### 9.4 Wikipedia / Wikimedia

- Wikimedia requires a descriptive `USER_AGENT` with contact information.
  **Change the default before any production use** — generic agents are
  aggressively rate-limited.
- `PAGEVIEW_MONTHS` (default 12) controls the traffic window. The window rolls
  forward with the calendar and never ends in the future.
- Pageview lookups follow redirects before querying the metrics API.

### 9.5 Ollama model updates

```bash
ollama pull llama3.1:8b     # refresh
ollama list                 # what is installed
```

To change the model, set `OLLAMA_MODEL` in `.env`. The model is called with
`temperature: 0`, `num_predict: 300`, `format: 'json'` — deliberately
deterministic and parseable. If you switch models, verify it honours
`format: 'json'`; `extractJSON()` in the scoring module survives models that
wrap the object in prose, but a model that ignores the format entirely will
produce a stream of `ambiguous` results rather than an error.

⚠️ **A model change is a behaviour change.** Re-run `npm run smoke` and
re-check your known-ambiguous names before and after. There is no automated
test for Ollama being enabled but unreliable — see
[testing.md §5](testing.md#5-known-coverage-gaps--ranked).

The model is used for exactly two things: choosing between identity
candidates, and choosing between candidate social handles for one platform.
It never produces the score. Turning it off (`OLLAMA_ENABLED=false`) makes the
system more `ambiguous`, not less accurate.

---

## 10. Change checklist

For any change to the project:

```bash
npm run verify       # lint + format + 213 tests + secrets + workflow
npm run check:news   # if credentials or news handling changed
npm run smoke        # if scoring or resolution changed
```

Then:

- [ ] `n8n/*.json` re-exported and committed (if the workflow changed)
- [ ] `npm run check:workflow` clean
- [ ] `npm run check:secrets` clean
- [ ] `README.md` / `.env.example` updated if a variable was added or renamed
- [ ] `DELIVERY/docs/configuration.md` updated if a variable changed
- [ ] Both webhooks re-verified end to end after a restart
- [ ] `N8N_USER_FOLDER` backed up before any n8n version change

---

## 11. Known technical debt

Carried into maintenance deliberately, so it is not rediscovered:

| Item                                           | Impact                                                              | Note                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| No automated test for `POST /analyze/batch`    | Highest risk-per-line                                               | See [testing.md §5](testing.md#5-known-coverage-gaps--ranked)                      |
| No automated test for the social rescue path   | A refactor could silently revert social-only figures to `not_found` | Verified live; not regression-protected                                            |
| No Express-layer tests                         | Status codes and `parseInput` uncovered                             |                                                                                    |
| No n8n end-to-end test                         | The `API Error` branch is manual-verify only                        |                                                                                    |
| No rate limiting or authentication             | Blocks non-localhost deployment                                     | [security.md §5](security.md#5-access-control--the-biggest-gap) — highest priority |
| No dependency scanning in CI                   | `npm audit` is not in `verify` or CI                                |                                                                                    |
| No log rotation                                | Logs grow without limit and contain names                           |                                                                                    |
| Tree is not a git repository                   | Hooks and CI inert                                                  | Run `git init && npm install`                                                      |
| Social Analyzer detection rules stale upstream | Silent loss of discovery                                            | Re-run the diagnosis after every update                                            |
| No DPIA / retention schedule / DPAs            | Company-side obligation                                             | [security.md §4.3](security.md#43-sensitive-data)                                  |
