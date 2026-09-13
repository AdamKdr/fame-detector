# Examples

Every file in `responses/` is a **real, unedited response** captured from a
running instance of this project on 2026-09-01. Nothing here is hand-written
or illustrative.

What was removed before capture, and why:

| Removed                                                                          | Reason                                                                                                         |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `evidence.wikipedia.topResults[].snippet` and `evidence.search.topResults[].url` | Third-party page text and URLs. Only the article **titles** are kept, which is what the scoring actually uses. |
| Results beyond the first 3 in `topResults`, `wikidata.top`, `news.topHeadlines`  | Keeps the files readable; the arrays are longer in real responses.                                             |
| Any `.raw` payload inside `evidence.social.metrics.platforms.*`                  | Raw upstream payloads; not part of the contract.                                                               |
| All API keys, tokens and credentials                                             | No credential appears in any file in this package.                                                             |

What was **not** changed: every score, breakdown, coverage figure, lane value,
classification, verdict and status string is exactly what the service returned.

## Requests

| File                                   | Endpoint                             | Notes                                          |
| -------------------------------------- | ------------------------------------ | ---------------------------------------------- |
| `requests/analyze-single.json`         | `POST /analyze`                      | Single `name` field; split on the first space. |
| `requests/analyze-single-split.json`   | `POST /analyze`                      | Explicit `firstName` + `lastName`.             |
| `requests/analyze-batch.json`          | `POST /analyze/batch`                | Up to `BATCH_MAX_ITEMS` (default 25).          |
| `requests/webhook-fame-detector.json`  | `POST /webhook/fame-detector` (n8n)  | Single person through the workflow.            |
| `requests/webhook-traveler-check.json` | `POST /webhook/traveler-check` (n8n) | Batch through the workflow.                    |
| `requests/curl-examples.sh`            | all of the above                     | Runnable bash script.                          |
| `requests/curl-examples.ps1`           | all of the above                     | Runnable PowerShell script.                    |

> **Proxy note.** If `HTTP_PROXY` is set in your environment, every localhost
> call fails unless you add `--noproxy '*'` (bash) or set `$env:NO_PROXY`
> (PowerShell). Both scripts already do this. This is the single most common
> cause of "the API is running but curl times out".

## Responses

| File                                        | Input                  | Result                   | What it demonstrates                                                                                                                                                                                                                                      |
| ------------------------------------------- | ---------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `responses/analyze-famous.json`             | `Dwayne Johnson`       | **98** — `global_fame`   | The happy path: Wikidata entity, 112 language editions, four social profiles from Wikidata claims, no degraded sources, `coverage: 1`.                                                                                                                    |
| `responses/analyze-social-rescue.json`      | `Achraf Sabiri`        | **77** — `highly_famous` | The **social rescue**. No Wikidata entity, no Wikipedia article, no Knowledge Graph entry — `publicPresenceScore: 0`. Resolved purely from a 458k-follower verified Instagram account and a 291k-subscriber YouTube channel. `meta.resolution: "social"`. |
| `responses/analyze-not-found.json`          | `Mildred Thistlewaite` | **0** — `not_found`      | A private individual. The encyclopedic gate scores 0, the social rescue finds nothing, so the request is never scored at all.                                                                                                                             |
| `responses/analyze-batch.json`              | 2 travelers            | 1 famous, 1 not found    | `POST /analyze/batch`: `summary` + `results` + `errors`.                                                                                                                                                                                                  |
| `responses/n8n-webhook-fame-detector.json`  | via n8n webhook        | `verdict: "FAMOUS"`      | The workflow's flat `verdict` / `message` / `needsReview` fields layered on top of the analyzer payload.                                                                                                                                                  |
| `responses/n8n-webhook-traveler-check.json` | 2 travelers via n8n    | 1 famous, 1 not found    | Batch through the workflow, including the operator-facing `message` line.                                                                                                                                                                                 |

## The three outcomes side by side

|                       |  Dwayne Johnson |            Achraf Sabiri | Mildred Thistlewaite |
| --------------------- | --------------: | -----------------------: | -------------------: |
| `fame.score`          |              98 |                       77 |                    0 |
| `fame.classification` |   `global_fame` |          `highly_famous` |            `unknown` |
| `fame.coverage`       |               1 |                     0.83 |                    0 |
| `fame.reliable`       |            true |                     true |                false |
| `fame.lanes.media`    |              89 |                       33 |                    0 |
| `fame.lanes.social`   |              97 |                       74 |                 null |
| `meta.resolution`     | `deterministic` |                 `social` |               `gate` |
| `person.wikidataId`   |        `Q10738` |                   `null` |               `null` |
| `person.confidence`   |            0.85 |                      0.7 |                    — |
| `decision.action`     |          `FLAG` |                   `FLAG` |               `PASS` |
| `degradedSources`     |            `[]` | `["wikipediaPageviews"]` |                 `[]` |

Read `meta.resolution` first — it tells you _how_ the name was resolved:

- `deterministic` — unambiguous match found without help from the LLM.
- `social` — encyclopedic sources had nothing; the social rescue reopened the
  case. Treat the score as evidence of **online reach**, not of notability.
- `gate` — rejected before scoring; `fame.score` is 0 by construction.
- `llm` (not shown here) — Ollama was consulted to pick between candidates.

## Reproducing these

```bash
curl -s --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name": "Dwayne Johnson"}'
```

Numbers will differ slightly from the captured files: Wikipedia pageviews,
news volume, search-result counts and follower counts all move over time, and
SerpAPI/NewsAPI/SocialCrawl return different snapshots on different days. The
structure is stable; the values are not.

The names used here are public figures or deliberately invented, so no private
individual's data appears in this package.
