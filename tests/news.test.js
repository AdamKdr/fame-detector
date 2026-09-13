/**
 * Tests for services/news.js.
 *
 * Pins the quoting fix: an unquoted `q=Cristiano Ronaldo` matches every
 * article mentioning either name, which inflated article counts for people
 * with common first or last names.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const { searchNews } = require('../services/news');

const NEWS_HOST = 'https://newsapi.org';
const NEWS_PATH = '/v2/everything';

const originalKey = process.env.NEWS_API_KEY;

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
  process.env.NEWS_API_KEY = 'test-key';
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
  if (originalKey === undefined) delete process.env.NEWS_API_KEY;
  else process.env.NEWS_API_KEY = originalKey;
});

test('the query is quoted so both names must appear', async () => {
  let seenQuery = null;

  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query((query) => {
      seenQuery = query;
      return true;
    })
    .reply(200, { totalResults: 42, articles: [] });

  await searchNews('Cristiano Ronaldo');

  assert.equal(
    seenQuery.q,
    '"Cristiano Ronaldo"',
    'an unquoted query matches either name and wildly inflates the count'
  );
});

test('a date window is always sent', async () => {
  let seenQuery = null;

  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query((query) => {
      seenQuery = query;
      return true;
    })
    .reply(200, { totalResults: 0, articles: [] });

  await searchNews('Ada Lovelace');

  assert.match(seenQuery.from, /^\d{4}-\d{2}-\d{2}$/);
});

test('articles are mapped down to the fields callers need', async () => {
  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query(true)
    .reply(200, {
      totalResults: 2,
      articles: [
        {
          title: 'Ada Lovelace honoured',
          source: { name: 'BBC News' },
          publishedAt: '2026-01-02T03:04:05Z',
          url: 'https://example.com/a',
          content: 'long body we do not want to ship'
        }
      ]
    });

  const result = await searchNews('Ada Lovelace');

  assert.equal(result.available, true);
  assert.equal(result.totalArticles, 2);
  assert.deepEqual(Object.keys(result.articles[0]).sort(), [
    'publishedAt',
    'source',
    'title',
    'url'
  ]);
});

test('the free-plan cap is reported so scoring can interpret the number', async () => {
  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query(true)
    .reply(200, { totalResults: 100, articles: [] });

  const result = await searchNews('Taylor Swift');

  assert.equal(result.capped, true, '100 is the free-plan ceiling, not a fact');
});

test('a count below the cap is not flagged as capped', async () => {
  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query(true)
    .reply(200, { totalResults: 87, articles: [] });

  const result = await searchNews('Someone Smaller');

  assert.equal(result.capped, false);
});

test('a missing key disables the signal without touching the network', async () => {
  delete process.env.NEWS_API_KEY;

  const result = await searchNews('Anyone');

  assert.equal(result.available, false);
  assert.equal(result.totalArticles, 0);
  assert.match(result.error, /NEWS_API_KEY/);
});

test('an expired key degrades instead of throwing', async () => {
  nock(NEWS_HOST).get(NEWS_PATH).query(true).reply(401, {
    status: 'error',
    message: 'Your API key is invalid or incorrect.'
  });

  const result = await searchNews('Anyone');

  assert.equal(result.available, false);
  assert.match(result.error, /API key/i);
  assert.equal(cache.stats().size, 0, 'a failure must never be cached');
});

test('a successful lookup is cached', async () => {
  nock(NEWS_HOST)
    .get(NEWS_PATH)
    .query(true)
    .reply(200, { totalResults: 5, articles: [] });

  await searchNews('Cacheable Person');
  await searchNews('Cacheable Person');

  assert.equal(cache.stats().size, 1, 'second call should have hit the cache');
});
