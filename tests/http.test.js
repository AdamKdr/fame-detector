/**
 * Tests for utils/http.js - the retry / timeout / error-normalisation layer.
 *
 * These matter more than they look. Before this layer existed, a single dead
 * upstream (Wikimedia 429s are routine when analysing in bulk) threw straight
 * out of Promise.all and the whole /analyze request returned a 500.
 */
require('./setup');

process.env.HTTP_MAX_RETRIES = '3';

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const { getJSON, postJSON, request } = require('../utils/http');

const HOST = 'http://upstream.test';

/**
 * Queue up a sequence of responses and count how many are actually served.
 *
 * Counting served responses (rather than inspecting nock's pendingMocks) is
 * the only reliable way to assert "this status must not be retried".
 */
function mockSequence(statuses, path = '/thing') {
  let served = 0;
  const scope = nock(HOST);

  for (const status of statuses) {
    scope.get(path).reply(status, () => {
      served += 1;
      return { served };
    });
  }

  return {
    scope,
    attempts: () => served,
    url: `${HOST}${path}`
  };
}

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

test('returns ok + parsed body on a 200', async () => {
  nock(HOST).get('/thing').reply(200, { hello: 'world' });

  const result = await getJSON(`${HOST}/thing`, { label: 'test' });

  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { hello: 'world' });
  assert.equal(result.error, null);
});

test('sends the configured User-Agent on every request', async () => {
  const scope = nock(HOST)
    .matchHeader('User-Agent', /FameDetector/)
    .get('/thing')
    .reply(200, {});

  await getJSON(`${HOST}/thing`, { label: 'test' });

  assert.equal(scope.isDone(), true, 'User-Agent header did not match');
});

test('forwards query params', async () => {
  const scope = nock(HOST)
    .get('/thing')
    .query({ q: '"Ada Lovelace"', limit: '5' })
    .reply(200, { ok: true });

  const result = await getJSON(`${HOST}/thing`, {
    params: { q: '"Ada Lovelace"', limit: '5' },
    label: 'test'
  });

  assert.equal(result.ok, true);
  assert.equal(scope.isDone(), true, 'query params did not match');
});

test('retryable statuses are retried until the configured cap', async () => {
  // 429 is the important one: Wikimedia returns it constantly when you
  // analyse more than a couple of people in a row.
  const mock = mockSequence([429, 429, 429]);

  const result = await getJSON(mock.url, { label: 'test' });

  assert.equal(result.ok, false);
  assert.equal(result.error.status, 429);
  assert.equal(mock.attempts(), 3, 'a 429 should be attempted 3 times');
});

test('a retryable status that recovers returns the successful body', async () => {
  const mock = mockSequence([429, 429, 200]);

  const result = await getJSON(mock.url, { label: 'test' });

  assert.equal(result.ok, true);
  assert.equal(result.data.served, 3, 'third attempt should have succeeded');
  assert.equal(mock.attempts(), 3);
});

test('non-retryable statuses are attempted exactly once', async () => {
  // Retrying a 404 or a 401 is pure waste: the answer will not change, and
  // it burns the caller's latency budget and the upstream's rate limit.
  for (const status of [400, 401, 404]) {
    // Each iteration needs a clean slate, otherwise the unconsumed
    // interceptors from the previous one get matched first.
    nock.cleanAll();

    const mock = mockSequence([status, status, status]);

    const result = await getJSON(mock.url, { label: 'test' });

    assert.equal(result.ok, false, `status ${status} should fail`);
    assert.equal(result.error.status, status);
    assert.equal(mock.attempts(), 1, `status ${status} must not be retried`);
  }
});

test('a network error code is retried', async () => {
  // Must be a real Error carrying .code. A plain object literal does not
  // survive nock's error plumbing: axios sees no code, treats the request as
  // still in flight and only gives up when the 15s timeout expires - which
  // makes this test take 15 seconds and pass for the wrong reason.
  const reset = new Error('socket hang up');
  reset.code = 'ECONNRESET';

  nock(HOST)
    .get('/thing')
    .replyWithError(reset)
    .get('/thing')
    .reply(200, { recovered: true });

  const result = await getJSON(`${HOST}/thing`, { label: 'test' });

  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { recovered: true });
});

test('a timeout yields ok:false instead of throwing', async () => {
  nock(HOST).get('/slow').times(3).delayConnection(300).reply(200, {});

  const result = await getJSON(`${HOST}/slow`, {
    timeout: 40,
    label: 'slow'
  });

  assert.equal(result.ok, false, 'a timeout must never escape as an exception');
  assert.equal(result.data, null);
});

test("returned data falls back to the caller's default on failure", async () => {
  nock(HOST).get('/thing').reply(404, {});

  const result = await getJSON(`${HOST}/thing`, {
    fallback: { items: [] },
    label: 'test'
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.data, { items: [] });
});

test('postJSON sends a JSON body', async () => {
  const scope = nock(HOST)
    .post('/generate', { model: 'llama3.1:8b', stream: false })
    .reply(200, { response: '{}' });

  const result = await postJSON(`${HOST}/generate`, {
    data: { model: 'llama3.1:8b', stream: false },
    label: 'test'
  });

  assert.equal(result.ok, true);
  assert.equal(scope.isDone(), true);
});

test('request() honours an explicit method', async () => {
  nock(HOST).delete('/thing').reply(200, { deleted: true });

  const result = await request('delete', `${HOST}/thing`, { label: 'test' });

  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { deleted: true });
});

test("the upstream's own error message is surfaced, not swallowed", async () => {
  // Three interceptors because a 500 is retryable; the point is that after
  // giving up we report what the server actually said.
  nock(HOST)
    .get('/thing')
    .times(3)
    .reply(500, { error: { message: 'backend down' } });

  const result = await getJSON(`${HOST}/thing`, { label: 'test' });

  assert.equal(result.ok, false);
  assert.equal(result.error.status, 500);
  assert.match(result.error.message, /backend down/);
});
