# User Guide

For the people who **run** the check, not the people who deploy it. Deployment
is in [setup.md](setup.md).

---

## 1. What this tool does

You give it a person's name. It decides whether that name belongs to a
**publicly documented figure**, and returns a 0–100 score with the evidence
behind it.

It is a **decision-support tool, not an oracle.** It answers "is there strong,
publicly verifiable evidence that this name refers to a person with a
significant public profile?" It does **not** verify identity, and it cannot
tell you that two records refer to the same human being.

## 2. What it does not do

- It does **not** confirm that a traveler on a booking is the celebrity whose
  name they share. A name match is a name match.
- It has **no memory**. Nothing is persisted: no database, no history, no
  audit trail. Results exist only in the HTTP response and the log file. If
  you need a record, capture it yourself.
- It does **not** score everyone. Names with no public footprint, and names it
  cannot confidently attribute to one person, come back unscored on purpose.

---

## 3. Accessing it

| Interface             | URL                                            | For                                  |
| --------------------- | ---------------------------------------------- | ------------------------------------ |
| **Web UI**            | <http://localhost:3000/>                       | Interactive, one name at a time      |
| **API**               | <http://localhost:3000/analyze>                | Integration, one name                |
| **Batch API**         | <http://localhost:3000/analyze/batch>          | Up to 25 names per call              |
| **n8n webhook**       | <http://localhost:5678/webhook/fame-detector>  | One name, through the workflow       |
| **n8n batch webhook** | <http://localhost:5678/webhook/traveler-check> | Up to 25 names, through the workflow |

There is no login. The service has **no authentication and no authorisation**
— see [security.md](security.md) before exposing it beyond localhost.

### The web UI

1. Open <http://localhost:3000/>.
2. Type a **first and last name** and press **Run check** (or `/` to focus the
   field).
3. A verdict card renders in the middle column; the evidence breakdown appears
   on the right.

Two controls matter:

- **Sample chips** (Taylor Swift, The Rock, Ada Lovelace, Cristiano Ronaldo,
  _Private individual_) — the last one is the negative control and should
  always come back not famous.
- **Routing toggle** (`n8n workflow` / `Direct API`) — the default routes
  through n8n. If n8n is down and you just need an answer, switch to
  **Direct API**, which skips n8n entirely. This is the fastest way to tell
  "the workflow is broken" apart from "the analyzer is broken".

The connection dot in the header polls `/health`. Red means the API is not
reachable.

---

## 4. Required input

**A first name and a last name.** That is the whole contract.

| Accepted     | Example                                          |
| ------------ | ------------------------------------------------ |
| Single field | `{"name": "Dwayne Johnson"}`                     |
| Split fields | `{"firstName": "Dwayne", "lastName": "Johnson"}` |
| Aliases      | `The Rock` resolves — Wikidata knows the alias   |

| Rejected                          | Why                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `"Cher"`, `"Madonna"` — one token | Cannot be split into first + last. The API returns HTTP 400.                                                             |
| Empty / whitespace                | HTTP 400.                                                                                                                |
| A company, band or place          | Out of scope. It will typically come back `not_found` because Wikidata has no _human_ (Q5) entity.                       |
| Names with no Latin-script form   | Wikidata label matching is Latin-centric. **TODO — Requires confirmation:** non-Latin name handling has not been tested. |

Batches accept the same entries, plus `{ "firstName": ..., "lastName": ... }`
objects mixed in:

```json
{
  "travelers": [
    "Dwayne Johnson",
    { "firstName": "Ada", "lastName": "Lovelace" }
  ]
}
```

`names` and `people` work as aliases for `travelers`. A bare JSON array and a
single `{"name": ...}` are also accepted.

---

## 5. What happens when you submit

1. **Public-presence gate.** Wikidata (+40), a Wikipedia article (+30), a
   Knowledge Graph entry (+30), plus a small nudge from the raw search-result
   count. Below `PUBLIC_PRESENCE_THRESHOLD` (30) the name is normally
   rejected here.
2. **Social rescue.** If the gate is about to reject the name, the system runs
   social discovery anyway and reopens the case if it finds ≥ 25,000 followers
   on the strongest platform **or** a verification tick on any platform.
   This is what makes social-only figures score.
3. **Identity resolution.** Deterministic ranking first (Wikipedia language
   editions, profession, dates). If several real candidates remain, Ollama is
   consulted to pick. Below 0.7 confidence → `ambiguous`.
4. **Evidence gathering.** Wikipedia pageviews, news volume, search count,
   Knowledge Graph, Wikidata sitelinks, social profiles and follower counts.
5. **Scoring.** Two lanes — **media** and **social** — each normalised to a
   percentage. The stronger carries the score; the weaker adds a bounded
   bonus (`CROSS_LANE_BONUS`, default 0.35).

Typical duration: 1–3 s for a cached or well-known name, up to ~45 s when
Social Analyzer has to probe.

---

## 6. The output

A single JSON object. The fields that matter:

| Field                  | Meaning                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `status`               | `famous` · `not_famous` · `ambiguous` · `not_found`                                                                                |
| `person.canonicalName` | The name as resolved, which may differ from your input.                                                                            |
| `person.wikidataId`    | Wikidata Q-id, e.g. `Q10738`. `null` when unattributed.                                                                            |
| `person.confidence`    | 0–1. How sure the system is it scored the right person.                                                                            |
| `fame.score`           | 0–100.                                                                                                                             |
| `fame.classification`  | Human-readable band (see below).                                                                                                   |
| `fame.coverage`        | 0–1. Fraction of the evidence that actually answered.                                                                              |
| `fame.reliable`        | `false` when coverage < 0.5 → treat as provisional.                                                                                |
| `fame.lanes`           | `{ media, social }`, each 0–100 or `null`. **Read this first when a score looks wrong** — it shows which lane carried the verdict. |
| `fame.degradedSources` | Sources that failed. The score is renormalised across what remains.                                                                |
| `decision.action`      | `FLAG` (at/above threshold) · `PASS` · `REVIEW`.                                                                                   |
| `decision.needsReview` | `true` when the result is unreliable or ambiguous.                                                                                 |
| `meta.resolution`      | **How** the name was resolved: `deterministic` · `llm` · `social` · `gate`.                                                        |
| `reason`               | One plain-English sentence explaining the outcome.                                                                                 |

Through n8n you additionally get `verdict` (`FAMOUS` / `NOT_FAMOUS` /
`AMBIGUOUS` / `NOT_FOUND` / `ERROR`), a `message` line, and `needsReview`.

### Classification bands

| Score  | Band                  |
| ------ | --------------------- |
| 90–100 | `global_fame`         |
| 75–89  | `highly_famous`       |
| 60–74  | `famous`              |
| 40–59  | `notable`             |
| 20–39  | `limited_recognition` |
| 0–19   | `unknown`             |

The fame threshold is **60** (`FAME_THRESHOLD`), so `famous` and above are
flagged.

### Where to find it

- **UI** — the verdict card and the right-hand evidence panel.
- **API** — the HTTP response body.
- **Logs** — the server's stdout. The n8n **Executions** list
  (<http://localhost:5678/executions>) keeps a per-run record of what each
  workflow did, which the analyzer does not.

---

## 7. How to interpret a result

### `verdict: FAMOUS` / `status: famous`

Strong public evidence. **Action:** whatever your process says to do for a
public figure.

Sanity-check `person.canonicalName` and `person.wikidataId`. If the resolved
person is not who you meant, you have a namesake collision — check
`fame.lanes` to see which evidence drove it.

### `status: not_famous`

Scored, but below 60. The name resolved to a real person who simply lacks a
large public profile. **Action:** normally none.

### `status: not_found`

The gate found nothing and the social rescue found nothing either.
`fame.score` is **0 by construction** — not "low", just never computed.
**Action:** normally none. This is the correct result for a private
individual.

> A famous person coming back `not_found` almost always means a **missing or
> exhausted API key**, not a scoring problem. Check `fame.degradedSources`
> and `npm run check:news`.

### `status: ambiguous`

Several real people share the name and none is dominant. **`fame` is
deliberately `null`** — a number here would imply more certainty than exists.
`meta.requiredConfidence` tells you what was needed. **Action:** human review.
Add a middle name, a profession, or another distinguishing detail and retry.

### `meta.resolution: "social"` — read this carefully

No Wikidata entity, no Wikipedia article, no Knowledge Graph entry: the name
was resolved **purely from social media reach**. `person.confidence` is 0.7,
not 1.0, because a name matched to a profile is weaker evidence than a
Wikidata Q-id.

Treat this as evidence of **online reach, not notability**. The score is real
and the followers are real, but nothing encyclopedic corroborates the person.

### `fame.reliable: false`

Less than half the evidence answered (`coverage < 0.5`). The score is
provisional — re-run once the failing source recovers.

### `fame.degradedSources` is not empty

Those sources failed; the score was **renormalised** across what remained, so
it is comparable to a full score — but it rests on less evidence. A component
switched off by configuration (`SOCIAL_ENABLED=false`) is **not** listed here;
it shrinks the instrument instead.

---

## 8. When something goes wrong

| Symptom                                | First thing to try                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Nothing happens / spinner never stops  | Hard-refresh the page. Then `curl -s --noproxy '*' http://localhost:3000/health`. The header connection dot should be green.  |
| "Could not reach the n8n workflow."    | n8n is not running, or the workflow is not published. Switch the UI to **Direct API** to keep working, and tell the operator. |
| Everything scores 0                    | A key is missing or exhausted. `fame.degradedSources` names the culprits.                                                     |
| A famous person comes back `not_found` | Same as above — check the keys before suspecting the scoring.                                                                 |
| An invented name comes back famous     | Report it with the full JSON. This is a calibration bug.                                                                      |
| HTTP 400                               | The name could not be split into first + last.                                                                                |
| HTTP 502 from `/api/check`             | The analyzer could not reach n8n. Use `?via=api`.                                                                             |
| HTTP 500                               | An unexpected error. The response carries `details`; the server log has the stack.                                            |

Full diagnostic procedures are in [troubleshooting.md](troubleshooting.md).

---

## 9. Worked examples

Three real responses, captured from a running instance:

|                       | [Dwayne Johnson](../examples/responses/analyze-famous.json) | [Achraf Sabiri](../examples/responses/analyze-social-rescue.json) | [Mildred Thistlewaite](../examples/responses/analyze-not-found.json) |
| --------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| `status`              | `famous`                                                    | `famous`                                                          | `not_found`                                                          |
| `fame.score`          | 98                                                          | 77                                                                | 0                                                                    |
| `fame.classification` | `global_fame`                                               | `highly_famous`                                                   | `unknown`                                                            |
| `fame.lanes`          | media 89 / social 97                                        | media 33 / social 74                                              | media 0 / social `null`                                              |
| `meta.resolution`     | `deterministic`                                             | `social`                                                          | `gate`                                                               |
| `person.wikidataId`   | `Q10738`                                                    | `null`                                                            | `null`                                                               |
| `decision.action`     | `FLAG`                                                      | `FLAG`                                                            | `PASS`                                                               |

- **Johnson** — every source answered (`coverage: 1`), and both lanes are
  strong. Unambiguous.
- **Sabiri** — encyclopedic sources had nothing (`publicPresenceScore: 0`),
  but a verified 458k-follower Instagram account and a 291k-subscriber YouTube
  channel reopened the case. Note `wikipediaPageviews` is degraded and
  `coverage` is 0.83. Real reach, no encyclopedic corroboration.
- **Thistlewaite** — an invented name. Rejected at the gate, never scored.
  This is the negative control; it should always return `not_found`.
