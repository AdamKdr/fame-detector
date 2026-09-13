# Testing

## 1. How to run the suite

```bash
npm test              # the whole unit suite
npm run test:watch    # watch mode
npm run verify        # lint + format:check + test + check:secrets + check:workflow
```

`verify` is what CI runs (minus `check:workflow`, which is a separate job).
Run it before every commit.

Two additional groups of checks are **manual** by design, because they hit
live services:

```bash
npm run check:news     # NewsAPI reachable and returning articles
npm run check:ollama   # Ollama reachable and the model responds
npm run check:entity   # Wikidata + Wikipedia reachable
npm run smoke          # end-to-end pipeline, bypassing HTTP
npm run benchmark      # throughput
```

---

## 2. Test framework and conventions

| Aspect        | Choice                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| Runner        | **`node:test`** (built-in), invoked as `node --test --require ./tests/setup.js "tests/**/*.test.js"` |
| Assertions    | `node:assert/strict`                                                                                 |
| HTTP mocking  | **`nock`** — every external API is mocked. The suite runs **fully offline** and deterministically.   |
| Files         | `tests/*.test.js`                                                                                    |
| Node versions | CI matrix: **20 and 22**. `engines: >=18`.                                                           |

### `tests/setup.js` — loaded via `--require`, before any module under test

It does two things that cannot be done later:

1. **Deletes every proxy environment variable** (`HTTP_PROXY`, `HTTPS_PROXY`,
   `http_proxy`, `https_proxy`, `ALL_PROXY`, `all_proxy`, `NO_PROXY`,
   `no_proxy`). Axios honours these, so on a corporate network or a sandboxed
   runner every "mocked" request would be dialled out to a real proxy host
   and nock would never intercept it.
2. **Sets fast, quiet defaults** — `LOG_LEVEL=error`,
   `HTTP_RETRY_BASE_MS=1`, `OLLAMA_ENABLED=false`, `SOCIAL_ENABLED=false`.
   Retries are configured at module load time, so they must be set before
   `src/config` is first required.

> If you add a test that needs the social signal, set
> `process.env.SOCIAL_ENABLED = 'true'` **in that file** before requiring the
> module under test. The suite disables it globally so the rest of the
> assertions stay meaningful (`src/config.js` is evaluated per call for the
> social component, which makes this possible).

---

## 3. Suite inventory

**Last full run on the reference machine, immediately before packaging:**

```
# tests 213
# pass  213
# fail    0
# duration_ms 3219
```

Per file:

| File                           |   Tests | What it covers                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/socialAnalyzer.test.js` |      31 | Social handle discovery: URL→platform mapping, lookalike-host rejection, login-wall detection, search-result extraction, CLI bridge parsing, Wikidata claim merging, Ollama disambiguation, caching.                                                                                                                             |
| `tests/wikidata.test.js`       |      16 | Wikidata search and entity fetch: human-only filtering, P106 occupation labels, the five social properties, deprecated-claim dropping, preferred-rank ordering, YouTube channel IDs, death dates, batching, caching.                                                                                                             |
| `tests/scoring.test.js`        |      16 | Name normalisation, total weight = 100, log-normalisation, dead-source exclusion, coverage and reliability, threshold single-source-of-truth, JSON extraction from LLM prose, social-component enable/disable.                                                                                                                   |
| `tests/api.test.js`            |      15 | The Express layer and `POST /analyze/batch`, driven over a loopback socket: 400/404/413 paths, all four batch input shapes, valid-vs-unparseable partitioning, summary arithmetic, famous counting, **order under staggered delays**, failure isolation.                                                                         |
| `tests/socialScore.test.js`    |      13 | The social scoring curve: monotonicity, no cliff at tier boundaries, caps, likes-as-engagement-proxy, strongest-platform dominance, breadth cap, allocation ceiling.                                                                                                                                                             |
| `tests/socialMetrics.test.js`  |      26 | SocialCrawl envelope parsing, per-platform failure isolation, caching (transient failures are **not** cached, 404s are), the YouTube `/channel` endpoint, LinkedIn queried by `url`.                                                                                                                                             |
| `tests/socialRescue.test.js`   |      14 | The social rescue path: short-circuits (disabled, no profiles, no metrics, nothing measured), verified account qualifying at any size, the follower floor, **max-not-sum** across platforms, the rescued identity shape, the `gateConfidence` ≥ threshold invariant.                                                             |
| `tests/http.test.js`           |      12 | The shared HTTP client: User-Agent, query params, retryable vs non-retryable statuses, network-error retries, timeouts returning `ok:false` instead of throwing, error-message surfacing.                                                                                                                                        |
| `tests/workflow.test.js`       |      11 | Workflow validation: shipped files are valid; negative cases for renamed connections, missing trigger, missing Respond node, unreachable nodes, dead ends, invalid Code node JS, duplicate names.                                                                                                                                |
| `tests/check-secrets.test.js`  |      14 | The secret scanner itself: detects AWS keys, OpenAI-style keys, PEM blocks, JWTs; placeholders are not reported; suppression works per-line; masking never reveals the secret; binary files skipped.                                                                                                                             |
| `tests/entityResolver.test.js` |       9 | Identity resolution: stage-name aliases, accents and casing, Knowledge Graph gating, LLM not consulted when there is no public presence, professions populated, namesake dominance, stable shape.                                                                                                                                |
| `tests/news.test.js`           |       8 | NewsAPI: quoted queries, date window, field mapping, free-plan cap reporting, missing-key degradation, expired-key degradation, caching.                                                                                                                                                                                         |
| `tests/wikipedia.test.js`      |       8 | Wikipedia search and pageviews: existence flagging, redirect following, rolling window, failure degradation, caching.                                                                                                                                                                                                            |
| `tests/search.test.js`         |       7 | SerpAPI: Knowledge Graph detection, organic-result mapping and cap, missing-key degradation, quota/auth hints, server-error degradation, caching.                                                                                                                                                                                |
| `tests/contract.test.js`       |       5 | **The frozen API envelope.** Full response for a famous person, `not_found`, `ambiguous` (no invented score), a dead source in `degradedSources`, and the set of legal `status` values.                                                                                                                                          |
| `tests/ollamaLimiter.test.js`  |       8 | The Ollama call-site budget: one generate in flight at a time, calls actually serialise, the limit is read from config rather than hardcoded, `retries: 0` is passed through, the configured timeout is used, a failed generate falls back instead of throwing, a **rejected** request does not leak its slot, and the defaults. |
| **Total**                      | **213** |                                                                                                                                                                                                                                                                                                                                  |

### Mutation-checked, not just green

A green suite proves little on its own — a test that cannot fail is worse than
no test at all. `socialRescue.test.js` was validated by breaking the source on
purpose and confirming the suite caught it:

- **`Math.max` replaced with a sum** across platforms → `the floor is tested
against the best platform, not the total` fails. This is the regression that
  would let a namesake's three small accounts add up to a pass.
- **`gateConfidence` lowered from 0.7 to 0.5** → `the confidence it assigns can
survive the ambiguity check` fails. This is the quiet one: the rescue would
  still run and then be discarded moments later by the ambiguity check,
  silently restoring the original `not_found` bug with nothing failing loudly.
- **Dropping `body.names || body.people`** from the batch handler → `batch
accepts every documented input shape` fails.
- **`results[index] = …` replaced with `results.push(…)`** in `mapLimit` →
  `batch preserves input order` fails. Note: this mutation initially passed
  untouched — the first version of that test used three names that happened to
  finish in order, so a genuinely broken implementation looked fine. The test
  now staggers the upstream replies (the first name is the slowest) so
  completion order is the reverse of input order.
- **Body limit raised from `64kb` to `1mb`** → `a body over the 64kb limit is
rejected` fails.

Every mutation was reverted and the suite re-run green.

### `tests/contract.test.js` is the one to read first

The n8n workflow branches on `decision.isFamous` and reads a flat `verdict`,
so the shape of the `/analyze` response is an **integration contract**, not an
implementation detail. Renaming or removing a field breaks the workflow at
runtime with no compile error anywhere. This test freezes it.

### Non-test scripts

| Script                                                    | Purpose                                                                                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `tests/testNews.js` (`npm run check:news`)                | Live NewsAPI check                                                                                   |
| `tests/testOllama.js` (`npm run check:ollama`)            | Live Ollama check                                                                                    |
| `tests/testEntity.js` (`npm run check:entity`)            | Live Wikidata/Wikipedia check                                                                        |
| `scripts/smoke.js` (`npm run smoke`)                      | End-to-end pipeline over 5 known names, bypassing HTTP; prints a table and exits non-zero on a crash |
| `scripts/benchmark.js` (`npm run benchmark`)              | Throughput                                                                                           |
| `scripts/validate-workflow.js` (`npm run check:workflow`) | Structural validation of every `n8n/*.json`                                                          |
| `scripts/check-secrets.js` (`npm run check:secrets`)      | Secret scan                                                                                          |

---

## 4. Test matrix

The matrix you asked for, with the **current state of each cell stated
honestly**. "Covered" means an automated test exists in the suite above and
passes. "Not covered" means no such test exists — **do not assume these pass.**

| Scenario                                                     | Status         | Where / what would be needed                                                                                                                                                                                                                                     |
| ------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Valid input** — famous person                              | ✅ Covered     | `contract.test.js` (full envelope), `scoring.test.js` (maximal person = 100), `entityResolver.test.js`. Mocked.                                                                                                                                                  |
| **Valid input** — private individual                         | ✅ Covered     | `contract.test.js` (`not_found`, null person), `entityResolver.test.js` (no public presence → not found, LLM not consulted).                                                                                                                                     |
| **Valid input** — ambiguous name                             | ✅ Covered     | `contract.test.js` (`REVIEW`, no invented score), `entityResolver.test.js` (a close call stays ambiguous).                                                                                                                                                       |
| **Valid input** — batch of mixed validity                    | ✅ Covered     | `api.test.js`: all four documented input shapes, valid → `results` and unparseable → `errors`, summary arithmetic, famous counting, order preserved under staggered delays, one failure not aborting the rest.                                                   |
| **Invalid input** — mononym, empty, wrong types              | ✅ Covered     | `api.test.js` drives the real Express app over a loopback socket: 400 on a mononym and on an unparseable body, 404 on an unknown route, 413 over the 64 KB limit. `parseInput` stays unexported — it is tested through the routes that use it.                   |
| **Invalid input** — batch over the limit                     | ✅ Covered     | `api.test.js`: `batchMaxItems + 1` is rejected with 400 naming the maximum; a batch where nothing parses is rejected with 400.                                                                                                                                   |
| **Missing API key**                                          | ✅ Covered     | `search.test.js`, `news.test.js` ("disables the signal without touching the network"), `socialMetrics.test.js` ("makes the whole signal unavailable"). Each degrades; none throws.                                                                               |
| **API failure** — 5xx / network error                        | ✅ Covered     | `http.test.js` (retryable statuses retried to the cap, non-retryable attempted once, network-error codes retried), `search.test.js` (server error degrades without a misleading quota hint).                                                                     |
| **API failure** — timeout                                    | ✅ Covered     | `http.test.js` — a timeout yields `ok:false` instead of throwing.                                                                                                                                                                                                |
| **API failure** — expired/invalid key                        | ✅ Covered     | `news.test.js` ("an expired key degrades instead of throwing"), `search.test.js` (quota and auth errors get an actionable hint).                                                                                                                                 |
| **API failure** — rate limit (429)                           | ⚠️ Partial     | 429 is in the retryable set and `http.test.js` covers retry mechanics generically, but there is **no test asserting behaviour after retries are exhausted on a 429**.                                                                                            |
| **Empty response from an upstream**                          | ✅ Covered     | `wikidata.test.js` (no search hits → no follow-up calls, empty list), `wikipedia.test.js` (empty result set → article does not exist), `socialScore.test.js` (discovery with no profiles is a legitimate zero).                                                  |
| **Degraded source** — score renormalisation                  | ✅ Covered     | `scoring.test.js` ("a dead source is excluded instead of subtracting points", "low coverage is flagged as unreliable"), `contract.test.js` (dead source in `degradedSources`, coverage lowered).                                                                 |
| **Workflow failure** — malformed workflow JSON               | ✅ Covered     | `workflow.test.js` (11 tests) plus `npm run check:workflow` in CI.                                                                                                                                                                                               |
| **Workflow failure** — the API is unreachable at runtime     | ❌ Not covered | The `API Error` branch in both workflows (which sets `verdict: "ERROR"`) has **no automated test**. Its behaviour was verified manually during delivery, but it is not regression-protected.                                                                     |
| **Workflow failure** — zombie-active / no webhook registered | ❌ Not covered | Database state; not automatable without an n8n instance. Documented in [troubleshooting.md §4](troubleshooting.md#4-n8n-execution-failures).                                                                                                                     |
| **Social rescue path** (`rescueViaSocialMedia`)              | ✅ Covered     | `socialRescue.test.js` (12 tests): every short-circuit, verified-account qualification at any size, the follower floor, **max-not-sum** across platforms, the rescued identity shape, and the `gateConfidence` ≥ threshold invariant. Mutation-checked — see §3. |
| **LLM unavailable**                                          | ⚠️ Partial     | The suite runs with `OLLAMA_ENABLED=false` throughout, so the _disabled_ path is exercised implicitly. There is **no test for Ollama being enabled but unreachable** (timeout / connection refused mid-analysis).                                                |
| **n8n end-to-end**                                           | ❌ Not covered | No test drives a live n8n instance. Verification was manual — see [setup.md §9.7](setup.md#97-end-to-end-through-n8n).                                                                                                                                           |
| **Web UI**                                                   | ❌ Not covered | No browser or DOM tests. `public/app.js` is untested.                                                                                                                                                                                                            |
| **Load / concurrency**                                       | ❌ Not covered | `npm run benchmark` is a manual script, not an assertion-bearing test.                                                                                                                                                                                           |
| **Live integration**                                         | ❌ By design   | Every network call is nocked. There is deliberately no test that hits a real API — it would be slow, flaky, and would consume quota.                                                                                                                             |

---

## 5. Known coverage gaps — ranked

If you invest in testing after handover, start here:

1. **The n8n `API Error` branch** — the path that returns
   `verdict: "ERROR"` is manual-verify only.
2. **Ollama enabled but unreachable** — a realistic production failure
   (Ollama restarted, model evicted) with no test.
3. **429-after-retries-exhausted** — quota exhaustion is the most likely
   long-run failure and only the retry mechanics are tested.

---

## 6. Writing a new test

1. Put it in `tests/<area>.test.js`.
2. `require('./setup')` first if you need the proxy-free environment (the npm
   script already loads it, but explicit is safer).
3. Mock **everything** with `nock`. Add `nock.disableNetConnect()` in the
   suite to prove nothing escapes, and `nock.cleanAll()` +
   `nock.enableNetConnect()` afterwards.
4. Clear the cache between tests — `services/cache.js` is a process-wide
   `Map`, so a cached response from the previous test will silently satisfy
   the next one. Several existing tests call `cache.clear()`.
5. If the test needs the social signal, set `SOCIAL_ENABLED=true` in the file
   **before** requiring the module under test.

Example skeleton:

```js
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');
const cache = require('../services/cache');

test.beforeEach(() => cache.clear());
test.afterEach(() => nock.cleanAll());

test('the thing behaves', async () => {
  nock.disableNetConnect();
  try {
    nock('https://www.wikidata.org')
      .get('/w/api.php')
      .query(true)
      .reply(200, {});
    // ...assert
  } finally {
    nock.enableNetConnect();
  }
});
```

---

## 7. CI

`.github/workflows/ci.yml` has two jobs:

- **quality** — on the Node 20 and 22 matrix (`fail-fast: false`, so a
  version-specific failure is visible): `npm ci` → `lint` → `format:check` →
  `test` → `check:secrets`.
- **workflow** — `npm run check:workflow`, validating every `n8n/*.json`.

Concurrency group cancels a superseded run on the same PR branch.

> **The delivered tree is not a git repository**, so CI and the Husky hooks
> are inert until you run `git init && npm install`.

---

## 8. Claiming a test passed

Record the command, the counts, and the date — as done in §3 above. This
document states **only** what was actually executed: 213 tests, 213 passing,
0 failing, on 2026-09-01 on Node v22.22.2.

Anything marked "Not covered" or "Partial" in §4 has **not** been executed and
must not be reported as passing.
