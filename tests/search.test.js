/**
 * Tests for services/search.js (SerpAPI).
 *
 * The free tier is 100 searches a month, so the caching behaviour tested at
 * the bottom is a budget concern, not a performance nicety.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const { searchPerson } = require('../services/search');

const SERP_HOST = 'https://serpapi.com';
const SERP_PATH = '/search.json';

const originalKey = process.env.SERPAPI_KEY;

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
  process.env.SERPAPI_KEY = 'test-key';
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
  if (originalKey === undefined) delete process.env.SERPAPI_KEY;
  else process.env.SERPAPI_KEY = originalKey;
});

test('a Knowledge Graph entry is detected and passed through', async () => {
  nock(SERP_HOST)
    .get(SERP_PATH)
    .query(true)
    .reply(200, {
      knowledge_graph: {
        title: 'Ada Lovelace',
        type: 'Mathematician',
        description: 'English mathematician'
      },
      search_information: { total_results: 4820000 },
      organic_results: []
    });

  const result = await searchPerson('Ada Lovelace');

  assert.equal(result.available, true);
  assert.equal(result.hasKnowledgeGraph, true);
  assert.equal(result.knowledgeGraph.title, 'Ada Lovelace');
  assert.equal(result.totalResults, 4820000);
});

test('no Knowledge Graph means hasKnowledgeGraph is false, not undefined', async () => {
  nock(SERP_HOST)
    .get(SERP_PATH)
    .query(true)
    .reply(200, {
      search_information: { total_results: 1200 },
      organic_results: []
    });

  const result = await searchPerson('Ordinary Person');

  assert.equal(result.available, true);
  assert.equal(result.hasKnowledgeGraph, false);
  assert.equal(result.knowledgeGraph, null);
});

test('organic results are mapped and capped at 10', async () => {
  const organic = Array.from({ length: 25 }, (_, i) => ({
    title: `Result ${i}`,
    link: `https://example.com/${i}`,
    snippet: `snippet ${i}`,
    extraField: 'not wanted'
  }));

  nock(SERP_HOST)
    .get(SERP_PATH)
    .query(true)
    .reply(200, { organic_results: organic });

  const result = await searchPerson('Famous Person');

  assert.equal(result.results.length, 10);
  assert.deepEqual(Object.keys(result.results[0]).sort(), [
    'link',
    'snippet',
    'title'
  ]);
});

test('a missing key disables the signal without touching the network', async () => {
  delete process.env.SERPAPI_KEY;

  const result = await searchPerson('Anyone');

  assert.equal(result.available, false);
  assert.equal(result.totalResults, 0);
  assert.match(result.error, /SERPAPI_KEY/);
});

test('quota and auth errors get an actionable hint', async () => {
  // "request failed" alone would send someone hunting through the code.
  for (const status of [401, 403, 429]) {
    nock.cleanAll();

    // 429 is retryable, so enough interceptors must be queued for the
    // retry layer to exhaust itself (401/403 are not and use only one).
    nock(SERP_HOST).get(SERP_PATH).query(true).times(3).reply(status, {
      error: 'Your account has run out of searches.'
    });

    const result = await searchPerson('Anyone');

    assert.equal(result.available, false, `status ${status} should degrade`);
    assert.match(
      result.error,
      /quota|key/i,
      `status ${status} should explain itself: got "${result.error}"`
    );
  }
});

test('a server error degrades without a misleading quota hint', async () => {
  nock(SERP_HOST).get(SERP_PATH).query(true).times(3).reply(500, {
    error: 'Internal server error'
  });

  const result = await searchPerson('Anyone');

  assert.equal(result.available, false);
  assert.doesNotMatch(
    result.error,
    /quota/i,
    'a 500 is not a quota problem - do not send the operator down that path'
  );
});

test('successful searches are cached to protect the monthly quota', async () => {
  nock(SERP_HOST)
    .get(SERP_PATH)
    .query(true)
    .reply(200, { search_information: { total_results: 10 } });

  await searchPerson('Quota Person');
  await searchPerson('Quota Person');

  assert.equal(cache.stats().size, 1, 'second call should have hit the cache');
});
