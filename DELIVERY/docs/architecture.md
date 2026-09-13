# Architecture

Technical reference for engineers who will run, modify or extend Fame
Detector. Everything here is derived from the delivered source tree.

---

## 1. Overview

Fame Detector is a **stateless HTTP service** with an optional **n8n
orchestration layer**. There is no application database. The service composes
six external data sources into a single score, and is built so that the
failure of any one source degrades the result rather than breaking the request.

```
Clients ──► n8n (optional) ──► Fame Detector API ──► External data sources
   │                                  ▲
   └──────────────────────────────────┘
        (browser always via the API proxy)
```

Three properties shape the whole design:

1. **Identity before score.** The system decides _who_ the name refers to
   before measuring anything. Scoring an unresolved name would produce a number
   with no referent.
2. **Availability is data.** Every source reports whether it answered. A failed
   source is removed from both the earned total and the maximum, and the score
   is renormalised.
3. **Lanes, not averages.** Fame can live entirely in one evidence lane. The
   aggregation model is built so an absent lane cannot dilute a dominant one.

---

## 2. Components

| Component             | File                                | Responsibility                                               |
| --------------------- | ----------------------------------- | ------------------------------------------------------------ |
| HTTP layer            | `api/server.js`                     | Routes, input parsing, response shaping, batch concurrency   |
| Analysis orchestrator | `api/server.js` → `analyzePerson()` | Sequences the two evidence rounds                            |
| Scoring engine        | `src/scoring/fameScore.js`          | 8 components, lane aggregation, classification               |
| Social scorer         | `src/scoring/socialScore.js`        | Strongest-platform + breadth + verification                  |
| Decision              | `src/scoring/decision.js`           | Threshold → `{ isFamous, action, needsReview }`              |
| Identity resolver     | `services/entityResolver.js`        | Public-presence gate, deterministic resolution, LLM fallback |
| Wikidata client       | `services/wikidata.js`              | Entity search, human filter, social-account claims           |
| Wikipedia client      | `services/wikipedia.js`             | Article search, redirect resolution, pageviews               |
| Search client         | `services/search.js`                | SerpAPI: counts, Knowledge Graph, organic links              |
| News client           | `services/news.js`                  | NewsAPI: article volume                                      |
| Social discovery      | `services/socialAnalyzer.js`        | Wikidata + search + OSINT CLI, layered                       |
| Social metrics        | `services/socialMetrics.js`         | SocialCrawl: followers, verification, likes                  |
| LLM client            | `services/ollama.js`                | Local model, non-throwing in the hot path                    |
| Cache                 | `services/cache.js`                 | In-process TTL `Map`                                         |
| HTTP wrapper          | `utils/http.js`                     | Timeout, retry with backoff, `{ ok: false }` on failure      |
| Name helpers          | `utils/normalize.js`                | Accent- and punctuation-insensitive matching                 |

---

## 3. Data flow

```mermaid
flowchart TD
    A["POST /analyze<br/>{ name }"] --> B["Round 1 — parallel"]
    B --> B1["searchWikidataPeople()"]
    B --> B2["searchWikipedia()"]
    B --> B3["searchPerson() [SerpAPI]"]

    B1 --> C["resolvePerson()"]
    B2 --> C
    B3 --> C

    C --> D{"Public-presence gate<br/>score >= 30?"}
    D -->|"no"| E["rescueViaSocialMedia()"]
    E -->|"reach found"| F["identity, resolution: 'social'"]
    E -->|"nothing found"| G["return not_found"]
    D -->|"yes"| H{"deterministic<br/>resolution?"}
    H -->|"unique / dominant"| I["identity, resolution: 'deterministic'"]
    H -->|"genuinely ambiguous"| J["ask Ollama"]
    J -->|"ok"| K["identity, resolution: 'model'"]
    J -->|"unavailable"| L["identity, resolution: 'fallback'<br/>status: ambiguous"]

    F --> M{"confidence >= 0.7?"}
    I --> M
    K --> M
    M -->|"no"| N["return ambiguous<br/>(no score)"]
    M -->|"yes"| O["Round 2 — parallel"]

    O --> O1["Wikipedia (canonical name)"]
    O --> O2["SerpAPI (canonical name)"]
    O --> O3["NewsAPI"]
    O --> O4["Social discovery"]

    O4 --> P["SocialCrawl metrics"]
    O1 --> Q["Wikipedia pageviews"]

    O1 --> R["calculateFameScore()"]
    O2 --> R
    O3 --> R
    P --> R
    Q --> R

    R --> S["makeDecision()"]
    S --> T["Response"]
```

### Round 1 — identity discovery

Three calls in parallel: Wikidata entity search, Wikipedia full-text search,
and SerpAPI. These establish whether the name refers to a real, publicly
documented person.

### Round 2 — evidence for the resolved name

Once the canonical name is known, evidence is fetched _for that name_. When
the resolver did not rename the person, round-1 results are reused rather than
re-requested — this saves two of SerpAPI's 100 monthly calls per analysis.

### The response object

| Field               | Contents                                                                     |
| ------------------- | ---------------------------------------------------------------------------- |
| `status`            | `famous` · `not_famous` · `ambiguous` · `not_found`                          |
| `input`             | Echo of the parsed name                                                      |
| `person`            | Canonical name, Wikidata Q-id, aliases, professions, description, confidence |
| `social`            | Per-platform handles with measured metrics, or `null`                        |
| `socialScore`       | 0–35, or `null` when unavailable                                             |
| `socialDiagnostics` | Why discovery found what it found — blocked platforms, Wikidata state        |
| `fame`              | Score, classification, coverage, reliability, per-component breakdown, lanes |
| `decision`          | `isFamous`, threshold, `action` (`FLAG`/`PASS`/`REVIEW`), `needsReview`      |
| `evidence`          | Trimmed source payloads: article titles, headlines, Wikidata candidates      |
| `meta`              | `resolution`, `publicPresenceScore`, `durationMs`                            |
| `reason`            | Human-readable explanation of the identity decision                          |

`status: "ambiguous"` deliberately carries `fame: null`. If the system cannot
agree on _who_ the person is, a number would imply confidence it does not
have.

---

## 4. Identity resolution

`resolvePerson()` proceeds through four stages.

### Stage 1 — the public-presence gate

`assessPublicPresence()` scores encyclopedic evidence only:

| Evidence                                                      | Points |
| ------------------------------------------------------------- | ------ |
| A Wikidata **human** entity matches the name (label or alias) | +40    |
| A Wikipedia article title matches the name                    | +30    |
| A Google Knowledge Graph panel exists                         | +30    |
| ≥ 100 000 Google results                                      | +10    |
| ≥ 10 000 Google results                                       | +5     |

Threshold: `PUBLIC_PRESENCE_THRESHOLD` (default **30**).

The search-count nudge is capped at 10 on purpose — Google's `total_results`
is heavily inflated, so it can never clear the gate alone.

> **Architectural note.** This gate consults **no** social evidence. Someone
> famous purely on social media — no article, no Knowledge Graph panel, no
> Wikidata entry — can reach at most 10 and is rejected. See §4.5.

### Stage 2 — deterministic resolution

Fast path, no LLM:

- **Exactly one Wikidata human match** → confidence 0.95 if a matching
  Wikipedia article corroborates, otherwise 0.9.
- **Several matches, one dominant** (≥ 5× the runner-up's language-edition
  count) → confidence 0.85, with the counts quoted in `reason`.
- **No Wikidata match, but a Wikipedia title and a Knowledge Graph panel
  agree** → confidence 0.8.
- **Wikipedia title only** → confidence 0.75.
- **Several matches, no dominant one** → `null`, fall through to the LLM.

### Stage 3 — LLM disambiguation

Only reached when the evidence is genuinely ambiguous. A structured prompt
presents the top 5 Wikidata candidates (with language-edition counts), other
Wikidata hits, and Wikipedia and Google snippets, and asks for a single JSON
object. Instructions explicitly forbid inventing facts or merging two people
without evidence.

`temperature: 0`, `num_predict: 300`, `format: "json"`. The response is parsed
by extracting the first balanced `{...}` — models frequently wrap JSON in a
sentence even when told not to.

### Stage 4 — graceful fallback

If the model is unreachable, the most notable Wikidata candidate is chosen at
confidence 0.6 and `status: "ambiguous"`, with the model's error quoted in
`reason`. The request succeeds; it does not pretend to be certain.

### Stage 5 — the social rescue

If the gate rejects the name, `rescueViaSocialMedia()` runs discovery anyway
and reopens the case when:

- the strongest measured account has ≥ `SOCIAL_GATE_MIN_FOLLOWERS`
  (25 000), **or**
- any discovered account is **verified** (a tick is sufficient on its own).

It returns `resolution: "social"`, `wikidataId: null`, confidence
`SOCIAL_GATE_CONFIDENCE` (0.7). The profiles and metrics it fetched are reused
by the main flow, so a rescued analysis costs nothing extra.

The cost is deliberately narrow: this path only runs for names the gate was
already about to discard, so a bulk run does not pay for it on every private
individual.

---

## 5. Scoring

### 5.1 Components

Eight components, each reporting `{ points, available }`:

| Key                  | Max | Availability test         |
| -------------------- | --- | ------------------------- |
| `wikipediaPresence`  | 3   | Wikipedia search answered |
| `wikipediaPageviews` | 17  | Pageviews call answered   |
| `newsCoverage`       | 15  | NewsAPI answered          |
| `searchPresence`     | 10  | SerpAPI answered          |
| `knowledgeGraph`     | 5   | SerpAPI answered          |
| `wikidataNotability` | 5   | Wikidata answered         |
| `identityConfidence` | 10  | Always                    |
| `socialPresence`     | 35  | Social metrics answered   |

Counts are **log-normalised**, not bucketed. Fame signals span orders of
magnitude; `log10(value) / log10(reference)` keeps the low end readable.

### 5.2 Renormalisation

```mermaid
flowchart LR
    A["8 components<br/>total 100"] --> B{"source answered?"}
    B -->|"yes"| C["points counted<br/>max added to denominator"]
    B -->|"no"| D["component excluded<br/>added to degradedSources"]
    C --> E["coverage = maxAvailable / activeMax"]
    D --> E
    E --> F{"coverage >= 0.5"}
    F -->|"yes"| G["reliable: true"]
    F -->|"no"| H["reliable: false<br/>needsReview: true"]
```

Components switched off by configuration (`SOCIAL_ENABLED=false`) are removed
from the denominator too. They are **not** listed as degraded — the instrument
is deliberately smaller, not broken.

### 5.3 Lane aggregation

The media components and the social signal are each normalised to a
percentage, then combined:

```
primary   = max(mediaPct, socialPct)
secondary = min(mediaPct, socialPct)
score     = primary + (100 - primary) × (secondary / 100) × CROSS_LANE_BONUS
```

`CROSS_LANE_BONUS` defaults to **0.35**.

**Why not a weighted average?** Consider an influencer with 458 000 verified
Instagram followers and no Wikipedia article: roughly 25 % on media, 73 % on
social. Averaging produced **28** — below the fame threshold, i.e. "not
famous" for someone with a very large audience. The lane model gives **77**.

The bonus shrinks as the primary approaches 100, so being strong in both lanes
adds something without saturating everyone at 100. When social is unavailable
the media lane _is_ the score.

The response exposes `fame.lanes: { media, social }` — the first thing to look
at when a score looks wrong.

### 5.4 Social scoring

Two structural decisions:

**The strongest platform drives the result.** The previous model summed
platforms against a fixed raw maximum, capping any single platform at 60 % of
the signal. Since most real fame is concentrated on one platform, that was
backwards. Now the best platform sets the score and the others add bounded
breadth.

**Smooth curves, not step tiers.** A tier table gave a 999 999-follower
account the same score as a 1 000-follower one, then jumped a whole band at
the boundary.

```
instagram  → log-scaled to SOCIAL_IG_CEILING      → 0–30
other      → log-scaled to 100M (or 1B likes)     → 0–12 each
breadth    → min(sum of the rest, SOCIAL_BREADTH_MAX) → 0–6
verified   → flat SOCIAL_VERIFIED_BONUS               → 0 or 5
                                            raw max  = 41
points = round(raw / rawMax × 35)
```

### 5.5 Classification

| Score | Band                  |
| ----- | --------------------- |
| ≥ 90  | `global_fame`         |
| ≥ 75  | `highly_famous`       |
| ≥ 60  | `famous`              |
| ≥ 40  | `notable`             |
| ≥ 20  | `limited_recognition` |
| < 20  | `unknown`             |

`FAME_THRESHOLD` (default 60) is defined once in config and used everywhere —
the decision engine, the classification bands and the n8n branch all read the
same number.

---

## 6. Social discovery

Three sources, layered strongest-first.

```mermaid
flowchart TD
    A["findSocialProfiles(name, searchResults, {wikidataId})"] --> B{"Q-id available?"}
    B -->|"yes"| C["Wikidata social claims<br/>P2002 P2003 P7085 P6634 P2397<br/>confidence 0.95"]
    B -->|"no"| D["skip"]
    C --> E["Handles from SerpAPI organic links<br/>confidence 0.65"]
    D --> E
    E --> F{"SOCIAL_ANALYZER_HOME set?"}
    F -->|"yes"| G["Social Analyzer CLI<br/>verifies candidate usernames"]
    F -->|"no"| H["skip"]
    G --> I["Merge + corroborate"]
    H --> I
    I --> J{"multiple candidates<br/>on one platform?"}
    J -->|"yes"| K["Ollama picks;<br/>highest confidence if unavailable"]
    J -->|"no"| L["single winner"]
    K --> M["profiles"]
    L --> M
```

### Source ranks

| Source          | Rank | Confidence | Notes                                                                                    |
| --------------- | ---- | ---------- | ---------------------------------------------------------------------------------------- |
| Wikidata claim  | 3    | 0.95       | Curated and sourced. A corroborating lower source adds +0.1 but can never contradict it. |
| Social Analyzer | 2    | derived    | `scanQuality` gate × `nameAffinity`                                                      |
| Search result   | 1    | 0.65       | A handle ranking for a query on the person's full name                                   |

**Deprecated Wikidata claims are discarded.** They record accounts the person
no longer uses and look entirely plausible — one former head of state's
deprecated X value is the _office_ account, not the person's. Preferred-rank
claims sort to the front.

**P2397 is a YouTube channel ID, not a handle.** It is carried as `channelId`
and passed straight to SocialCrawl, which resolves it and returns the
`@handle`.

### Anti-bot interstitials

Instagram, TikTok and LinkedIn answer every anonymous request with the same
interstitial. Social Analyzer reports these as _detections_. They are filtered
by page title (`WALL_TITLES`) before scoring, and `scanQuality()` acts as a
gate on how far the scrape got — never as a multiplier on name similarity,
because the tool reports the same rate for a real profile and for a blocked
page.

### Diagnostics

Every response carries `socialDiagnostics`:

```json
{
  "wallPagesRejected": 0,
  "unknown": 1,
  "failed": 0,
  "blockedPlatforms": [],
  "wikidata": {
    "id": "Q10738",
    "requested": true,
    "platforms": ["instagram", "tiktok", "twitter", "youtube"],
    "deceased": false
  }
}
```

Without this, "the platform blocked us" and "this person has no accounts" are
indistinguishable — and the score would silently treat the former as zero
followers.

---

## 7. n8n workflows

Both workflows are thin orchestration: parse input, call the API, branch on the
verdict, respond. **All logic lives in the API.**

### Fame Detector — logical stages

```mermaid
flowchart LR
    A["Webhook<br/>POST /fame-detector"] --> B["Parse Name<br/>normalise input or throw"]
    B --> C["Analyze Person<br/>POST /analyze<br/>300s, retry x2"]
    C -->|"success"| D{"Is Famous?<br/>decision.isFamous"}
    C -->|"error"| G["API Error<br/>verdict: ERROR"]
    D -->|"true"| E["Build Famous Alert<br/>verdict: FAMOUS"]
    D -->|"false"| F["Build Pass Result<br/>NOT_FAMOUS / AMBIGUOUS / NOT_FOUND"]
    E --> H["Respond"]
    F --> H
    G --> H
```

**Stage purposes:**

- **Parse Name** — accepts `{name}` or `{firstName,lastName}`. Throws a
  readable error if neither works, so a malformed caller gets an explanation
  rather than a downstream crash.
- **Analyze Person** — `neverError: true` means an API 4xx/5xx arrives as data
  on the _success_ output; the `onError: continueErrorOutput` second branch
  catches transport failures (connection refused, timeout). Together they
  cover "the API answered badly" and "the API was not there".
- **Is Famous?** — the single branch point, on `decision.isFamous`.
- **Build Famous Alert / Build Pass Result** — add `verdict`, a human-readable
  `message`, and `needsReview`. `includeOtherFields: true`, so the full API
  payload passes through untouched.
- **API Error** — guarantees the caller always receives a JSON object with a
  `verdict`, even when the API is unreachable.
- **Respond** — returns the body. Without it the webhook would hang until
  timeout.

### Traveler Batch Check — logical stages

`Webhook (POST /traveler-check)` → **Parse Batch** (accepts an array,
`{travelers|names|people}`, or a single `{name}`; enforces the 25-item cap) →
**Analyze Batch** (`POST /analyze/batch`, 900 s, retry ×2) → **Build Batch
Summary** (adds a one-line tally) or **API Error** → **Respond**.

### Why the timeout relationship matters

`Analyze Batch` allows 900 000 ms. The API processes a batch with
`BATCH_CONCURRENCY = 3`, so the worst case is
`ceil(BATCH_MAX_ITEMS / BATCH_CONCURRENCY) × SOCIAL_ANALYZER_TIMEOUT_MS`
= `ceil(25/3) × 45 s` = **405 s**, well inside the budget. Raising
`SOCIAL_ANALYZER_TIMEOUT_MS` without raising the n8n timeout risks the node
timing out, n8n replaying the batch, and the SerpAPI quota being spent twice.

---

## 8. Error handling

Three layers, each with a distinct job.

```mermaid
flowchart TD
    A["External call"] --> B["utils/http.js<br/>timeout + retry w/ backoff"]
    B -->|"permanent failure"| C["{ ok: false, error }<br/>never throws"]
    C --> D["service returns<br/>available: false + reason"]
    D --> E["component excluded from<br/>earned AND max"]
    E --> F["score renormalised<br/>coverage recomputed"]
    F --> G{"coverage >= 0.5?"}
    G -->|"no"| H["reliable: false<br/>needsReview: true"]
    G -->|"yes"| I["normal result"]
```

### Layer 1 — the HTTP wrapper

Every outbound request passes through `utils/http.js`:

- a timeout is **always** set (axios has none by default),
- retryable statuses (408, 425, 429, 500, 502, 503, 504) and codes
  (ECONNRESET, ECONNABORTED, ETIMEDOUT, EAI_AGAIN) are retried with
  exponential backoff plus jitter, up to `HTTP_MAX_RETRIES`,
- a permanent failure returns `{ ok: false, error: { status, message } }`.
  **It never throws.**

This is the single reason one dead API cannot abort an analysis.

### Layer 2 — services report availability

Each service returns a uniform shape with `available` and `error`. Failures
are **never cached** — a network blip must not be remembered as "this person
has no accounts". A 404 from SocialCrawl _is_ cached, because a missing
account is a real answer.

### Layer 3 — the scorer renormalises

Unavailable components leave both the earned total and the maximum, and
`coverage` recomputes. Below 50 % coverage, `needsReview` becomes true.

### Caching

An in-process TTL `Map` protects API quotas:

| Key pattern                                           | TTL           | Why                                                        |
| ----------------------------------------------------- | ------------- | ---------------------------------------------------------- |
| `serpapi:*`, `newsapi:*`, `wikipedia:*`, `wikidata:*` | 6 h (default) | SerpAPI's free tier is 100/month                           |
| `socialmetrics:*`                                     | 24 h          | Follower counts move slowly; SocialCrawl bills per profile |
| `socialprofiles:*`                                    | 6 h           | Discovery is deterministic per name                        |
| `wikidata:social:*`                                   | 6 h           | Cached even when empty — empty is the common case          |

Per-process and in-memory. A restart clears it.

---

## 9. Concurrency and bulk processing

`POST /analyze/batch` uses a bounded worker pool (`mapLimit`):

- `BATCH_MAX_ITEMS` (25) hard cap, rejected with 400 above it.
- `BATCH_CONCURRENCY` (3) travellers in flight at once.
- **Input order is preserved** — results are written into a pre-sized array by
  index, not appended.
- A traveller that cannot be parsed appears in `errors`; the rest continue.
- A traveller that throws during analysis appears in `errors` with its raw
  input; the rest continue.

Accepts a bare array, `{travelers}`, `{names}` or `{people}`, with entries as
either `"Full Name"` strings or `{firstName, lastName}` objects.

---

## 10. External API inventory

| Service     | Endpoint                                                           | Auth                  | Used for                                                        |
| ----------- | ------------------------------------------------------------------ | --------------------- | --------------------------------------------------------------- |
| Wikidata    | `https://www.wikidata.org/w/api.php`                               | none                  | `wbsearchentities`, `wbgetentities` (claims, sitelinks, labels) |
| Wikipedia   | `https://en.wikipedia.org/w/api.php`                               | none                  | `list=search`, redirect resolution                              |
| Wikimedia   | `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/` | none                  | Monthly article traffic                                         |
| SerpAPI     | `https://serpapi.com/search.json`                                  | `api_key` query param | Google counts, Knowledge Graph, organic links                   |
| NewsAPI     | `https://newsapi.org/v2/everything`                                | `apiKey` query param  | Article volume, quoted query                                    |
| SocialCrawl | `https://www.socialcrawl.dev/v1/{platform}/{path}`                 | `x-api-key` header    | Followers, verification, likes                                  |
| Ollama      | `http://localhost:11434/api/generate`                              | none (local)          | Identity and handle disambiguation                              |

**Per-analysis external call count** (typical, all sources enabled, cache
cold): 1 Wikidata search + up to 2 `wbgetentities` batches + 1 Wikipedia
search + 1 redirect resolution + 1 pageviews + 1 SerpAPI + 1 NewsAPI + 1–5
SocialCrawl. Social discovery with the OSINT CLI adds one CLI invocation.

A `User-Agent` is sent on every request. Wikimedia requires a descriptive one
with a real contact address.

---

## 11. AI / LLM components

**Model:** Ollama, `llama3.1:8b` by default, `temperature: 0`,
`num_predict: 300`, `format: "json"`.

**Where it is used — two narrow decisions only:**

1. **Identity disambiguation** (`entityResolver.js`) — choosing between
   several surviving Wikidata candidates.
2. **Social-account disambiguation** (`socialAnalyzer.js`) — choosing between
   several candidate accounts on one platform.

**Where it is deliberately not used:** scoring, thresholding, or any decision
where deterministic evidence exists. If the evidence is unambiguous the model
is never called.

**Robustness:**

- `safeAskOllama()` never throws; it returns `{ ok: false, error }`.
- Output is parsed by extracting the first balanced `{...}`, so a model that
  wraps JSON in prose still works.
- Results are sanitised: confidence clamped to 0–1 and defaulted to 0.3 when
  absent, string arrays filtered and length-capped, canonical name falling back
  to the input.
- Every prompt instructs the model to use only supplied evidence and not to
  invent facts.

**Data sent to the model:** the name being analysed, Wikidata candidate labels
and descriptions with language-edition counts, and Wikipedia/Google titles and
snippets. The model runs **locally** — none of this leaves the host.

---

## 12. Frontend

A single-page interface in `public/`, served statically by Express.

```mermaid
flowchart LR
    A["Browser"] -->|"POST /api/check?via=n8n"| B["Fame Detector API"]
    B -->|"server-side POST"| C["n8n webhook"]
    C -->|"POST /analyze"| B
    A -->|"POST /api/check?via=api"| D["analyzePerson() directly"]
```

**The browser must not call n8n directly.** n8n answers a CORS preflight with
`Access-Control-Allow-Methods: OPTIONS`, so a browser POST is rejected. The API
proxies server-side, which also keeps the n8n URL off the client.

The `?via=` toggle is a diagnostic: if the n8n route fails and the API route
succeeds, the fault is in n8n, not the analyzer.

The UI shows a status pill (`/health` polling), a progress sequence during
analysis, and a result card with the score, lanes, per-signal breakdown,
discovered social accounts and diagnostics. All interpolated values are HTML
escaped.

---

## 13. Dependency notes

Only three runtime dependencies — axios, dotenv, express. Everything else
(timeouts, retries, caching, logging, name normalisation) is implemented in
`utils/` and `services/`, which keeps the upgrade surface small.

`spawn` is used for the optional Social Analyzer CLI (`shell: true`,
`windowsHide: true`), with a hard timeout that kills the child. Output is
parsed with a brace-matching extractor, because the tool prints log lines
before its JSON and the previous "last `\n{`" heuristic failed intermittently
on Windows.

The CLI runner is swappable via `__setRunner()` — the tests inject a stub, so
no real subprocess runs during the test suite.
