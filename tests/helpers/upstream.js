/**
 * Shared nock fixtures for the external APIs the pipeline calls.
 *
 * Extracted from contract.test.js so the batch and HTTP-layer tests can drive
 * a real (mocked) analysis instead of re-declaring the same interceptors.
 * Every helper is offline and deterministic: nothing here touches the network.
 *
 * Wikidata is matched by `action` rather than by call order, so tests may
 * declare these in any order and may omit sources they do not care about -
 * an unmocked source simply degrades, which is itself worth testing.
 */

const nock = require('nock');

const WIKIDATA = 'https://www.wikidata.org';
const WIKI = 'https://en.wikipedia.org';
const PAGEVIEWS = 'https://wikimedia.org';
const SERP = 'https://serpapi.com';
const NEWS = 'https://newsapi.org';

const API = '/w/api.php';

/** Loopback must stay open: the HTTP tests talk to their own listener. */
function blockOutsideWorld() {
  nock.disableNetConnect();
  nock.enableNetConnect(/(127\.0\.0\.1|localhost)/);
}

function wikidataSearch(items) {
  return { search: items };
}

function wikidataEntities(entries) {
  const entities = {};

  for (const [id, entry] of Object.entries(entries)) {
    entities[id] = {
      claims: {
        P31: (entry.instanceOf || []).map((typeId) => ({
          mainsnak: { datavalue: { value: { id: typeId } } }
        })),
        P106: (entry.occupations || []).map((occupationId) => ({
          mainsnak: { datavalue: { value: { id: occupationId } } }
        }))
      },
      sitelinks: Object.fromEntries(
        Array.from({ length: entry.sitelinks || 0 }, (_, i) => [`w${i}`, {}])
      )
    };
  }

  return { entities };
}

function wikidataLabels(map) {
  const entities = {};
  for (const [id, label] of Object.entries(map)) {
    entities[id] = { labels: { en: { value: label } } };
  }
  return { entities };
}

/**
 * @param options.name  Scope the search intercept to one name, so several
 *   people can be mocked side by side without stealing each other's replies.
 * @param options.delay Hold the search reply back by N ms. Used to make
 *   concurrent requests complete out of order, which is the only way to test
 *   that a batch preserves input order.
 */
function mockWikidata(items, entities, labels, options = {}) {
  const { name, delay = 0 } = options;

  const search = nock(WIKIDATA)
    .get(API)
    .query(
      (q) =>
        q.action === 'wbsearchentities' &&
        (name === undefined || q.search === name)
    );

  if (delay > 0) search.delay(delay);
  search.reply(200, wikidataSearch(items));

  nock(WIKIDATA)
    .get(API)
    .query(
      (q) => q.action === 'wbgetentities' && String(q.props).includes('claims')
    )
    .reply(200, wikidataEntities(entities));

  nock(WIKIDATA)
    .get(API)
    .query(
      (q) => q.action === 'wbgetentities' && String(q.props).includes('labels')
    )
    .reply(200, wikidataLabels(labels || {}));
}

function mockWikipediaSearch(results) {
  nock(WIKI)
    .get(API)
    .query((q) => q.list === 'search')
    .reply(200, { query: { search: results } });
}

function mockWikipediaResolve(title) {
  nock(WIKI)
    .get(API)
    .query((q) => q.prop === 'info')
    .reply(200, { query: { pages: { '-1': { title } } } });
}

function mockPageviews(views) {
  nock(PAGEVIEWS)
    .get(/per-article\//)
    .reply(200, { items: views.map((views) => ({ views })) });
}

function mockSerpAPI(body) {
  nock(SERP).get('/search.json').query(true).reply(200, body);
}

function mockNews(body) {
  nock(NEWS).get('/v2/everything').query(true).reply(200, body);
}

/**
 * Wire every source for one unambiguously famous person.
 *
 * `id` is unique per call so several different people can be mocked in the
 * same test without their Wikidata intercepts colliding.
 */
function mockFamousPerson({
  id = 'Q7259',
  name = 'Ada Lovelace',
  delay = 0
} = {}) {
  mockWikidata(
    [{ id, label: name, description: 'a well known person', aliases: [] }],
    { [id]: { instanceOf: ['Q5'], occupations: ['Q170790'], sitelinks: 96 } },
    { Q170790: 'mathematician' },
    { name, delay }
  );

  mockWikipediaSearch([{ title: name, snippet: 'known', wordcount: 9000 }]);
  mockWikipediaResolve(name);
  mockPageviews([42000, 51000, 47000]);

  mockSerpAPI({
    knowledge_graph: { title: name, type: 'Person' },
    search_information: { total_results: 3_000_000 },
    organic_results: [{ title: name, link: 'https://x/1', snippet: 's' }]
  });

  mockNews({ totalResults: 250, articles: [] });
}

module.exports = {
  WIKIDATA,
  WIKI,
  PAGEVIEWS,
  SERP,
  NEWS,
  API,
  blockOutsideWorld,
  wikidataSearch,
  wikidataEntities,
  wikidataLabels,
  mockWikidata,
  mockWikipediaSearch,
  mockWikipediaResolve,
  mockPageviews,
  mockSerpAPI,
  mockNews,
  mockFamousPerson
};
