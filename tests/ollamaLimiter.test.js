/**
 * Tests for the Ollama concurrency limiter in services/ollama.js.
 *
 * These exist because of a measured failure, not a hypothetical one: on
 * 2026-09-09 a 14-name batch took 422s, and ~86% of that was two Ollama
 * calls each burning 3 x 120s of timeouts. Ollama answers generation
 * requests serially, so the fix is to stop piling requests onto it and to
 * stop retrying a request that only timed out because of the pile-up.
 *
 * `tests/setup.js` sets OLLAMA_ENABLED=false, so config.ollama.enabled has
 * to be turned back on here for anything to be exercised.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

const httpPath = require.resolve('../utils/http.js');

// services/ollama.js destructures { postJSON, getJSON } from utils/http at
// load time, so the stub must already be in require.cache when it is
// required. Patching the exports afterwards would have no effect.
const state = {
  inFlight: 0,
  maxInFlight: 0,
  calls: [],
  delayMs: 15,
  ok: true,
  rejectFirst: false
};

function fakePost(url, options) {
  state.calls.push({ url, options });

  if (state.rejectFirst && state.calls.length === 1) {
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    state.inFlight -= 1;
    return Promise.reject(new Error('socket hang up'));
  }

  state.inFlight += 1;
  state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);

  return new Promise((resolve) => {
    setTimeout(() => {
      state.inFlight -= 1;
      resolve(
        state.ok
          ? {
              ok: true,
              data: { response: '{"username": null}' },
              error: null
            }
          : {
              ok: false,
              data: null,
              error: { status: null, message: 'ECONNABORTED' }
            }
      );
    }, state.delayMs);
  });
}

const stub = new Module(httpPath, null);
stub.filename = httpPath;
stub.path = path.dirname(httpPath);
stub.loaded = true;
stub.exports = {
  getJSON: async () => ({ ok: true, data: {}, error: null }),
  postJSON: (url, options) => fakePost(url, options),
  request: async () => ({ ok: true, data: {}, error: null })
};
require.cache[httpPath] = stub;

const config = require('../src/config');
const { askOllama, safeAskOllama } = require('../services/ollama');

const DEFAULTS = { ...config.ollama };

/** Fail fast rather than hang the suite if a slot is leaked. */
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`timed out: ${label}`)), ms)
    )
  ]);
}

test.beforeEach(() => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.calls.length = 0;
  state.delayMs = 15;
  state.ok = true;
  state.rejectFirst = false;

  Object.assign(config.ollama, DEFAULTS);
  config.ollama.enabled = true;
});

test('one generate call in flight when maxConcurrency is 1', async () => {
  config.ollama.maxConcurrency = 1;

  await Promise.all(Array.from({ length: 4 }, () => askOllama('pick one')));

  assert.equal(state.maxInFlight, 1);
  assert.equal(state.calls.length, 4);
});

test('calls run one after another rather than overlapping', async () => {
  config.ollama.maxConcurrency = 1;
  state.delayMs = 15;

  const startedAt = Date.now();
  await Promise.all(Array.from({ length: 4 }, () => askOllama('pick one')));
  const elapsed = Date.now() - startedAt;

  // Serialised: 4 x 15ms. Unserialised this finishes in ~15ms, so the gap
  // between the two is far wider than timer jitter.
  assert.ok(
    elapsed >= 45,
    `expected at least 45ms for 4 serialised calls, got ${elapsed}ms`
  );
});

test('the configured limit is honoured, not hardcoded to 1', async () => {
  config.ollama.maxConcurrency = 3;

  await Promise.all(Array.from({ length: 6 }, () => askOllama('pick one')));

  assert.equal(state.maxInFlight, 3);
});

test('generate calls do not retry', async () => {
  await askOllama('pick one');

  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].options.retries, config.ollama.maxRetries);
  assert.equal(config.ollama.maxRetries, 0);
});

test('the generate call uses the Ollama timeout', async () => {
  await askOllama('pick one');

  assert.equal(state.calls[0].options.timeout, config.ollama.timeoutMs);
});

test('a failed generate still falls back instead of throwing', async () => {
  state.ok = false;

  const result = await safeAskOllama('pick one');

  assert.equal(result.ok, false);
  assert.equal(result.data, null);
  assert.match(result.error, /Ollama request failed/);
});

test('a rejected request does not leak its slot', async () => {
  config.ollama.maxConcurrency = 1;
  state.rejectFirst = true;

  const results = await withTimeout(
    Promise.all(Array.from({ length: 3 }, () => safeAskOllama('pick one'))),
    2000,
    'a leaked slot should have left the later calls queued forever'
  );

  // The first fails, the rest must still have run rather than queuing behind
  // a slot that was never released.
  assert.equal(results[0].ok, false);
  assert.equal(results[1].ok, true);
  assert.equal(results[2].ok, true);
  assert.equal(state.calls.length, 3);
});

test('the defaults keep a slow model from holding a batch hostage', () => {
  // 90000, not a round 30s: measured generation time here is 38-48s, so a
  // shorter timeout would make every call fail rather than make it faster.
  assert.equal(config.ollama.timeoutMs, 90000);
  assert.equal(config.ollama.maxConcurrency, 1);
  assert.equal(config.ollama.maxRetries, 0);
});
