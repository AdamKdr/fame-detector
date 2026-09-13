# Engineering Standards

These are not aspirational. Every rule below exists because its absence
caused a real defect in this repository. The "because" line is the incident,
so you can judge whether the rule still applies before you argue with it.

---

## The five rules

### 1. Every call to the outside world needs a timeout, a retry policy and a degradation path

**Because:** the first version called five APIs in `Promise.all` with no
timeout and no `try/catch`. One dead upstream threw straight out of the
`Promise.all` and the whole `/analyze` request returned a 500 — for every
name, even the ones the other four sources answered perfectly.

**How:**

- All outbound HTTP goes through `utils/http.js`. Do not import `axios`
  anywhere else; that module is the only place that sets a timeout and
  decides what is retryable.
- `utils/http.js` returns `{ ok, data, error }`. It never throws. Callers
  check `ok` rather than catching.
- Retryable means: status in `408, 425, 429, 500, 502, 503, 504`, or an
  error code in `ECONNRESET, ECONNABORTED, ETIMEDOUT, EAI_AGAIN`.
  Everything else fails immediately — retrying a 404 is pure waste.

**Enforced by:** `tests/http.test.js` asserts the attempt count per status
class. Adding a status to the retry set without a test will get noticed.

---

### 2. A number that changes a verdict lives in exactly one place

**Because:** the fame threshold existed three times with three different
values — `45` in `decision.js`, `60` in `classifyFame`, and a hardcoded `60`
in the API. The system could report someone as famous and not famous at the
same time depending on which code path you asked.

**How:** every tunable lives in `src/config.js` and is read from
`process.env` with a documented default. If you are typing a bare number
that could change a verdict, a score, a threshold or a window, it belongs in
`src/config.js` and in `.env.example`.

**Enforced by:** `tests/scoring.test.js` asserts the threshold has a single
source of truth.

---

### 3. Never trust a field name you have not seen in a real response

**Because:**

- `person.profession` was mapped straight out of the Wikidata search
  response. `wbsearchentities` does not return that field, so every person's
  profession list was silently `[]` — no error, just wrong.
- `scripts/benchmark.js` read `data.person.name`, a key that has never
  existed in the response. The identity column was blank on every run, and
  nobody noticed for weeks.

Both were plausible-looking code that produced empty output instead of
failing.

**How:** before you map a field, look at one real response. `npm run
check:entity -- "Some Name"` prints one. If a mapped array comes back empty
for every input, that is a bug until proven otherwise.

---

### 4. A failed source degrades; it never silently scores zero

**Because:** an expired NewsAPI key removed 25 points from every single
person analysed. Famous people dropped below the threshold and were reported
as not famous, and nothing in the output said why.

**How:**

- Every service returns `{ available: false, error }` on failure instead of
  throwing or returning empty data.
- `src/scoring/fameScore.js` drops unavailable components from **both** the
  earned total and the maximum total, then renormalises. It reports
  `coverage`, `degradedSources` and `reliable` so the caller can see what
  happened.
- Never cache a failed lookup. One blip would otherwise poison every later
  request for that name.

**Enforced by:** `tests/scoring.test.js` (dead source still scores 100/100
with reduced coverage) and the cache tests in each service's test file.

---

### 5. Artefacts are verified by CI, not by hope

**Because:** `n8n/fame-detector.json` — the actual deliverable of the
project — was a **0-byte file**. So were `README.md` and
`tests/scoring.test.js`. They looked like files, they were committed like
files, and they contained nothing.

**How:** `npm run check:workflow` validates the n8n graph: JSON parses,
every connection points at a node that exists, every node is reachable from
the trigger, every non-terminal node has an outgoing edge, there is exactly
one trigger and one Respond node, and Code node JavaScript parses. It runs
as its own CI job.

**Enforced by:** `npm run check:workflow` and `tests/workflow.test.js`.

---

## Secrets

- Keys live in `.env`, which is git-ignored. `.env.example` documents every
  variable with an empty value and is committed.
- `npm run check:secrets` scans for credentials before they are committed.
  It runs in the pre-commit hook and in CI.
- A real false positive is silenced on its own line with
  `// pragma: allow-secret`. Suppressing a whole file is not allowed; if you
  find yourself wanting that, the rule is wrong — fix the rule.
- If a key was ever committed or synced, it is compromised. Rotate it. Do
  not just delete the line; the value is still in the history.

> **Standing rule, not a one-off.** Any copy of this project that has ever held
> real keys should have those keys rotated before handover. `.env` is
> git-ignored, so git history is safe — but a cloud-synced folder, a backup, or
> an ad-hoc archive is not. Before shipping: confirm `.env` is excluded from the
> bundle, then rotate every key that ever lived in an excluded file.

---

## n8n standards

The workflow is code. It is committed as JSON and reviewed like code.

- Every **HTTP Request** node needs `onError: continueErrorOutput` and a
  wired error branch. Without it, an API timeout makes the whole execution
  fail and the webhook caller gets nothing.
- Every branch must end in a **Respond to Webhook** node. A branch that
  doesn't leaves the caller hanging until its timeout.
- Credentials go in n8n's credential store, never in a Code node and never
  hardcoded in the JSON.
- Node names are part of the contract: `Parse Name`, `Analyze Person` and
  `Is Famous?` are referenced by the validator and by the tests. Renaming
  one is a breaking change — update the tests in the same commit.
- Test the workflow by importing it, not by editing it in the browser and
  hoping. `npm run check:workflow` catches the structural mistakes first.

---

## Code review checklist

Ask these in order. Most of them are one-line answers.

**Correctness**

- [ ] Does this read a field from an external response? Show me one real
      response where that field exists.
- [ ] Does it add an outbound HTTP call? Does it go through
      `utils/http.js`?
- [ ] Can any new failure mode here make a famous person score low? If yes,
      is it handled by degradation rather than a zero?
- [ ] Does it introduce a number that affects a verdict? Is it in
      `src/config.js`?
- [ ] Are error paths tested, or only the happy path?

**Failure handling**

- [ ] If this API is down, what does the user see? Is the message
      actionable?
- [ ] Is anything cached that shouldn't be (a failure, or user-specific
      data under a shared key)?
- [ ] Is there a timeout on anything that waits?

**Security**

- [ ] Any new env var? Added to `.env.example` with an empty value?
- [ ] Any credential, token or key in the diff?

**Tests**

- [ ] Would this test still pass if the implementation were deleted? (A test
      that cannot fail is worse than no test — it is false confidence.)
- [ ] Does it assert behaviour, or does it assert that a mock was called?
- [ ] Is there a test for the bug being fixed, named after the bug?

**Reviewability**

- [ ] Would a new teammate understand why this change exists from the
      commit message alone?
- [ ] Any commented-out code or `console.log` left behind?

---

## Definition of Done

A change is done when:

1. It does one thing.
2. `npm run verify` passes locally (lint, format, tests, secrets, workflow).
3. Tests were added or updated — including one that fails without the fix.
4. Every new env var is in `.env.example`.
5. The README is updated if behaviour, config or endpoints changed.
6. No secrets in the diff.

---

## The gates

| When           | What runs                                                                             | Cost    |
| -------------- | ------------------------------------------------------------------------------------- | ------- |
| Save in editor | Prettier, ESLint                                                                      | instant |
| `git commit`   | lint-staged: ESLint `--fix`, Prettier, secret scan on staged files                    | ~1s     |
| `git push`     | Full test suite, full secret scan                                                     | ~5s     |
| Pull request   | CI on Node 20 and 22: lint, format check, tests, secret scan, n8n workflow validation | ~2min   |

If the pre-commit hook ever feels slow, the answer is to make it faster, not
to reach for `--no-verify`. A gate that people bypass is worse than no gate,
because it looks like protection.

---

## Conventions

- Node 18+. CommonJS (`require`), no build step, no transpiler.
- One exported object per service module, named after the source
  (`services/wikidata.js` → `searchWikidataPeople`).
- Async functions return result objects, they do not throw, at every layer
  that talks to the outside world.
- Logging goes through `utils/logger.js` so output is levelled and greppable.
  `no-console` is enforced in `api/`, `services/`, `src/` and `utils/`.
  `scripts/` and `tests/` may print to the terminal.
- Tests use the built-in `node:test` runner and `node:assert/strict`. No
  Jest, no Chai — fewer dependencies in a project whose whole job is
  calling other people's APIs.

---

## What we deliberately do not enforce

- **100% coverage.** Coverage measures which lines ran, not whether the
  assertions were meaningful. We require tests for scoring, identity
  resolution, every external service, and the response contract. Utility
  glue does not need its own test file.
- **Conventional commits.** Describe the change in plain language. Machines
  do not read this history, people do.
- **A mandated branch strategy.** Small branches, reviewed before merge.
  Beyond that, use whatever the team agrees on.
- **Strict typing.** This is a small service with five integrations; the
  failure modes are all at the I/O boundary, where types would not have
  helped. If it grows, revisit.

---

## Adding a new evidence source

The pipeline is designed for this. To add a source:

1. `services/<name>.js` — return `{ available, ...fields, error }`. Never
   throw. Cache successes only.
2. Add a timeout and let `utils/http.js` handle retries.
3. Add a component to `COMPONENTS` in `src/scoring/fameScore.js` with a
   `max` and an `isAvailable` predicate. Weights must still total 100;
   `tests/scoring.test.js` asserts that.
4. Wire it into `api/server.js` and add it to `summarizeEvidence`.
5. Add `tests/<name>.test.js` covering success, degradation, and payload
   mapping.
6. Update `.env.example` and the scoring table in `README.md`.
