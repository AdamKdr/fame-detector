# Configuration Reference

All configuration lives in a single `.env` file in the project root, read by
`src/config.js` through `dotenv`. There is no config file format besides
`.env`, no `config/` directory, and no command-line flags.

`src/config.js` is the **only** place in the application that reads
`process.env`. Services receive values through the imported config object, so
the table below is complete: if a variable is not listed here, the
application does not read it.

> The only other environment variable in the repo is `API_URL`, read by
> `scripts/benchmark.js` (default `http://localhost:3000/analyze`). It affects
> the benchmark script only.

---

## 1. Credentials

| Variable              | Required                      | Purpose                                                                                                                                                                                      | Example                                                  |
| --------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `SERPAPI_KEY`         | **Yes** (for search signals)  | SerpAPI key. Drives Google result counts and the Knowledge Graph. Missing → `searchPresence` and `knowledgeGraph` score 0 and the search-based social-discovery fallback stops contributing. | `SERPAPI_KEY=` _(64-char hex on the reference machine)_  |
| `NEWS_API_KEY`        | **Yes** (for the news signal) | NewsAPI key. Drives `newsCoverage`.                                                                                                                                                          | `NEWS_API_KEY=` _(32-char hex on the reference machine)_ |
| `SOCIALCRAWL_API_KEY` | **Yes** (for follower counts) | SocialCrawl key, format `sc_...`. Without it, social handles are still discovered but `socialScore` reflects presence only, not reach.                                                       | `SOCIALCRAWL_API_KEY=sc_...`                             |

> **Never commit `.env`.** It is listed in `.gitignore`. Run
> `npm run check:secrets` before every commit and before every release.

---

## 2. Server

| Variable | Required | Default | Purpose                                        | Example     |
| -------- | -------- | ------- | ---------------------------------------------- | ----------- |
| `PORT`   | No       | `3000`  | HTTP port for the analyzer API and the web UI. | `PORT=3000` |

---

## 3. Scoring thresholds

| Variable                        | Required | Default | Purpose                                                                                                                                                                                                                                                                                                                                      | Example                             |
| ------------------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `FAME_THRESHOLD`                | No       | `60`    | Score (0–100) at or above which `decision.isFamous` is true.                                                                                                                                                                                                                                                                                 | `FAME_THRESHOLD=60`                 |
| `IDENTITY_CONFIDENCE_THRESHOLD` | No       | `0.7`   | Minimum identity confidence (0–1) before a fame score is computed at all. Below it the result is `ambiguous`.                                                                                                                                                                                                                                | `IDENTITY_CONFIDENCE_THRESHOLD=0.7` |
| `PUBLIC_PRESENCE_THRESHOLD`     | No       | `30`    | Minimum encyclopedic evidence (Wikidata +40, Wikipedia article +30, Knowledge Graph +30, search-count nudge up to +10) before identity resolution runs. **Social media is deliberately not counted here** — see `SOCIAL_GATE_MIN_FOLLOWERS`.                                                                                                 | `PUBLIC_PRESENCE_THRESHOLD=30`      |
| `CROSS_LANE_BONUS`              | No       | `0.35`  | How much the weaker evidence lane (media vs social) may lift the stronger one, as a fraction of the headroom the stronger lane has left. `0` disables it; `1` would let a weak secondary lane cancel all remaining headroom. Measured effect at `0.35`: Albert Einstein 64 → 86, a 458k-follower creator 28 → 77, an ordinary person 8 → 12. | `CROSS_LANE_BONUS=0.35`             |
| `PAGEVIEW_MONTHS`               | No       | `12`    | How many months of Wikipedia traffic to aggregate.                                                                                                                                                                                                                                                                                           | `PAGEVIEW_MONTHS=12`                |
| `NEWS_DAYS_BACK`                | No       | `30`    | How far back to look for news coverage, in days.                                                                                                                                                                                                                                                                                             | `NEWS_DAYS_BACK=30`                 |

---

## 4. Social media — master switch

| Variable         | Required | Default | Purpose                                                                                                                                                                                                          | Example               |
| ---------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `SOCIAL_ENABLED` | No       | `true`  | Master switch for the 35-point social component. `false` **removes** the component from the score rather than marking it degraded — the instrument is deliberately smaller, and the denominator shrinks with it. | `SOCIAL_ENABLED=true` |

---

## 5. Social media — Social Analyzer (discovery)

Requires a local clone; see [setup.md §6.3](setup.md#63-social-analyzer-optional-improves-discovery).

| Variable                     | Required | Default           | Purpose                                                                                                                                                                                                                                                                                                                         | Example                                   |
| ---------------------------- | -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `SOCIAL_ANALYZER_HOME`       | No       | _(empty)_         | Path to a cloned Social Analyzer checkout. Empty → skip the CLI and rely on handles extracted from the SerpAPI results (free, lower confidence).                                                                                                                                                                                | `SOCIAL_ANALYZER_HOME=D:\social-analyzer` |
| `SOCIAL_ANALYZER_COMMAND`    | No       | `node app.js`     | Command used to launch it, run inside `SOCIAL_ANALYZER_HOME`.                                                                                                                                                                                                                                                                   | `SOCIAL_ANALYZER_COMMAND=node app.js`     |
| `SOCIAL_ANALYZER_TIMEOUT_MS` | No       | `45000`           | Hard cap per person. A full run is ~10 s. Keep it low: the worst-case batch time is `ceil(BATCH_MAX_ITEMS / BATCH_CONCURRENCY) × this`, which must stay below the n8n node timeout in `n8n/traveler-workflow.json` (`900000` ms).                                                                                               | `SOCIAL_ANALYZER_TIMEOUT_MS=45000`        |
| `SOCIAL_ANALYZER_SITES`      | No       | `youtube twitter` | Space- or comma-separated site tokens. **Substring match** — `twitter` also selects `twittercommunity.com` (harmless; `parseProfileUrl` rejects it). Instagram, TikTok and LinkedIn are excluded because they return the same interstitial for every username from this network, producing constant-confidence false positives. | `SOCIAL_ANALYZER_SITES=youtube twitter`   |
| `SOCIAL_MAX_CANDIDATES`      | No       | `3`               | How many username candidates to probe. Probes = candidates × matching sites. Name-derived variants have never produced a real handle; the useful candidates come from the search results and are placed first.                                                                                                                  | `SOCIAL_MAX_CANDIDATES=3`                 |
| `SOCIAL_MIN_CONFIDENCE`      | No       | `0.5`             | Minimum confidence to accept a discovered handle. A Wikidata claim scores 0.95, a search hit 0.65. Above 0.95 discards Wikidata too; below 0.65 admits weak CLI detections.                                                                                                                                                     | `SOCIAL_MIN_CONFIDENCE=0.5`               |

---

## 6. Social media — Wikidata (discovery)

| Variable                  | Required | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                           | Example                        |
| ------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `SOCIAL_WIKIDATA_ENABLED` | No       | `true`  | Read Wikidata's social-account claims — P2002 (X), P2003 (Instagram), P7085 (TikTok), P6634 (LinkedIn), P2397 (YouTube channel ID). Curated and sourced, so these outrank the other two discovery paths, and they are the **only** way to reach the three platforms Social Analyzer cannot. Only fires when identity resolution produced a Q-id. Deprecated claims (e.g. `@POTUS`, the office rather than the man) are discarded. | `SOCIAL_WIKIDATA_ENABLED=true` |

---

## 7. Social media — SocialCrawl (metrics)

| Variable                | Required | Default                       | Purpose                                                                                     | Example                                            |
| ----------------------- | -------- | ----------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `SOCIALCRAWL_BASE_URL`  | No       | `https://www.socialcrawl.dev` | API base. **Must be the `www` host** — `api.socialcrawl.dev` returns 525 behind Cloudflare. | `SOCIALCRAWL_BASE_URL=https://www.socialcrawl.dev` |
| `SOCIAL_METRICS_TTL_MS` | No       | `86400000`                    | Per-profile metrics cache TTL (24 h). Follower counts move slowly; this saves credits.      | `SOCIAL_METRICS_TTL_MS=86400000`                   |

---

## 8. Social media — rescue gate

The encyclopedic gate (`PUBLIC_PRESENCE_THRESHOLD`) only counts Wikidata,
Wikipedia and Knowledge Graph evidence. Someone famous _purely_ on social
media therefore scores at most 10 against a threshold of 30 and is discarded
**before** social discovery ever runs. The rescue reopens that case.

| Variable                    | Required | Default | Purpose                                                                                                                                                                                                                                 | Example                           |
| --------------------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `SOCIAL_GATE_MIN_FOLLOWERS` | No       | `25000` | Followers required on the strongest platform to reopen a rejected name.                                                                                                                                                                 | `SOCIAL_GATE_MIN_FOLLOWERS=25000` |
| `SOCIAL_GATE_CONFIDENCE`    | No       | `0.7`   | Identity confidence assigned when the rescue succeeds. Must be ≥ `IDENTITY_CONFIDENCE_THRESHOLD` to survive the ambiguity check. It is 0.7 rather than 1.0 because a name matched to a profile is weaker evidence than a Wikidata Q-id. | `SOCIAL_GATE_CONFIDENCE=0.7`      |

A **verification tick on any platform is sufficient on its own**, regardless
of follower count. That alone prevents a namesake's dormant 40-follower
profile from reopening a case.

---

## 9. Social media — scoring curve

Follower counts are log-normalised, not bucketed into tiers. A step table
gives a 999,999-follower account the same score as a 1,000-follower one and
then jumps a whole band at the boundary.

| Variable                | Required | Default      | Purpose                                                                                                                                      | Example                        |
| ----------------------- | -------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `SOCIAL_IG_CEILING`     | No       | `1000000000` | Instagram follower count treated as saturated — worth 30 of the 35 available points.                                                         | `SOCIAL_IG_CEILING=1000000000` |
| `SOCIAL_OTHER_MAX`      | No       | `12`         | Ceiling for any other single platform (X, TikTok, YouTube), log-scaled against 1e8.                                                          | `SOCIAL_OTHER_MAX=12`          |
| `SOCIAL_BREADTH_MAX`    | No       | `6`          | Cap on what secondary platforms may add, so breadth can never outrank depth. The strongest platform sets the score; the rest only add to it. | `SOCIAL_BREADTH_MAX=6`         |
| `SOCIAL_VERIFIED_BONUS` | No       | `5`          | Flat bonus for a verified account on any platform.                                                                                           | `SOCIAL_VERIFIED_BONUS=5`      |

Maximum raw social score = `30 + 6 + 5 = 41`, normalised onto the 35-point
allocation.

---

## 10. Bulk processing

| Variable            | Required | Default | Purpose                                                                                                                                              | Example               |
| ------------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `BATCH_MAX_ITEMS`   | No       | `25`    | Maximum items accepted by `POST /analyze/batch`. Bounded so one n8n call cannot pin the process for minutes or burn through every API quota at once. | `BATCH_MAX_ITEMS=25`  |
| `BATCH_CONCURRENCY` | No       | `3`     | How many travelers are analyzed in parallel.                                                                                                         | `BATCH_CONCURRENCY=3` |

---

## 11. Infrastructure

| Variable             | Required | Default    | Purpose                                                                                                                                                                                       | Example                                                                    |
| -------------------- | -------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `HTTP_TIMEOUT_MS`    | No       | `15000`    | Per-request timeout for every outbound HTTP call.                                                                                                                                             | `HTTP_TIMEOUT_MS=15000`                                                    |
| `HTTP_MAX_RETRIES`   | No       | `3`        | Retry attempts for transient failures (408, 425, 429, 500, 502, 503, 504, `ECONNRESET`, `ECONNABORTED`, `ETIMEDOUT`, `EAI_AGAIN`). Exponential backoff with jitter from `HTTP_RETRY_BASE_MS`. | `HTTP_MAX_RETRIES=3`                                                       |
| `HTTP_RETRY_BASE_MS` | No       | `400`      | Base delay for the retry backoff.                                                                                                                                                             | `HTTP_RETRY_BASE_MS=400`                                                   |
| `CACHE_ENABLED`      | No       | `true`     | Enables the in-process TTL cache.                                                                                                                                                             | `CACHE_ENABLED=true`                                                       |
| `CACHE_TTL_MS`       | No       | `21600000` | Cache TTL (6 h). The cache is a plain in-process `Map` — it is **per process** and is not shared between workers, and there is no Redis.                                                      | `CACHE_TTL_MS=21600000`                                                    |
| `LOG_LEVEL`          | No       | `info`     | Log verbosity.                                                                                                                                                                                | `LOG_LEVEL=info`                                                           |
| `USER_AGENT`         | No       | see note   | Sent to Wikimedia. **Change this in production** — Wikimedia aggressively rate-limits generic agents and requires a descriptive User-Agent with contact information.                          | `USER_AGENT=FameDetector/1.0 (Company Name; contact: ops@company.example)` |

---

## 12. n8n integration

| Variable          | Required | Default                                       | Purpose                                                                                                                                                                           | Example                                                       |
| ----------------- | -------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `N8N_WEBHOOK_URL` | No       | `http://localhost:5678/webhook/fame-detector` | Production webhook the UI proxies to. Requests are made **server-side** because n8n only advertises `OPTIONS` in its CORS preflight, so a browser POST never gets off the ground. | `N8N_WEBHOOK_URL=http://localhost:5678/webhook/fame-detector` |
| `N8N_TIMEOUT_MS`  | No       | `180000`                                      | Timeout when `/api/check` calls n8n. Must comfortably exceed the analyzer's own worst case.                                                                                       | `N8N_TIMEOUT_MS=180000`                                       |

Environment variables that control **launching** n8n (read by
`scripts/start-n8n.*` and `scripts/publish-workflow.*`, not by the
application):

| Variable          | Default                                | Purpose                                           |
| ----------------- | -------------------------------------- | ------------------------------------------------- |
| `N8N_HOME`        | `D:\n8n-local` (bash: `/d/n8n-local`)  | Folder containing `node_modules/n8n/bin/n8n`.     |
| `N8N_USER_FOLDER` | `D:\n8n-data`                          | n8n's SQLite database, config and encryption key. |
| `N8N_PORT`        | `5678`                                 | n8n HTTP port.                                    |
| `WORKFLOW_ID`     | `1fc43317-7240-4fdb-b9cb-50aee64206e0` | Which workflow `publish` / `unpublish` acts on.   |

The launchers also set `N8N_SECURE_COOKIE=false` and
`NO_PROXY=localhost,127.0.0.1` themselves — do not override those unless you
know why.

---

## 13. Ollama (local LLM)

| Variable            | Required | Default                               | Purpose                                                                                                                  | Example                                          |
| ------------------- | -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `OLLAMA_ENABLED`    | No       | `false`                               | Master switch. `false` → deterministic resolution only; ambiguous cases return `ambiguous` instead of being adjudicated. | `OLLAMA_ENABLED=true`                            |
| `OLLAMA_URL`        | No       | `http://localhost:11434/api/generate` | Ollama generate endpoint.                                                                                                | `OLLAMA_URL=http://localhost:11434/api/generate` |
| `OLLAMA_MODEL`      | No       | `llama3.1:8b`                         | Model used for identity and social-handle disambiguation.                                                                | `OLLAMA_MODEL=llama3.1:8b`                       |
| `OLLAMA_TIMEOUT_MS` | No       | `90000`                               | Timeout. A cold 8B model can take tens of seconds; keep this generous.                                                   | `OLLAMA_TIMEOUT_MS=90000`                        |

**Why the LLM is off by default.** It is a refinement, not a source: it only
runs on names the deterministic resolver already called ambiguous, and both
call sites fall back cleanly. Measured 2026-09-10 on a CPU-only host
(`llama3.1:8b`, `size_vram: 0`, ~2.25 tok/s): the model answers in ~40 s when
idle, but under a 3-way batch it overran even a 90 s timeout every time. A
14-name sheet took **224.8 s with Ollama and 25.7 s without**, and the two
output files were **row-for-row identical** — ~199 s spent for no change in
verdict.

Turn it on (`OLLAMA_ENABLED=true`) if the model gets a GPU or is swapped for
one small enough to answer in a few seconds. At most one generate call is in
flight at a time (`OLLAMA_MAX_CONCURRENCY`, default `1`) and timed-out
generations are **not** retried (`OLLAMA_MAX_RETRIES`, default `0`), because
re-queueing a timed-out request just puts it behind the backlog that timed it
out.

The model is called with `temperature: 0`, `num_predict: 300` and
`format: 'json'` to keep output deterministic and parseable. Only the
person's name and candidate metadata are sent — see
[security.md](security.md).

---

## 14. Where credentials are configured in n8n

**Nowhere.** Neither workflow contains a credential reference:

```
$ grep -c "credentials" n8n/fame-detector.json n8n/traveler-workflow.json
n8n/fame-detector.json:0
n8n/traveler-workflow.json:0
```

Both workflows only ever call `http://localhost:3000`, and the analyzer holds
the keys. This is deliberate: it keeps every secret in one `.env` on one
machine, and it means importing a workflow cannot leak or require a
credential.

The consequence: **if you move the analyzer to another host, you must edit
the hardcoded URL in the workflow JSON.** n8n blocks `$env` access inside
node expressions (`N8N_BLOCK_ENV_ACCESS_IN_NODE` defaults to `true`), so the
URL cannot be made configurable from within a node.

---

## 15. Non-configurable values (require a code change)

Recorded so nobody hunts for an environment variable that does not exist:

| Value                                                                              | Where                        | Note                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API → n8n URL in the workflows (`http://localhost:3000/analyze`, `/analyze/batch`) | `n8n/*.json`                 | Hardcoded; edit before activating if the API moves.                                                                                                                                                                                                                                                                                   |
| `format: 'json'`, `temperature: 0`, `num_predict: 300`                             | `services/ollama.js`         | Deliberate: deterministic, parseable output.                                                                                                                                                                                                                                                                                          |
| Fame score component weights (3/17/15/10/5/5/10 + social 35 = 100)                 | `src/scoring/fameScore.js`   |                                                                                                                                                                                                                                                                                                                                       |
| Social score allocation (35) and Instagram ceiling (30)                            | `src/scoring/socialScore.js` |                                                                                                                                                                                                                                                                                                                                       |
| SocialCrawl endpoints                                                              | `services/socialMetrics.js`  | **Do not guess these** — get the authoritative list from `GET /v1/openapi.json`. Two were wrong for an entire release and failed silently: YouTube is `/v1/youtube/channel` (not `/profile`, which 404s "Unknown endpoint" and makes every channel score 0), and LinkedIn takes `url=` not `handle=` (400 "Unknown query parameter"). |
| Wikidata social properties (P2002/P2003/P7085/P6634/P2397)                         | `services/wikidata.js`       |                                                                                                                                                                                                                                                                                                                                       |
| JSON body size limit (64 KB)                                                       | `api/server.js`              |                                                                                                                                                                                                                                                                                                                                       |
| `host.docker.internal`                                                             | —                            | Not usable here: it resolves to a public IP, not localhost.                                                                                                                                                                                                                                                                           |

---

## 16. Minimal `.env`

```ini
PORT=3000
SERPAPI_KEY=
NEWS_API_KEY=
SOCIALCRAWL_API_KEY=
SOCIAL_ENABLED=true
OLLAMA_ENABLED=true
```

Everything else has a working default. The fully annotated template is
`DELIVERY/.env.example`.
