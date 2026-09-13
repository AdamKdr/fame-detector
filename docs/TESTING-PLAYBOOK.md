# Testing Playbook

How to write tests in this repo, and the specific traps that cost time here.

---

## Running tests

```bash
npm test              # everything
npm run test:watch    # re-run on change
npm test -- tests/wikipedia.test.js   # one file
npm run verify        # lint + format + test + secrets + workflow
```

`npm test` runs `node --test` with `--require ./tests/setup.js`. Each test
file runs in its own process, so files cannot leak state into each other.

---

## Where tests live

| File                           | Covers                                       |
| ------------------------------ | -------------------------------------------- |
| `tests/http.test.js`           | retries, timeouts, error normalisation       |
| `tests/wikidata.test.js`       | entity search, human filter, occupations     |
| `tests/wikipedia.test.js`      | search, redirect resolution, pageview window |
| `tests/news.test.js`           | query quoting, cap detection, degradation    |
| `tests/search.test.js`         | Knowledge Graph, result mapping, quota hints |
| `tests/scoring.test.js`        | scoring maths, degradation, thresholds       |
| `tests/entityResolver.test.js` | identity resolution, alias matching          |
| `tests/contract.test.js`       | the `/analyze` response envelope (frozen)    |
| `tests/check-secrets.test.js`  | the secret scanner                           |
| `tests/workflow.test.js`       | the n8n workflow graph                       |

Files ending `.test.js` are the suite. `tests/testEntity.js`,
`tests/testNews.js` and `tests/testOllama.js` are **manual CLI probes** that
hit real APIs — they are deliberately not part of `npm test`.

---

## The four layers, and what to test in each

**1. Pure logic** (`utils/normalize.js`, `src/scoring/*`) — no I/O.
Test the maths and the edge cases: zero, negative, absurdly large, empty
input. These tests are instant and should be exhaustive.

**2. External services** (`services/*`) — this is where the bugs live.
For each service test:

- a successful response is mapped correctly, including any slicing or
  renaming;
- a failed response returns `available: false` with a useful `error`, and
  does **not** throw;
- the request is well-formed (the news query really is quoted, the pageview
  window really is rolling);
- successes are cached, failures are not.

**3. The response contract** (`tests/contract.test.js`) — the shape n8n
depends on. Every branch: famous, not famous, ambiguous, not found,
degraded.

**4. Artefacts** (`n8n/fame-detector.json`) — validated, not executed.

---

## nock: the traps

Every one of these cost real debugging time. Read them before writing a new
HTTP test.

### Proxy environment variables will silently break your mocks

Axios honours `HTTP_PROXY` / `HTTPS_PROXY`. On a corporate network or a
sandboxed CI runner, your "mocked" request gets dialled out to a real proxy
host and nock never sees it. The symptom is `ERR_INVALID_URL` or a
mysterious failure with no interceptor match.

`tests/setup.js` deletes those variables. Every test file requires it on the
first line, before anything else:

```js
require('./setup');
```

### Always clear the cache

Services cache by name. Without clearing, your second test silently reuses
the first test's response and you debug a ghost.

```js
test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
});
```

`nock.disableNetConnect()` is what makes "no accidental network access" a
fact rather than an intention.

### Count responses served, not `pendingMocks()`

`scope.pendingMocks().length` gave the wrong answer for counting attempts.
Count what the server actually served:

```js
function mockSequence(statuses, path = '/thing') {
  let served = 0;
  const scope = nock(HOST);

  for (const status of statuses) {
    scope.get(path).reply(status, () => {
      served += 1;
      return { served };
    });
  }

  return { scope, attempts: () => served, url: `${HOST}${path}` };
}
```

### `replyWithError` needs a real Error carrying `.code`

Passing a plain object hangs the request until the 15-second timeout fires,
and the test then passes for the wrong reason — 15 seconds later.

```js
const reset = new Error('socket hang up');
reset.code = 'ECONNRESET'; // <- required, or axios does not see it

nock(HOST).get('/x').replyWithError(reset).get('/x').reply(200, { ok: true });
```

This single detail took the suite from 18s to 2.7s.

### Queue an interceptor for every attempt you expect

`429`, `500` and `503` are retried three times. If you queue one
interceptor, attempts two and three fail with `ERR_NOCK_NO_MATCH` and your
assertion sees that instead of the real error. Use `.times(3)` when the
point is exhaustion, and separate interceptors when the point is recovery.

### Call `nock.cleanAll()` inside loops

Interceptors left unconsumed by one iteration get matched by the next. If a
loop over status codes behaves strangely, this is why.

### Disambiguate same-path, different-query calls

Wikidata uses `/w/api.php` for three different actions. Match on the query
with a function so the tests do not depend on call order:

```js
nock(WIKIDATA)
  .get(API)
  .query((q) => q.action === 'wbsearchentities');
nock(WIKIDATA)
  .get(API)
  .query(
    (q) => q.action === 'wbgetentities' && String(q.props).includes('claims')
  );
```

For genuinely sequential calls to the same host, chained interceptors with
`.query(true)` are consumed in order and are fine.

### Assert on the request, not just the response

Capturing the query is how we prove the news search is quoted and the
pageview window is rolling:

```js
let seen = null;
nock(HOST)
  .get('/x')
  .query((q) => {
    seen = q;
    return true;
  })
  .reply(200, {});
await searchNews('Cristiano Ronaldo');
assert.equal(seen.q, '"Cristiano Ronaldo"');
```

A regex path matcher is the same idea for URLs:

```js
nock(PAGEVIEWS_HOST)
  .get(/\/per-article\/en\.wikipedia\/all-access\/user\/Dwayne_Johnson\//)
  .reply(200, { items: [] });
```

That assertion _is_ the redirect-following regression test.

---

## Template for a new service test

```js
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const { searchThing } = require('../services/thing');

const HOST = 'https://api.example.com';

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

test('maps a successful response', async () => {
  nock(HOST)
    .get('/v1/thing')
    .query(true)
    .reply(200, { items: [{ id: 1 }] });

  const result = await searchThing('someone');

  assert.equal(result.available, true);
  assert.equal(result.items.length, 1);
});

test('degrades when the API is down', async () => {
  nock(HOST).get('/v1/thing').query(true).times(3).reply(503, {});

  const result = await searchThing('someone');

  assert.equal(result.available, false);
  assert.ok(result.error);
  assert.equal(cache.stats().size, 0, 'never cache a failure');
});
```

---

## Test fixtures must not contain real-looking credentials

`tests/check-secrets.test.js` needs AWS-style and OpenAI-style strings as
fixtures. Written literally, the secret scanner would flag the test suite
itself. Build them from fragments instead:

```js
const AWS_KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';
const PEM = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
```

Now no credential-shaped literal exists in the file, and the scanner stays
quiet.

---

## The contract test is not a normal test

`tests/contract.test.js` mocks all five sources and asserts the exact
response envelope. n8n branches on `decision.isFamous` and reads a flat
`verdict`, so a renamed field breaks the workflow at runtime with no compile
error anywhere.

It asserts **required fields are present**, not that no fields were added.
Additions are harmless to consumers; removals and renames are not. That
distinction is deliberate — it catches breaking changes without being noisy
about additive ones.

If you change the envelope on purpose, update this file in the same commit
and say so in the PR. That is the point of the test: to force the change to
be a decision.

---

## Debugging a failing test

1. **Did an interceptor go unused?** `assert.equal(scope.isDone(), true)`
   tells you the request you thought you made never happened.
2. **Did something escape to the network?** If `disableNetConnect()` is on,
   you will see `NetConnectNotAllowedError` rather than a mystery.
3. **Is the cache serving a stale response?** Add `cache.clear()`.
4. **Is the test slow?** Something is waiting on a real timeout. Look for
   `replyWithError` with a plain object, or a missing interceptor for a
   retryable status.

Run one file with full output while debugging:

```bash
node --test --test-reporter=spec tests/wikipedia.test.js
```

---

## What not to test

- **That a mock was called.** Assert observable behaviour — the returned
  value — not `expect(mock).toHaveBeenCalled()`.
- **Third-party libraries.** Do not test that axios works.
- **Trivial glue.** A function that renames three fields does not need its
  own test file; it is covered by the service test.
- **Anything requiring a live API key.** Those are the `tests/testX.js`
  manual probes. They are useful when debugging an integration and useless
  as a gate, because they fail when the quota runs out.
