/**
 * Tests for services/wikipedia.js.
 *
 * Two fixes from the original code are pinned here:
 *   - the pageviews window is computed from today, not hardcoded
 *     (it used to be /2026010100/2026082800/, which silently returns zero
 *     views the moment the date moves out of range);
 *   - redirects are resolved before asking for pageviews, because the
 *     pageviews API does not follow them. "The Rock" scored 0 without this.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const {
  searchWikipedia,
  getWikipediaPageViews,
  monthlyWindow
} = require('../services/wikipedia');

const WIKI = 'https://en.wikipedia.org';
const API_PATH = '/w/api.php';
const PAGEVIEWS_HOST = 'https://wikimedia.org';

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

test('a successful search maps results and flags existence', async () => {
  nock(WIKI)
    .get(API_PATH)
    .query(true)
    .reply(200, {
      query: {
        search: [
          {
            title: 'Ada Lovelace',
            snippet: 'English mathematician',
            wordcount: 4200
          }
        ]
      }
    });

  const result = await searchWikipedia('Ada Lovelace');

  assert.equal(result.available, true);
  assert.equal(result.exists, true);
  assert.equal(result.results.length, 1);
  assert.deepEqual(result.results[0], {
    title: 'Ada Lovelace',
    snippet: 'English mathematician',
    wordcount: 4200
  });
});

test('an empty result set means the article does not exist', async () => {
  nock(WIKI)
    .get(API_PATH)
    .query(true)
    .reply(200, { query: { search: [] } });

  const result = await searchWikipedia('Nobody At All');

  assert.equal(
    result.available,
    true,
    'the API answered - that is not an error'
  );
  assert.equal(result.exists, false);
});

test('a failing search degrades to available:false', async () => {
  nock(WIKI).get(API_PATH).query(true).times(3).reply(500, {});

  const result = await searchWikipedia('Anyone');

  assert.equal(result.available, false);
  assert.deepEqual(result.results, []);
  assert.ok(
    result.error,
    'an error message is required for the caller to show'
  );
});

test('pageviews follow a redirect before querying the metrics API', async () => {
  // The regression: the pageviews API does not follow redirects, so asking
  // for "The Rock" directly returns 404 and the person scored zero views.
  nock(WIKI)
    .get(API_PATH)
    .query(true)
    .reply(200, {
      query: {
        pages: {
          '-1': { title: 'Dwayne Johnson' }
        }
      }
    });

  const pageviews = nock(PAGEVIEWS_HOST)
    .get(
      /\/metrics\/pageviews\/per-article\/en\.wikipedia\/all-access\/user\/Dwayne_Johnson\/monthly\//
    )
    .reply(200, {
      items: [{ views: 120000 }, { views: 95000 }, { views: 88000 }]
    });

  const result = await getWikipediaPageViews('The Rock');

  assert.equal(result.available, true);
  assert.equal(result.title, 'Dwayne Johnson', 'the redirect must be followed');
  assert.equal(
    result.totalViews,
    303000,
    'views are summed across the whole window'
  );
  assert.equal(result.monthlyData.length, 3);
  assert.equal(pageviews.isDone(), true, 'pageviews URL was never called');
});

test('the pageview window rolls forward with the calendar', async () => {
  const { start, end } = monthlyWindow(12);

  // end is always the 1st of the current month: a partial month would
  // understate traffic and drag everyone's score down.
  assert.match(end, /^\d{4}(0[1-9]|1[0-2])0100$/);
  assert.match(start, /^\d{4}(0[1-9]|1[0-2])0100$/);

  const startMonth = Number(start.slice(4, 6));
  const startYear = Number(start.slice(0, 4));
  const endMonth = Number(end.slice(4, 6));
  const endYear = Number(end.slice(0, 4));

  const months = (endYear - startYear) * 12 + (endMonth - startMonth);

  assert.equal(months, 12, 'the window must span exactly 12 complete months');
});

test('the window is configurable and end is never in the future', () => {
  const { start, end } = monthlyWindow(6);

  const endYear = Number(end.slice(0, 4));
  const endMonth = Number(end.slice(4, 6));
  const now = new Date();

  const endAsDate = new Date(Date.UTC(endYear, endMonth - 1, 1));
  assert.ok(
    endAsDate <= new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    'the window must end at or before the start of the current month'
  );

  const months =
    (endYear - Number(start.slice(0, 4))) * 12 +
    (endMonth - Number(start.slice(4, 6)));
  assert.equal(months, 6);
});

test('a pageview failure degrades and is not cached', async () => {
  nock(WIKI)
    .get(API_PATH)
    .query(true)
    .reply(200, { query: { pages: { '-1': { title: 'Ada Lovelace' } } } });

  nock(PAGEVIEWS_HOST)
    .get(/per-article/)
    .times(3)
    .reply(503, {});

  const result = await getWikipediaPageViews('Ada Lovelace');

  assert.equal(result.available, false);
  assert.equal(result.totalViews, 0);
  assert.ok(result.error);
  assert.equal(
    cache.stats().size,
    0,
    'caching a failure would make the outage permanent for this name'
  );
});

test('successful pageview lookups are cached', async () => {
  nock(WIKI)
    .get(API_PATH)
    .query(true)
    .reply(200, { query: { pages: { '-1': { title: 'Ada Lovelace' } } } });

  nock(PAGEVIEWS_HOST)
    .get(/per-article/)
    .reply(200, { items: [{ views: 500 }] });

  const first = await getWikipediaPageViews('Ada Lovelace');
  const second = await getWikipediaPageViews('Ada Lovelace');

  assert.equal(first.available, true);
  assert.deepEqual(second, first, 'second call should come from cache');
  assert.equal(cache.stats().size, 1);
});
