/**
 * Tests for the Express HTTP layer and `POST /analyze/batch`.
 *
 * These were the two largest remaining coverage gaps after delivery: batch is
 * the endpoint n8n's traveler workflow actually depends on, and nothing drove
 * the HTTP layer at all - status codes, the body limit and input parsing were
 * verified by hand or not at all.
 *
 * The tests drive the real Express app over a loopback socket rather than
 * calling handlers directly, so routing, middleware and status codes are all
 * exercised. Only the upstream APIs are mocked.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const config = require('../src/config');
const { mockFamousPerson, blockOutsideWorld } = require('./helpers/upstream');
const { app } = require('../api/server');

let server = null;
let url = '';

test.before(async () => {
  // Block every external host; loopback stays open so the tests can reach
  // their own listener.
  blockOutsideWorld();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  if (server) server.close();
  nock.enableNetConnect();
});

test.beforeEach(() => {
  nock.cleanAll();
  cache.clear();
  process.env.SERPAPI_KEY = 'test-key';
  process.env.NEWS_API_KEY = 'test-key';
});

async function get(path) {
  const res = await fetch(url + path);
  return { status: res.status, body: await res.json() };
}

async function post(path, body) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

// ---------------------------------------------------------------------------
// Health and routing
// ---------------------------------------------------------------------------

test('GET /health reports the tuning the caller needs to interpret a score', async () => {
  const { status, body } = await get('/health');

  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.config.fameThreshold, config.fameThreshold);
  assert.equal(
    body.config.identityConfidenceThreshold,
    config.identityConfidenceThreshold
  );
  assert.equal(typeof body.uptimeSeconds, 'number');
  assert.equal(typeof body.cache.enabled, 'boolean');
});

test('an unknown route returns 404 with the method and path', async () => {
  const { status, body } = await get('/nope');

  assert.equal(status, 404);
  assert.match(body.error, /Unknown route/);
});

// ---------------------------------------------------------------------------
// Input parsing on /analyze
// ---------------------------------------------------------------------------

test('/analyze rejects a body with no usable name', async () => {
  for (const body of [{}, { name: '' }, { firstName: 'Ada' }]) {
    const res = await post('/analyze', body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(res.body.error, /firstName \+ lastName/);
  }
});

test('/analyze rejects a single-token name', async () => {
  // "Prince" has no space, so there is no surname to resolve against.
  const { status, body } = await post('/analyze', { name: 'Prince' });

  assert.equal(status, 400);
  assert.match(body.error, /containing both/);
});

test('/analyze accepts firstName + lastName and returns a verdict', async () => {
  mockFamousPerson({ id: 'Q7259', name: 'Ada Lovelace' });

  const { status, body } = await post('/analyze', {
    firstName: 'Ada',
    lastName: 'Lovelace'
  });

  assert.equal(status, 200);
  assert.equal(body.status, 'famous');
  assert.equal(body.decision.isFamous, true);
  assert.equal(body.person.canonicalName, 'Ada Lovelace');
});

test('a body over the 64kb limit is rejected, not processed', async () => {
  const huge = { name: `Ada ${'L'.repeat(70_000)}` };
  const res = await fetch(`${url}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(huge)
  });

  assert.equal(res.status, 413, 'an oversized body must not reach the handler');
});

// ---------------------------------------------------------------------------
// POST /analyze/batch - the endpoint n8n depends on
// ---------------------------------------------------------------------------

test('batch rejects a missing or empty list', async () => {
  for (const body of [{}, { travelers: [] }, { names: [] }]) {
    const res = await post('/analyze/batch', body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(res.body.error, /Provide a batch/);
  }
});

test('batch rejects a list over the configured maximum', async () => {
  const tooMany = Array.from(
    { length: config.batchMaxItems + 1 },
    () => 'Ada Lovelace'
  );

  const { status, body } = await post('/analyze/batch', { travelers: tooMany });

  assert.equal(status, 400);
  assert.match(body.error, /Batch too large/);
  assert.match(body.error, new RegExp(String(config.batchMaxItems)));
});

test('batch rejects a list where no entry can be parsed', async () => {
  const { status, body } = await post('/analyze/batch', {
    travelers: ['Prince', 42, null, {}]
  });

  assert.equal(status, 400);
  assert.match(body.error, /No valid traveler/);
});

test('batch accepts every documented input shape', async () => {
  const shapes = [
    ['Ada Lovelace'],
    { travelers: ['Ada Lovelace'] },
    { names: ['Ada Lovelace'] },
    { people: ['Ada Lovelace'] },
    { travelers: [{ firstName: 'Ada', lastName: 'Lovelace' }] }
  ];

  for (const body of shapes) {
    const res = await post('/analyze/batch', body);
    assert.equal(res.status, 200, `expected 200 for ${JSON.stringify(body)}`);
    assert.equal(res.body.summary.analyzed, 1);
    assert.ok(Array.isArray(res.body.results));
    assert.ok(Array.isArray(res.body.errors));
  }
});

test('batch keeps unparseable entries out of the results', async () => {
  // No upstreams are mocked, so every source degrades and each valid name
  // comes back not_found. That is exactly the split under test: bad input is
  // a parse error, a dead source is not.
  const { status, body } = await post('/analyze/batch', {
    travelers: ['Ada Lovelace', 'Prince', 'Grace Hopper']
  });

  assert.equal(status, 200);
  assert.equal(body.results.length, 2);
  assert.equal(body.errors.length, 1);
  assert.equal(body.errors[0].input, 'Prince');
  assert.match(body.errors[0].error, /Could not parse this traveler/);
});

test('batch summary counts every entry, including the rejected ones', async () => {
  const { body } = await post('/analyze/batch', {
    travelers: ['Ada Lovelace', 'Prince', 'Grace Hopper', 42]
  });

  assert.equal(body.summary.total, 4, 'total counts the whole batch');
  assert.equal(body.summary.analyzed, 2, 'only parseable entries are analyzed');
  assert.equal(body.summary.errors, 2, 'one unparseable string, one number');
  assert.equal(
    body.summary.analyzed + body.summary.errors,
    body.summary.total,
    'analyzed + errors must account for every entry'
  );
});

test('batch counts a famous traveler as famous', async () => {
  mockFamousPerson({ id: 'Q7259', name: 'Ada Lovelace' });

  const { body } = await post('/analyze/batch', {
    travelers: ['Ada Lovelace']
  });

  assert.equal(body.summary.analyzed, 1);
  assert.equal(body.summary.famous, 1);
  assert.equal(body.results[0].decision.isFamous, true);
});

test('batch preserves input order regardless of completion order', async () => {
  // Ordering is only worth testing if the batch really can run out of order.
  // With concurrency 1 every implementation "passes" by accident, so assert
  // the premise before testing the behaviour.
  assert.ok(
    config.batchConcurrency >= 3,
    `this test needs concurrency >= 3 to be meaningful, got ${config.batchConcurrency}`
  );

  // The FIRST name is the SLOWEST, so completion order is the reverse of input
  // order. An implementation that appends on completion rather than writing to
  // its own index will return the batch backwards.
  const names = ['Ada Lovelace', 'Grace Hopper', 'Katherine Johnson'];
  const delays = [150, 80, 10];

  names.forEach((name, i) => {
    mockFamousPerson({ id: `Q${1000 + i}`, name, delay: delays[i] });
  });

  const { body } = await post('/analyze/batch', { travelers: names });

  assert.deepEqual(
    body.results.map((r) => r.input.fullName),
    names,
    'results must come back in the order they were sent, not the order they finished'
  );
});

test('one failing traveler does not abort the rest of the batch', async () => {
  mockFamousPerson({ id: 'Q7259', name: 'Ada Lovelace' });

  // Only the first name has upstreams mocked; the others degrade. The batch
  // must still return 200 with a full accounting rather than a 500.
  const { status, body } = await post('/analyze/batch', {
    travelers: ['Ada Lovelace', 'Nobody Atall', 'Prince']
  });

  assert.equal(status, 200, 'a partial failure is not a server error');
  assert.equal(body.summary.total, 3);
  assert.equal(body.summary.analyzed, 2);
  assert.equal(body.summary.errors, 1);
});
