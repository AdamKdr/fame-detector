/**
 * Frozen API contract test.
 *
 * The n8n workflow branches on `decision.isFamous` and reads a flat
 * `verdict`, so the shape of the /analyze response is an integration
 * contract, not an implementation detail. Renaming or removing a field here
 * silently breaks the workflow at runtime with no compile error anywhere.
 *
 * Every external API is mocked, so this runs offline and deterministically.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const { analyzePerson } = require('../api/server');

// Shared nock fixtures, so the batch and HTTP tests can drive a real analysis
// with the same intercepts this file uses.
const {
  NEWS,
  mockWikidata,
  mockWikipediaSearch,
  mockWikipediaResolve,
  mockPageviews,
  mockSerpAPI,
  mockNews
} = require('./helpers/upstream');

/** The documented response envelope. Changing it is a breaking change. */
const CONTRACT = {
  topLevel: [
    'status',
    'input',
    'person',
    'social',
    'socialScore',
    'socialDiagnostics',
    'fame',
    'decision',
    'evidence',
    'meta',
    'reason',
    'warnings'
  ],
  input: ['firstName', 'lastName', 'fullName'],
  person: [
    'name',
    'canonicalName',
    'wikidataId',
    'aliases',
    'profession',
    'description',
    'confidence'
  ],
  fame: [
    'score',
    'classification',
    'coverage',
    'reliable',
    'breakdown',
    'degradedSources',
    'lanes'
  ],
  decision: ['isFamous', 'threshold', 'action', 'needsReview'],
  evidence: [
    'wikipedia',
    'pageviews',
    'wikidata',
    'search',
    'news',
    'social',
    'degradedSources'
  ],
  meta: ['resolution', 'publicPresenceScore', 'durationMs']
};

function assertHasAll(actual, required, label) {
  const missing = required.filter((key) => !(key in actual));
  assert.deepEqual(
    missing,
    [],
    `${label} is missing field(s): ${missing.join(', ')}`
  );
}

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
  process.env.SERPAPI_KEY = 'test-key';
  process.env.NEWS_API_KEY = 'test-key';
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

// ---------------------------------------------------------------------------
// Happy path: a clearly famous person
// ---------------------------------------------------------------------------

test('a famous person returns the full documented envelope', async () => {
  mockWikidata(
    [
      {
        id: 'Q7259',
        label: 'Ada Lovelace',
        description: 'English mathematician',
        aliases: ['Augusta Ada King']
      }
    ],
    { Q7259: { instanceOf: ['Q5'], occupations: ['Q170790'], sitelinks: 96 } },
    { Q170790: 'mathematician' }
  );

  mockWikipediaSearch([
    { title: 'Ada Lovelace', snippet: 'English mathematician', wordcount: 9000 }
  ]);
  mockWikipediaResolve('Ada Lovelace');
  mockPageviews([42000, 51000, 47000]);

  mockSerpAPI({
    knowledge_graph: { title: 'Ada Lovelace', type: 'Mathematician' },
    search_information: { total_results: 3000000 },
    organic_results: [
      { title: 'Ada Lovelace', link: 'https://x/1', snippet: 's' }
    ]
  });

  mockNews({ totalResults: 250, articles: [] });

  const result = await analyzePerson('Ada', 'Lovelace');

  // Envelope
  assert.deepEqual(
    Object.keys(result).sort(),
    CONTRACT.topLevel.slice().sort(),
    'top-level response shape changed - the n8n workflow reads these fields'
  );
  assertHasAll(result.input, CONTRACT.input, 'input');
  assertHasAll(result.person, CONTRACT.person, 'person');
  assertHasAll(result.fame, CONTRACT.fame, 'fame');
  assertHasAll(result.decision, CONTRACT.decision, 'decision');
  assertHasAll(result.evidence, CONTRACT.evidence, 'evidence');
  assertHasAll(result.meta, CONTRACT.meta, 'meta');

  // Identity
  assert.equal(result.status, 'famous');
  assert.equal(result.person.canonicalName, 'Ada Lovelace');
  assert.equal(result.person.wikidataId, 'Q7259');
  assert.deepEqual(result.person.profession, ['mathematician']);
  assert.equal(result.person.confidence, 0.95);

  // Decision - the field the n8n IF node branches on
  assert.equal(result.decision.isFamous, true);
  assert.equal(result.decision.action, 'FLAG');
  assert.equal(result.decision.threshold, 60);
  assert.equal(typeof result.decision.isFamous, 'boolean');

  // Social signal is disabled in the test environment; the fields must
  // still be present (stable envelope) and explicitly null.
  assert.equal(result.social, null);
  assert.equal(result.socialScore, null);

  // Score
  assert.equal(result.fame.coverage, 1, 'all sources answered');
  assert.equal(result.fame.reliable, true);
  assert.deepEqual(result.fame.degradedSources, []);
  assert.ok(
    result.fame.score >= 60,
    `expected a famous score, got ${result.fame.score}`
  );

  // Evidence summary
  assert.equal(result.evidence.wikipedia.exists, true);
  assert.equal(result.evidence.pageviews.totalViews, 140000);
  assert.equal(result.evidence.search.hasKnowledgeGraph, true);
  assert.equal(result.evidence.wikidata.humanCandidates, 1);
  assert.equal(result.evidence.news.totalArticles, 250);
  assert.deepEqual(result.evidence.degradedSources, []);

  assert.equal(typeof result.reason, 'string');
  assert.ok(result.meta.durationMs >= 0);
});

// ---------------------------------------------------------------------------
// Unknown person
// ---------------------------------------------------------------------------

test('an unknown person returns not_found with a null person', async () => {
  mockWikidata([], {}, {});
  mockWikipediaSearch([]);
  mockSerpAPI({
    search_information: { total_results: 3 },
    organic_results: []
  });

  const result = await analyzePerson('Nobody', 'Atall');

  assert.equal(result.status, 'not_found');
  assert.equal(result.person, null);
  assert.equal(result.evidence, null);
  assert.equal(result.fame.score, 0);
  assert.equal(result.fame.classification, 'unknown');
  assert.equal(result.fame.coverage, 0);
  assert.equal(result.fame.reliable, false);
  assert.equal(result.decision.isFamous, false);
  assert.equal(result.decision.action, 'PASS');
  assert.equal(result.meta.resolution, 'gate');
  assert.match(result.reason, /publicly documented/);
});

// ---------------------------------------------------------------------------
// Ambiguous person
// ---------------------------------------------------------------------------

test('an ambiguous name returns REVIEW and no invented score', async () => {
  // Two humans with comparable notability: neither dominates 5x, so the
  // deterministic resolver refuses to guess and the LLM is unavailable.
  mockWikidata(
    [
      { id: 'Q1', label: 'Alex Morgan', description: 'footballer' },
      { id: 'Q2', label: 'Alex Morgan', description: 'actor' }
    ],
    {
      Q1: { instanceOf: ['Q5'], sitelinks: 100 },
      Q2: { instanceOf: ['Q5'], sitelinks: 90 }
    },
    {}
  );

  mockWikipediaSearch([]);
  mockSerpAPI({
    search_information: { total_results: 500 },
    organic_results: []
  });

  const result = await analyzePerson('Alex', 'Morgan');

  assert.equal(result.status, 'ambiguous');
  assert.equal(
    result.fame,
    null,
    'a number here would imply more certainty than we have'
  );
  assert.equal(result.decision.action, 'REVIEW');
  assert.equal(result.decision.needsReview, true);
  assert.equal(result.decision.isFamous, false);
  assert.ok(
    result.person.confidence < 0.7,
    `confidence ${result.person.confidence} should be below the threshold`
  );
  assert.equal(result.meta.requiredConfidence, 0.7);
  assert.equal(result.meta.resolution, 'fallback');
});

// ---------------------------------------------------------------------------
// Degradation
// ---------------------------------------------------------------------------

test('a dead source is reported in degradedSources and lowers coverage', async () => {
  mockWikidata(
    [{ id: 'Q7259', label: 'Ada Lovelace', description: 'mathematician' }],
    { Q7259: { instanceOf: ['Q5'], sitelinks: 96 } },
    {}
  );

  mockWikipediaSearch([
    { title: 'Ada Lovelace', snippet: 'mathematician', wordcount: 9000 }
  ]);
  mockWikipediaResolve('Ada Lovelace');
  mockPageviews([42000]);

  mockSerpAPI({
    knowledge_graph: { title: 'Ada Lovelace' },
    search_information: { total_results: 3000000 },
    organic_results: []
  });

  // NewsAPI is down: 25 points of signal disappear but must not drag the
  // verdict down with it - the score is renormalised over what answered.
  nock(NEWS).get('/v2/everything').query(true).times(3).reply(503, {});

  const result = await analyzePerson('Ada', 'Lovelace');

  assert.ok(
    result.fame.degradedSources.includes('newsCoverage'),
    `expected newsCoverage to be degraded, got ${JSON.stringify(
      result.fame.degradedSources
    )}`
  );
  assert.ok(
    result.fame.coverage < 1,
    `coverage should drop below 1, got ${result.fame.coverage}`
  );
  assert.equal(result.evidence.news.available, false);
  assert.ok(
    result.evidence.degradedSources.includes('news'),
    'the evidence summary must flag it too'
  );
  assert.equal(result.decision.isFamous, true, 'still famous without news');
});

test('every status value is drawn from a known set', async () => {
  // The n8n workflow maps these to FAMOUS / NOT_FAMOUS / AMBIGUOUS /
  // NOT_FOUND / ERROR. Anything else would fall through unhandled.
  const allowed = ['famous', 'not_famous', 'ambiguous', 'not_found'];
  assert.deepEqual(allowed.sort(), [
    'ambiguous',
    'famous',
    'not_famous',
    'not_found'
  ]);

  mockWikidata([], {}, {});
  mockWikipediaSearch([]);
  mockSerpAPI({ search_information: { total_results: 0 } });

  const result = await analyzePerson('Someone', 'Unknown');

  assert.ok(
    allowed.includes(result.status),
    `unexpected status ${result.status}`
  );
});
