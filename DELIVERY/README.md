# Fame Detector

**Version 1.0.0** · Node.js HTTP service + n8n orchestration · delivery package

> This README is the entry point for the delivery package. It is written for a
> developer or technical employee receiving the project for the first time.
> The developer-oriented reference docs live in [`docs/`](docs/), and the
> company handover document is [`PROJECT-HANDOVER.md`](PROJECT-HANDOVER.md).

---

## Project Overview

Fame Detector answers one question about one person:

> **Given a name, is this a publicly recognisable figure — and how confident can we be?**

It takes a person's name and returns a **0–100 public-recognition score**, a
classification band, a yes/no verdict, and a full breakdown of the evidence
that produced it.

### The business problem

Group-travel and air-freight operations routinely need to know whether a name
on a manifest belongs to someone with a significant public profile. Doing this
by hand means a person opening a browser and checking half a dozen sources per
name — slow, inconsistent, and impossible to audit after the fact.

Fame Detector replaces that with one HTTP call. It is built for **bulk**
screening (up to 25 names per request, processed concurrently) and for being
driven by n8n so the check can be dropped into a larger operational workflow.

### Design principle: measure recognition, not importance

The score measures **public recognition**. A Nobel Prize–winning scientist and
a reality-TV contestant are measured on the same axis. The system makes no
judgement about merit, and it does not attempt to.

A second principle shapes everything else: **a source that fails must not look
like a source that answered "no"**. If NewsAPI is down, its 15 points come out
of _both_ the earned total and the maximum, and the score is renormalised. An
expired key can no longer silently push famous people below the threshold.

---

## Features

**Identity resolution first.** Before scoring, the system decides _who_ the
name refers to. Wikidata is searched for human entities (instance-of = human),
matched on label **and aliases**, so "The Rock" resolves to Dwayne Johnson.
Multiple surviving candidates go to a local LLM; if the LLM is unreachable the
system falls back deterministically and says so in the response.

**Eight weighted media signals.**

| Signal                   | Max | Notes                                                  |
| ------------------------ | --- | ------------------------------------------------------ |
| Social media presence    | 35  | Followers, verification, engagement across 5 platforms |
| Wikipedia pageviews      | 17  | Log-scaled over a 12-month window                      |
| News coverage            | 15  | Log-scaled over a 30-day window                        |
| Search presence          | 10  | Deliberately low weight — Google counts are noisy      |
| Identity confidence      | 10  | How sure we are we scored the right person             |
| Google Knowledge Graph   | 5   | Binary                                                 |
| Wikidata human entity    | 5   | Binary                                                 |
| Wikipedia article exists | 3   | Binary                                                 |

**Three-source social account discovery.** Wikidata's curated social-account
claims (`P2002`/`P2003`/`P7085`/`P6634`/`P2397`), handles extracted from search
results, and the optional Social Analyzer OSINT tool — layered strongest-first,
with corroboration between sources raising confidence.

**Lane-based aggregation.** The media signals and the social signal are each
normalised to a percentage, and the stronger lane carries the score. A plain
weighted average let an absent media footprint dilute a large social audience
into irrelevance.

**A second chance for social-only fame.** The public-presence gate only counts
encyclopedic evidence (Wikidata / Wikipedia / Knowledge Graph), so someone
famous purely on social media used to be discarded before discovery ran. When
the gate is about to reject a name, discovery runs anyway and the case is
reopened if measurable reach exists.

**Graceful degradation everywhere.** Every external call is retried with
exponential backoff and returns `{ ok: false }` rather than throwing. One dead
API degrades the score; it never breaks the request.

**Bulk processing.** `POST /analyze/batch` accepts up to 25 travellers per
call with bounded concurrency. Individual failures are collected into an
`errors` array without aborting the batch.

**Two n8n workflows.** A single-person check and a batch traveller check, both
webhook-triggered with structured error paths.

**A browser UI.** A single-page interface served from the API, with a
service-status indicator and a route toggle so an operator can tell "n8n is
broken" apart from "the analyzer is broken".

---

## Technology Stack

| Technology                | Version                                                   | Purpose                                                |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| Node.js                   | ≥ 18 (developed and tested on 22.22.2; CI matrix: 20, 22) | Runtime                                                |
| Express                   | ^5.2.1                                                    | HTTP API and static UI hosting                         |
| Axios                     | ^1.20.0                                                   | All outbound HTTP, with retry and timeout wrapper      |
| dotenv                    | ^17.4.2                                                   | `.env` loading                                         |
| n8n                       | 2.29.10 (validated against)                               | Workflow orchestration, webhook triggers               |
| Wikidata Action API       | —                                                         | Human-entity search, notability, curated social claims |
| Wikipedia Action API      | —                                                         | Article existence and full-text search                 |
| Wikimedia Pageviews API   | —                                                         | Monthly article traffic                                |
| SerpAPI                   | —                                                         | Google result counts, Knowledge Graph, organic links   |
| NewsAPI                   | —                                                         | Recent news volume                                     |
| SocialCrawl               | —                                                         | Social follower counts and verification                |
| Social Analyzer           | 2.0.32 (optional)                                         | OSINT username verification across platforms           |
| Ollama                    | llama3.1:8b (configurable)                                | Local LLM for ambiguous identity resolution            |
| node:test + nock          | Node built-in / ^14.0.17                                  | Unit and contract testing                              |
| ESLint + Prettier + Husky | ^9.39.5 / ^3.9.6 / ^9.1.7                                 | Linting, formatting, git hooks                         |

**No database.** The service is stateless. It holds an in-process TTL cache
(`Map`) to protect API quotas; restarting the process clears it. n8n maintains
its own SQLite database for workflow and execution storage.

---

## Requirements

### Runtime

| Requirement      | Detail                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Operating system | Windows, macOS or Linux. Developed on Windows 11; the n8n launcher scripts ship in both `.ps1` and `.sh` forms. |
| Node.js          | ≥ 18. CI runs 20 and 22.                                                                                        |
| npm              | Ships with Node.                                                                                                |
| Disk             | Under 50 MB for dependencies, excluding `node_modules` of the optional Social Analyzer checkout.                |
| Network          | Outbound HTTPS to Wikidata, Wikipedia, Wikimedia, SerpAPI, NewsAPI and SocialCrawl.                             |

### External services and accounts

| Service                          | Required          | What breaks without it                                                                                                          |
| -------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| SerpAPI                          | Recommended       | Search presence (10), Knowledge Graph (5) and the entire public-presence gate collapse. **Most names will return `not_found`.** |
| NewsAPI                          | Recommended       | News coverage (15) is excluded and the score renormalises.                                                                      |
| SocialCrawl                      | Optional          | Social handles are still discovered, but follower counts are absent, so the social score degrades to unavailable.               |
| Wikidata / Wikipedia / Wikimedia | No account needed | Free. A descriptive `User-Agent` is required by policy.                                                                         |
| Ollama                           | Optional          | Ambiguous names fall back to the most notable Wikidata candidate, labelled `resolution: "fallback"`.                            |
| Social Analyzer                  | Optional          | One of three discovery sources is lost; the other two still work.                                                               |

### AI models

Ollama with `llama3.1:8b` (default). The LLM is used for **narrow,
well-scoped decisions only**: choosing between several candidate identities,
and choosing between several candidate social accounts on one platform. It is
never used to invent facts, and every prompt instructs it to use only supplied
evidence.

---

## Architecture

```mermaid
flowchart TB
    subgraph clients["Clients"]
        UI["Browser UI<br/>(public/index.html)"]
        EXT["External caller<br/>(curl, system, n8n)"]
    end

    subgraph orchestration["n8n (port 5678)"]
        WF1["Workflow: Fame Detector<br/>POST /webhook/fame-detector"]
        WF2["Workflow: Traveler Batch Check<br/>POST /webhook/traveler-check"]
    end

    subgraph api["Fame Detector API (Express, port 3000)"]
        PROXY["POST /api/check<br/>(browser-facing proxy)"]
        CORE["analyzePerson()"]
        GATE["Public-presence gate<br/>+ social rescue"]
        RESOLVE["Identity resolution"]
        DISCOVER["Social discovery"]
        SCORE["Scoring engine"]
    end

    subgraph external["External services"]
        WD[("Wikidata<br/>Action API")]
        WP[("Wikipedia<br/>+ Pageviews")]
        SERP[("SerpAPI<br/>Google + KG")]
        NEWS[("NewsAPI")]
        SC[("SocialCrawl")]
    end

    subgraph local["Local / optional"]
        SA["Social Analyzer<br/>(CLI, optional)"]
        OL["Ollama<br/>llama3.1:8b"]
    end

    UI -->|"via=n8n (default)"| PROXY
    UI -->|"via=api"| CORE
    PROXY --> WF1
    EXT -->|"POST /analyze"| CORE
    EXT -->|"POST /analyze/batch"| CORE
    EXT --> WF1
    EXT --> WF2

    WF1 -->|"POST /analyze"| CORE
    WF2 -->|"POST /analyze/batch"| CORE

    CORE --> GATE
    GATE --> RESOLVE
    RESOLVE --> DISCOVER
    DISCOVER --> SCORE

    CORE --> WD
    CORE --> WP
    CORE --> SERP
    CORE --> NEWS
    DISCOVER --> SC
    DISCOVER --> SA
    RESOLVE -.->|"ambiguous only"| OL
    DISCOVER -.->|"multiple candidates only"| OL
```

**In words:** the browser never talks to n8n directly — n8n answers a CORS
preflight with `Access-Control-Allow-Methods: OPTIONS`, so a browser POST never
gets off the ground. The UI posts to `/api/check` on the API, which forwards to
n8n **server-side**. `?via=api` skips n8n entirely, which is the fastest way to
tell an orchestration fault from an analyzer fault.

---

## Quick Start

The shortest reliable path from a clean checkout to a successful analysis.

```bash
# 1. Install
npm install

# 2. Configure — minimum: a SerpAPI key
cp .env.example .env
#    then edit .env and set SERPAPI_KEY=...

# 3. Start everything (Ollama + API + n8n), each in its own window
npm run start:all
#    or just the API:  npm start

# 4. Verify it is alive
curl --noproxy '*' http://localhost:3000/health
```

`npm run start:all:dry` reports what would start without starting anything.
Use `--noproxy '*'` whenever `HTTP_PROXY` is set — otherwise localhost calls
are sent to the proxy and time out even though the server is healthy. `RUN.md`
in the project root is the short version of these steps.

```bash
# 5. Run one analysis
curl -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
```

A successful response is a JSON object beginning:

```json
{
  "status": "famous",
  "person": { "canonicalName": "Dwayne Johnson", "wikidataId": "Q10738" },
  "fame": {
    "score": 98,
    "classification": "global_fame",
    "lanes": { "media": 89, "social": 97 }
  },
  "decision": { "isFamous": true, "threshold": 60, "action": "FLAG" }
}
```

Full worked examples are in [`examples/`](examples/).

> **The n8n workflows are optional for the quick start.** The API is fully
> usable on its own. Add n8n when you want webhook orchestration or batch
> scheduling — see [`docs/setup.md`](docs/setup.md).

---

## Project Structure

```
fame-detector/
├── api/
│   └── server.js            Express app, all HTTP routes, the analysis
│                            orchestration, response shaping
├── src/
│   ├── config.js            Single source of truth for every tunable
│   └── scoring/
│       ├── fameScore.js     8 components, lane aggregation, classification
│       ├── socialScore.js   Social signal: strongest platform + breadth
│       └── decision.js      Threshold → { isFamous, action, needsReview }
├── services/
│   ├── entityResolver.js    Public-presence gate, identity resolution, LLM
│   ├── wikidata.js          Entity search, human filter, social claims
│   ├── wikipedia.js         Article search, redirect resolution, pageviews
│   ├── search.js            SerpAPI: result counts, KG panel, organic links
│   ├── news.js              NewsAPI: recent article volume
│   ├── socialAnalyzer.js    Discovery: Wikidata + search + OSINT CLI
│   ├── socialMetrics.js     SocialCrawl: followers, verification, likes
│   ├── ollama.js            Local LLM client (non-throwing in the hot path)
│   └── cache.js             In-process TTL cache
├── utils/
│   ├── http.js              Every outbound call: timeout, retry, {ok:false}
│   ├── logger.js            Level-filtered console logger
│   └── normalize.js         Accent/punctuation-insensitive name matching
├── n8n/
│   ├── fame-detector.json       Single-person workflow (8 nodes)
│   └── traveler-workflow.json   Batch traveller workflow (6 nodes)
├── public/                  Browser UI: index.html, app.js, styles.css, logo
├── scripts/
│   ├── check-secrets.js     Credential scanner (wired into git hooks + CI)
│   ├── validate-workflow.js n8n graph validation before import
│   ├── start-n8n.{sh,ps1}   Launcher for the local n8n install
│   ├── start-all.ps1        Starts Ollama + API + n8n (`npm run start:all`)
│   ├── publish-workflow.ps1 Activate / deactivate a workflow via the CLI
│   ├── benchmark.js         Comparison table over a fixed name set
│   └── smoke.js             End-to-end check that bypasses HTTP
├── tests/                   16 test files, 213 tests (node:test + nock)
├── docs/                    Engineering standards, testing playbook,
│                            social-discovery diagnosis
└── .env.example             Every configurable variable, documented
```

---

## Documentation

| Document                                             | Audience              | Contents                                                                     |
| ---------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------- |
| [`PROJECT-HANDOVER.md`](PROJECT-HANDOVER.md)         | Management, tech lead | Scope, components, credentials ownership, deployment, readiness summary      |
| [`docs/architecture.md`](docs/architecture.md)       | Engineers             | Component design, data flow, scoring model, error handling, Mermaid diagrams |
| [`docs/setup.md`](docs/setup.md)                     | Engineers / DevOps    | Clean-machine install, n8n setup, workflow import, verification              |
| [`docs/configuration.md`](docs/configuration.md)     | Engineers / DevOps    | Every environment variable and n8n setting                                   |
| [`docs/user-guide.md`](docs/user-guide.md)           | End users             | How to run a check, how to read the result, what to do on failure            |
| [`docs/troubleshooting.md`](docs/troubleshooting.md) | Support / on-call     | Problem → cause → diagnosis → solution                                       |
| [`docs/testing.md`](docs/testing.md)                 | Engineers             | Existing suite, how to run it, recommended test matrix                       |
| [`docs/security.md`](docs/security.md)               | Security / DevOps     | Secret management, data sent externally, production hardening                |
| [`docs/maintenance.md`](docs/maintenance.md)         | Engineers / DevOps    | Dependency updates, key rotation, monitoring, backups                        |
| [`examples/`](examples/)                             | Everyone              | Sanitised request/response pairs                                             |
| [`workflows/`](workflows/)                           | n8n administrator     | Exported workflow JSON, ready to import                                      |

---

## Quality gates

The project enforces its own standards before code ships:

```bash
npm run verify
```

Runs, in order: ESLint → Prettier check → 213 tests → secret scan → n8n
workflow validation.

CI runs the same steps (`check:workflow` as a separate job). Git hooks run a
subset, and are only active after `git init && npm install`:

| Hook         | Runs                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | `lint-staged`: ESLint `--fix` + Prettier on staged `.js`; Prettier on staged `.json`/`.md`/`.yml`; `check-secrets` on every staged file |
| `pre-push`   | `npm test` + `npm run check:secrets`                                                                                                    |

> The delivered tree is **not** a git repository, so both hooks are inert
> until you run `git init && npm install`.

---

## Licence and provenance

`TODO — Requires confirmation.` The delivered source tree contains no
`LICENSE` file. Licensing terms must be agreed between the parties before
distribution.

---

_Every statement in this document is derived from the delivered source tree.
Anything that could not be determined from the code is marked
`TODO — Requires confirmation.`_
