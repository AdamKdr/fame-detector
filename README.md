# Fame Detector

Give it a person's name. It tells you whether that person is publicly famous —
and shows its work.

The heavy lifting lives in a small Node API. n8n is the orchestration layer that
triggers it and branches on the verdict.

---

## How it works

```
name
  │
  ├─► Wikidata   ─┐
  ├─► Wikipedia  ─┼─► public-presence gate ─► identity resolution ─► evidence round ─► fame score ─► verdict
  └─► SerpAPI    ─┘        (skip if unknown)     (deterministic,        │
                                 │                LLM only if stuck)    └─► social discovery ─► social metrics ─► social lane
                                 │
                                 └─► about to reject? try social anyway; reopen if the reach is real
                                     (no Wikipedia article does not mean not famous - see below)
```

Two ideas do most of the work:

1. **Don't score until you know who you're scoring.** A cheap gate checks whether
   the name belongs to _any_ publicly documented person. If not, stop — no LLM
   call, no score, no cost.
2. **Resolve the identity deterministically whenever possible.** The local
   Ollama model is only consulted when several real people share the name and
   the evidence doesn't separate them. (It also gets a vote when social
   discovery turns up multiple candidate accounts for one platform.)

### Scoring (0–100)

| Signal                   | Max | Notes                                                         |
| ------------------------ | --- | ------------------------------------------------------------- |
| Social media presence    | 35  | Follower tiers, verification, engagement — see below          |
| Wikipedia pageviews      | 17  | Log-scaled; 10M+ views over 12 months = max                   |
| News coverage            | 15  | Log-scaled; 1,000+ recent articles = max                      |
| Search presence          | 10  | Log-scaled; deliberately low weight — Google counts are noisy |
| Identity confidence      | 10  | How sure we are we scored the right person                    |
| Google Knowledge Graph   | 5   | Binary                                                        |
| Wikipedia article exists | 3   | Binary                                                        |
| Wikidata human entity    | 5   | Binary                                                        |

Bands: `global_fame` ≥ 90 · `highly_famous` ≥ 75 · `famous` ≥ 60 ·
`notable` ≥ 40 · `limited_recognition` ≥ 20 · `unknown` below that.

**The two lanes are combined, not averaged.** Adding 35 social points to 65
media points and calling it a score means a dominant signal gets diluted by an
absent one: someone with 458k Instagram followers and no Wikipedia article
scored 28, because 12/35 social points were averaged against 16/65 media
points. Instead each lane is normalised to a percentage and the stronger one
carries the score, while the weaker adds a bonus proportional to the headroom
the primary has left:

```
score = primary + (100 − primary) × (secondary / 100) × CROSS_LANE_BONUS
```

`CROSS_LANE_BONUS` defaults to 0.35. It never lets the weaker lane drag the
result down, and it stops short of letting a weak secondary lane fill all the
remaining headroom. The response reports both lanes in `fame.lanes` as
`{ media, social }`, each 0–100 or `null` when that lane had no usable data.

Measured effect at 0.35:

| Name               | Media | Social | Before | After |
| ------------------ | ----- | ------ | ------ | ----- |
| Achraf Sabiri      | 33    | 74     | 28     | 77    |
| Albert Einstein    | 82    | 63     | 64     | 86    |
| Cristiano Ronaldo  | 98    | 97     | 92     | 99    |
| An ordinary person | 12    | —      | 8      | 12    |

**Degradation matters.** If a source fails, its points come out of _both_ the
earned total and the maximum, and the score is renormalised. An expired NewsAPI
key can no longer silently shave points off everyone. The response reports
`coverage` (share of the evidence that was available) and sets
`decision.needsReview` when coverage drops below 50%. Setting
`SOCIAL_ENABLED=false` removes the social component from the maximum entirely —
the instrument is smaller, not broken.

### Social media presence (35 points)

Two open-source / freemium tools plus Wikidata, integrated behind one signal:

| Stage     | Tool                                                                 | What it does                                                          |
| --------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Discovery | [Wikidata](https://www.wikidata.org) social properties (free)        | Curated "this entity owns this account" assertions                    |
| Discovery | [Social Analyzer](https://github.com/qeeqbox/social-analyzer) (OSS)  | Verifies candidate usernames across platforms; username↔name affinity |
| Metrics   | [SocialCrawl](https://socialcrawl.dev) (~1 credit/profile, 100 free) | Followers, verification, likes via one unified response envelope      |

Discovery is layered, strongest source first, so every configuration degrades
gracefully:

1. **Wikidata's social-account properties** — `P2002` X, `P2003` Instagram,
   `P7085` TikTok, `P6634` LinkedIn, `P2397` YouTube. These are curated and
   sourced assertions, so a value here scores 0.95 and outranks everything
   else; another source may corroborate the same handle (+0.1) but never
   contradicts it. Deprecated claims are discarded — they record accounts the
   person no longer uses, and they look entirely plausible (Obama's
   deprecated X value is `@POTUS`, the office rather than the man). Measured
   on 16 well-known entities: 11 carried at least one property; living
   celebrities are well covered (Dwayne Johnson has all four) while
   historical figures carry none. Costs one cached request per person, and
   only fires when identity resolution produced a Q-id.
2. **Handles from the SerpAPI results we already fetch** — an
   `instagram.com/<handle>` link ranking for the person's full name is free,
   decent evidence (0.65), and finds handles unrelated to the legal name
   (Dwayne Johnson → `@therock`).
3. **Social Analyzer** (optional, `SOCIAL_ANALYZER_HOME`) verifies candidate
   usernames (`dwaynejohnson`, `dwayne_johnson`, …) across platforms and
   reports a detection rate per hit. It is a **verifier, not a discoverer** —
   it cannot turn "Dwayne Johnson" into `@therock`, so name-derived variants
   are a cheap long shot and the search-extracted handles always go first.
   Confidence = name affinity, **gated** on scan quality (`good` → 1.0,
   `maybe` at ≥50% → 0.8, `bad` → dropped). The rate is deliberately _not_ a
   multiplier: it measures how well the scrape went, not how much the account
   looks like the person, and multiplying the two made a real 50%-rate X
   profile score identically to a 50%-rate login wall. Candidates below
   `SOCIAL_MIN_CONFIDENCE` are dropped. Multiple survivors on one platform go
   to Ollama; without it, the highest confidence wins.

**Not every platform can be scraped.** Measured 2026-08-31: Instagram answers
every anonymous request with the same login wall, TikTok with a 1.4 KB stub,
and LinkedIn with HTTP 999 + reCAPTCHA — identically for every username, so
those "detections" carry no information and are rejected by page title before
scoring. `SOCIAL_ANALYZER_SITES` therefore defaults to `youtube twitter`. The
unreachable platforms are still reported when their handle turns up in
Wikidata or the search results, and SocialCrawl can read them for metrics —
which is the main reason the Wikidata source matters.

Every response carries `socialDiagnostics` (`wallPagesRejected`, `unknown`,
`failed`, `blockedPlatforms`, `wikidata`) so a platform that blocked us is
never mis-reported as "this person has no accounts".
`socialDiagnostics.wikidata` reports the Q-id consulted, the platforms it
asserted, and `deceased` — worth reading before trusting an account found for
a historical figure, since a YouTube channel for someone who died in 1955 is
a tribute page.

**The strongest platform drives the score; the others add breadth.** Summing
platforms against a fixed raw maximum capped any single platform at 60% of the
signal, so being enormous on Instagram alone could never exceed it — which is
exactly the shape of most real fame. Now the best platform sets the score and
the rest add up to `SOCIAL_BREADTH_MAX` (6) between them.

Counts are **log-normalised, not bucketed**. A step table gives a
999,999-follower account the same score as a 1,000-follower one and then jumps
a whole band at the boundary; the curve moves continuously instead.

- Instagram → up to 30 points, log-scaled to `SOCIAL_IG_CEILING`
- Any other single platform → up to `SOCIAL_OTHER_MAX` (12), from followers or
  likes, whichever reads larger
- Breadth → up to `SOCIAL_BREADTH_MAX` (6) across the remaining platforms
- Verification on any platform → flat `SOCIAL_VERIFIED_BONUS` (5)

Raw maximum 41, normalised to the 35-point allocation. Follower metrics are
cached 24 h per profile to protect SocialCrawl credits.

### The encyclopedic gate, and the social rescue

`PUBLIC_PRESENCE_THRESHOLD` decides whether a name is worth resolving at all,
but it only counts **Wikidata, Wikipedia and Knowledge Graph** evidence — all
encyclopedic. Someone famous purely on social media scores at most 10 against
a threshold of 30 and is discarded as "no strong evidence" _before_ discovery
ever runs. This is the single most common wrong answer the API used to give.

So when the gate is about to reject a name, discovery runs anyway. If the
person has at least `SOCIAL_GATE_MIN_FOLLOWERS` (25,000) followers on one
platform — or a verification tick on any platform — the case is reopened with
`resolution: "social"` and `person.wikidataId: null`. Otherwise the name is
genuinely unknown and is reported `not_found`. The already-paid-for discovery
and metrics are reused rather than re-fetched.

Because that path has no Q-id, the Wikidata source cannot contribute and
identity confidence is set to `SOCIAL_GATE_CONFIDENCE` (0.7) rather than
claimed as certain: a name matched to a profile is weaker evidence than a
curated entity.

---

## Quick start

```bash
npm install
cp .env.example .env      # then fill in your API keys
npm start                 # http://localhost:3000
```

Verify the unit tests and the live pipeline:

```bash
npm test          # full suite, no network (external APIs are mocked)
npm run verify    # lint + format + tests + secret scan + n8n validation
npm run smoke     # end-to-end against the real APIs
```

Optional: Ollama for ambiguous names.

```bash
ollama pull llama3.1:8b && ollama serve
```

If Ollama isn't running the pipeline still works — ambiguous names fall back to
the most notable deterministic candidate and are labelled `resolution: "fallback"`.

### Starting everything at once

The full stack is three processes: Ollama (optional), the Node API, and n8n.
`scripts/start-all.ps1` opens each in its own window and waits until both HTTP
services answer:

```powershell
npm run start:all          # Ollama + API + n8n
npm run start:all:dry      # show what would start, start nothing
```

Or directly, which also accepts `-NoOllama`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1
powershell -ExecutionPolicy Bypass -File scripts/start-all.ps1 -NoOllama
```

It never kills anything: a port that already has a listener is reported as
`already listening` and left alone, so re-running it is safe. n8n's own
launcher (`npm run n8n`) stays the supported way to start n8n on its own.

To start the two pieces by hand instead, in separate terminals:

```bash
npm start        # API   → http://localhost:3000
npm run n8n      # n8n   → http://localhost:5678
```

---

## Web UI

Start the API and open <http://localhost:3000>. Type a name, press Enter.

The UI is three static files in `public/`, served by the API so there is no
second process to run. It posts to `POST /api/check` on the same origin, and
that endpoint forwards to the n8n workflow by default.

**Why it goes through the API instead of calling n8n directly from the
browser:** n8n answers a CORS preflight with
`Access-Control-Allow-Methods: OPTIONS`, so a browser `POST` never leaves the
ground. The server-side hop sidesteps that entirely.

The header toggle switches the route — useful for telling "the workflow is
broken" apart from "the analyzer is broken":

| Route               | Path                                         | Goes through n8n? |
| ------------------- | -------------------------------------------- | ----------------- |
| `via n8n` (default) | `POST /api/check` → n8n webhook → `/analyze` | yes               |
| `direct API`        | `POST /api/check?via=api` → `/analyze`       | no                |

Results take 3–10 seconds (four external sources), so the loading state is
staged through the real pipeline steps rather than showing a bare spinner.
Everything rendered comes from third-party APIs and is escaped before it hits
the DOM.

---

## HTTP API

### `POST /api/check`

Browser-facing. Body: `{ "name": "Ada Lovelace" }` (or `firstName` +
`lastName`). Returns the `/analyze` payload plus `verdict` and `route`.

- `?via=n8n` (default) — proxies to `config.n8nWebhookUrl`
- `?via=api` — calls the analyzer directly, skipping n8n
- `400` on a name that isn't two parts; `502` when n8n can't be reached

### `POST /analyze`

```bash
curl -X POST http://localhost:3000/analyze \
  -H "Content-Type: application/json" \
  -d '{"name": "The Rock"}'
```

`{ "firstName": "Ada", "lastName": "Lovelace" }` is accepted too.

```jsonc
{
  "status": "famous", // famous | not_famous | ambiguous | not_found
  "input": { "firstName": "The", "lastName": "Rock", "fullName": "The Rock" },

  "person": {
    "name": "Dwayne Johnson",
    "canonicalName": "Dwayne Johnson",
    "wikidataId": "Q10738",
    "aliases": ["The Rock", "Rocky Maivia"],
    "profession": ["professional wrestler", "film actor"],
    "confidence": 0.95
  },

  "social": {
    "instagram": {
      "username": "therock",
      "confidence": 0.98,
      "followers": 396000000,
      "verified": true
    },
    "tiktok": {
      "username": "therock",
      "confidence": 0.95,
      "followers": 85000000
    },
    "youtube": {
      "username": "therock",
      "confidence": 0.9,
      "subscribers": 12500000
    }
  },
  "socialScore": 35, // 0-35, or null when the social signal was unavailable

  "fame": {
    "score": 96,
    "classification": "global_fame",
    "coverage": 1, // 1 = every source answered
    "reliable": true,
    "breakdown": {
      "socialPresence": { "points": 35, "max": 35 },
      "wikipediaPageviews": { "points": 16, "max": 17 },
      "...": "..."
    },
    "degradedSources": [], // non-empty when a source was unreachable
    // Each lane as a 0-100 percentage; null when that lane had no usable data.
    "lanes": { "media": 98, "social": 97 }
  },

  "decision": {
    "isFamous": true,
    "threshold": 60,
    "action": "FLAG",
    "needsReview": false
  },
  "evidence": { "...": "..." },
  "meta": {
    // "deterministic" | "fallback" | "social" | "llm"
    "resolution": "deterministic",
    "publicPresenceScore": 100,
    "durationMs": 4642
  },
  "reason": "Exact Wikidata match (label or alias) corroborated by Wikipedia."
}
```

`status: "ambiguous"` deliberately carries `"fame": null`. If we can't agree on
_who_ the person is, a number would imply confidence we don't have. Route those
to manual review instead. `social` / `socialScore` follow the same rule: `null`
when there is nothing (or nothing trustworthy) to report.

### `POST /analyze/batch`

Bulk processing — one call, many travelers, bounded concurrency
(`BATCH_CONCURRENCY`, default 3). Accepts any of:

```bash
curl -X POST http://localhost:3000/analyze/batch \
  -H "Content-Type: application/json" \
  -d '{ "travelers": ["Ada Lovelace", { "firstName": "Dwayne", "lastName": "Johnson" }] }'
```

- `{ "travelers": [...] }`, `{ "names": [...] }` or a bare array
- each entry: `"Full Name"` or `{ "firstName": "...", "lastName": "..." }`
- maximum `BATCH_MAX_ITEMS` (default 25) per call

Each result in `results` is the full `/analyze` payload. A traveler that fails
analysis (or cannot be parsed) lands in `errors` and does not abort the rest.

```jsonc
{
  "summary": {
    "total": 2,
    "analyzed": 2,
    "famous": 1,
    "notFamous": 0,
    "ambiguous": 0,
    "notFound": 1,
    "errors": 0
  },
  "results": [/* full /analyze payloads, input order */],
  "errors": []
}
```

### `GET /health`

Returns uptime, cache size and the active thresholds.

---

## n8n

### Running n8n

n8n is **not** installed by this project — it is a separate install that this
project talks to. On the machine it was developed on, that install lived at
`D:\n8n-local`, with its user folder (database, encryption key, credentials) at
`D:\n8n-data`. Your paths will differ; point `N8N_HOME` and `N8N_USER_FOLDER`
at your own install.

```bash
bash scripts/start-n8n.sh          # Git Bash
powershell -File scripts/start-n8n.ps1   # PowerShell
```

Then open <http://localhost:5678>.

> **Do not run `npx n8n`.** It does not reuse your existing install — it downloads
> a second copy into `%LOCALAPPDATA%\npm-cache\_npx` on C: and you end up with
> two n8n versions touching the same user folder. Override the paths with
> `N8N_HOME` / `N8N_USER_FOLDER` if your install lives elsewhere.

First boot takes 2–3 minutes (n8n loads every node package before it binds the
port). `/healthz` returns 200 before the editor finishes loading, so if the UI
hangs on first paint, give it another minute.

### Importing the workflow

Import `n8n/fame-detector.json` (**Workflows → ⋯ → Import from File**), then
activate it with the publish toggle. Or do it from the CLI against the same
user folder:

```bash
cd <path-to-your-n8n-install>
N8N_USER_FOLDER=<path-to-your-n8n-user-folder> \
  node node_modules/n8n/bin/n8n import:workflow \
  --input="<path-to-this-project>/n8n/fame-detector.json"
```

The file carries a top-level `id` on purpose — `import:workflow` fails with
`NOT NULL constraint failed: workflow_entity.id` without one.

### Activating and deactivating

Importing _creates_ the workflow. It does not make it live. Activating is a
separate step, and in n8n 2.x it is called **publishing**:

```bash
npm run n8n:publish      # activate
npm run n8n:unpublish    # deactivate
```

Both wrap `n8n publish:workflow` / `unpublish:workflow`
(`scripts/publish-workflow.*`, overridable via `N8N_HOME`, `N8N_USER_FOLDER`
and `WORKFLOW_ID`).

> **`update:workflow` is deprecated** in n8n 2.x. Use the two commands above.

> **Stop n8n before running any CLI workflow command.** They write directly to
> `D:\n8n-data\.n8n\database.sqlite` and bypass the running instance, which
> carries on serving its stale in-memory webhook registry. That is how you get
> a _zombie-active_ workflow — see below. Restart n8n afterwards.

#### Symptom: webhook 404s while the editor says Active

```
{"code":404,"message":"The requested webhook \"POST fame-detector\" is not registered."}
```

n8n serves webhooks from a registry (`webhook_entity`) that it populates while
activating, not from the `Active` toggle you see in the editor. When the two
disagree, the workflow is zombie-active: `workflow_entity.active` is `1` but
`webhook_entity` is empty, so every call 404s while the editor still shows
Active.

The state is created by a CLI write against a **running** instance: the CLI
clears the registry behind n8n's back, while the instance keeps serving its
stale in-memory registration. That is why everything keeps working after the
bad CLI call and only breaks at the _next_ restart — it looks like a healthy
setup that mysteriously broke on its own.

A restart heals it: at startup n8n re-activates every workflow flagged active
and re-registers its webhooks. Make sure only **one** instance is running
first — a second instance fighting over port 5678 produces confusing
half-started states (check with `netstat -ano | findstr 5678`):

```bash
npm run n8n
```

Then re-run the webhook `curl` below. If it still 404s after a clean,
single-instance restart, cycle the publication state with n8n stopped:

```bash
npm run n8n:unpublish
npm run n8n:publish
npm run n8n
```

```
Webhook (POST /fame-detector)
   └─► Parse Name        accepts { name } or { firstName, lastName }
        └─► Analyze Person    POST /analyze, 5 min timeout, retries once
             ├─► Is Famous? ──► true  ──► Build Famous Alert ──┐
             │                 └─► false ──► Build Pass Result ─┼─► Respond
             └─► (error output) ──► API Error ─────────────────┘
```

The webhook echoes the API result plus a flat `verdict` field
(`FAMOUS` / `NOT_FAMOUS` / `AMBIGUOUS` / `NOT_FOUND` / `ERROR`) so downstream
nodes can switch on it without digging into the payload. The `social` and
`socialScore` fields pass through untouched (`includeOtherFields: true`).

```bash
curl -X POST http://localhost:5678/webhook/fame-detector \
  -H "Content-Type: application/json" \
  -d '{"name": "Taylor Swift"}'
```

### Bulk travelers: `n8n/traveler-workflow.json`

A second shipped workflow for the batch endpoint. Import and activate it the
same way (its webhook path is `traveler-check`; `npm run n8n:publish` accepts a
`WORKFLOW_ID` override for it).

```
Webhook (POST /traveler-check)
   └─► Parse Batch         accepts { travelers: [...] }, { names: [...] },
        │                  a bare array, or a single { name }
        └─► Analyze Batch  POST /analyze/batch, 10 min timeout, retries once
             ├─► (success) ──► Build Batch Summary ──► Respond
             └─► (error output) ──► API Error ────────┘
```

```bash
curl -X POST http://localhost:5678/webhook/traveler-check \
  -H "Content-Type: application/json" \
  -d '{ "travelers": ["Taylor Swift", "Ada Lovelace"] }'
```

The response is the batch payload: a `summary` block plus the full analysis of
every traveler. With `BATCH_CONCURRENCY=3` a 25-traveler batch takes roughly
ten times a single analysis, not twenty-five — and repeat travelers hit the
caches (SerpAPI, social metrics) for free.

> **Where the API lives.** The **Analyze Person** node points at
> `http://localhost:3000/analyze`. That is correct when n8n runs natively on
> the same machine as the API, which is the setup described above.
>
> If n8n runs elsewhere (Docker, another host), edit that one field. Do not
> reach for `host.docker.internal` blindly — on a machine without Docker it is
> not guaranteed to resolve to your own machine at all; it can be answered by a
> DNS wildcard and point somewhere public. Use the host's real LAN IP instead.
>
> Do **not** try to make this configurable with
> `={{ $env.FAME_API_URL || '...' }}`. n8n blocks `$env` inside expressions by
> default (`N8N_BLOCK_ENV_ACCESS_IN_NODE` defaults to `true`), so the node
> fails with `access to env vars denied`. Turning that flag off weakens every
> workflow on the instance just to make one URL configurable — edit the field.

---

## Configuration

Everything tunable lives in `.env` (see `.env.example`):

| Variable                        | Default                                       | Purpose                                                                |
| ------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| `FAME_THRESHOLD`                | `60`                                          | Score at/above which someone is famous — aligns with the `famous` band |
| `IDENTITY_CONFIDENCE_THRESHOLD` | `0.7`                                         | Below this we return `ambiguous` rather than a score                   |
| `PUBLIC_PRESENCE_THRESHOLD`     | `30`                                          | Encyclopedic evidence needed before we try to resolve at all           |
| `CROSS_LANE_BONUS`              | `0.35`                                        | How far the weaker lane can lift the stronger; 0 disables it           |
| `PAGEVIEW_MONTHS`               | `12`                                          | Wikipedia traffic window                                               |
| `HTTP_MAX_RETRIES`              | `3`                                           | Retries with exponential backoff (Wikimedia 429s)                      |
| `CACHE_TTL_MS`                  | `21600000`                                    | 6 h; protects the 100/month SerpAPI quota                              |
| `OLLAMA_ENABLED`                | `true`                                        | Set `false` to skip the LLM entirely                                   |
| `SOCIAL_ENABLED`                | `true`                                        | Master switch for the 35-point social signal                           |
| `SOCIAL_ANALYZER_HOME`          | _(empty)_                                     | Cloned social-analyzer checkout; empty = search-handles fallback only  |
| `SOCIAL_ANALYZER_TIMEOUT_MS`    | `45000`                                       | Per-person cap; worst case is ⌈25/3⌉× this, must stay under n8n's 900s |
| `SOCIAL_ANALYZER_SITES`         | `youtube twitter`                             | Substring match; IG/TikTok/LinkedIn only return login walls            |
| `SOCIAL_MAX_CANDIDATES`         | `3`                                           | Probes = candidates × matching sites; search handles go first          |
| `SOCIALCRAWL_API_KEY`           | _(empty)_                                     | `sc_...` key for follower metrics; empty = social score degrades       |
| `SOCIAL_METRICS_TTL_MS`         | `86400000`                                    | 24 h per-profile metric cache; protects SocialCrawl credits            |
| `SOCIAL_MIN_CONFIDENCE`         | `0.5`                                         | Discovery hits below this are dropped as false matches                 |
| `SOCIAL_WIKIDATA_ENABLED`       | `true`                                        | Curated social-account claims; only source reaching IG/TikTok/LinkedIn |
| `SOCIAL_GATE_MIN_FOLLOWERS`     | `25000`                                       | Followers needed to reopen a name the encyclopedic gate rejected       |
| `SOCIAL_GATE_CONFIDENCE`        | `0.7`                                         | Identity confidence assigned when the social rescue succeeds           |
| `SOCIAL_IG_CEILING`             | `1000000000`                                  | Instagram follower count treated as saturated (30 pts)                 |
| `SOCIAL_OTHER_MAX`              | `12`                                          | Ceiling for any other single platform                                  |
| `SOCIAL_BREADTH_MAX`            | `6`                                           | Cap on the multi-platform breadth bonus                                |
| `SOCIAL_VERIFIED_BONUS`         | `5`                                           | Flat bonus for a verified account on any platform                      |
| `BATCH_MAX_ITEMS`               | `25`                                          | Hard cap per `/analyze/batch` call                                     |
| `BATCH_CONCURRENCY`             | `3`                                           | Travelers analyzed in parallel in a batch                              |
| `N8N_WEBHOOK_URL`               | `http://localhost:5678/webhook/fame-detector` | Where the UI proxies to                                                |
| `N8N_TIMEOUT_MS`                | `180000`                                      | Budget for the whole workflow run                                      |

---

## Development

### Quality gates

| Command                  | What it does                               |
| ------------------------ | ------------------------------------------ |
| `npm run lint`           | ESLint across the repo                     |
| `npm run lint:fix`       | ESLint with auto-fix                       |
| `npm run format`         | Prettier write                             |
| `npm run format:check`   | Prettier check (CI)                        |
| `npm test`               | Full suite — offline, external APIs mocked |
| `npm run check:secrets`  | Scans tracked files for credentials        |
| `npm run check:workflow` | Validates the n8n graph                    |
| `npm run verify`         | All of the above, in order                 |

CI runs lint, formatting, tests and the secret scan on Node 20 and 22, plus a
separate job that validates the n8n workflow.

### Git hooks

`npm install` installs husky hooks via the `prepare` script:

- **pre-commit** — lint-staged: ESLint `--fix`, Prettier, and a secret scan
  over staged files.
- **pre-push** — the full test suite and a full secret scan.

If this is not a git repo yet:

```bash
git init
npm install          # runs `prepare`, which installs the hooks
```

On Windows the executable bit is not always preserved. If commits skip the
hook silently:

```bash
git update-index --chmod=+x .husky/pre-commit .husky/pre-push
```

### Documentation

- [`docs/ENGINEERING-STANDARDS.md`](docs/ENGINEERING-STANDARDS.md) — the five
  rules, the review checklist, definition of done. Every rule is there
  because its absence caused a real defect here.
- [`docs/TESTING-PLAYBOOK.md`](docs/TESTING-PLAYBOOK.md) — how to write tests
  in this repo and the nock traps that cost real debugging time.

---

## Known limits

- **English-centric.** Wikipedia/Wikidata are queried in English only. Regional
  celebrities with a strong Arabic or French footprint but a thin English
  Wikipedia presence will score low.
- **Google counts are inflated.** `total_results` is capped at 10 points for a
  reason, and can never clear the public-presence gate on its own.
- **NewsAPI's free plan** caps `totalResults` at 100 and blocks `/everything` on
  some plans. The response marks this via `evidence.news.capped` and
  `available: false`; the score renormalises around it.
- **Social discovery works from handles, not names.** Social Analyzer verifies
  _usernames_ across platforms. A handle unrelated to the legal name
  (`@therock`) is only discoverable via the search-results fallback; if the
  search results carry no social links either, the social signal honestly
  reports `available: false` and the score renormalises around it.
- **The social rescue is a name-to-profile match, not an identity.** When a
  name is reopened on social evidence alone, `person.wikidataId` is `null` and
  confidence is `SOCIAL_GATE_CONFIDENCE` (0.7). A distinctive name is good
  evidence; a common one could match the wrong person's 458k-follower account.
  `meta.resolution: "social"` marks exactly these cases — treat them as
  "worth a look" rather than confirmed.
- **Social metrics cost credits.** SocialCrawl bills ~1 credit per profile
  (100 free to start). The 24h per-profile cache keeps repeat travelers free,
  but a fresh 25-traveler batch with three platforms each costs ~75 credits.
  Metrics for platforms whose endpoint shape changes surface as per-platform
  `available: false`, never a crash.
- **Running out of credits is reported, and does not stop the run.** A 402 marks
  the account as exhausted for the process; the social lane is then _excluded_
  from scoring rather than counted as zero, and the result carries a
  `warnings[]` entry. The flag expires after 15 minutes so topping the account
  up heals itself. Batch callers should `await primeCreditState()` once before
  the first row: it reads `GET /v1/credits/balance` (free — the response reports
  `credits_used: 0`) and turns the state into an account-level fact known before
  any work is done, instead of a per-row inference discovered after it.
- **Fame is not the same as importance.** A Nobel-winning scientist and a
  reality-TV star are measured on the same axis: public recognition.
- **Cache is per-process.** Restarting clears it; there's no Redis.

---

## Security

`.env` is git-ignored. **If you have ever pushed live API keys, rotate them** —
SerpAPI and NewsAPI both let you regenerate a key in one click. The endpoint has
no authentication, so keep it on localhost or put it behind a reverse proxy.
