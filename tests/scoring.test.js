const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateFameScore,
  classifyFame,
  logNormalize,
  TOTAL_MAX
} = require('../src/scoring/fameScore');

const { makeDecision, FAME_THRESHOLD } = require('../src/scoring/decision');
const { nameKey, namesMatch, splitFullName } = require('../utils/normalize');
const { extractJSON } = require('../services/ollama');
const config = require('../src/config');

/** All five sources answered. */
function fullEvidence(overrides = {}) {
  return {
    wikipedia: { available: true, exists: false, results: [] },
    pageviews: { available: true, totalViews: 0 },
    news: { available: true, totalArticles: 0 },
    search: { available: true, hasKnowledgeGraph: false, totalResults: 0 },
    wikidata: { available: true, people: [] },
    ...overrides
  };
}

test('nameKey is accent, case and punctuation insensitive', () => {
  assert.equal(nameKey('José  Álvarez!'), 'jose alvarez');
  assert.equal(nameKey('Jose Alvarez'), 'jose alvarez');
  assert.ok(namesMatch('José Álvarez', 'jose alvarez'));
  assert.ok(!namesMatch('Jose Alvarez', 'Jose Alvarez Jr'));
});

test('splitFullName keeps multi-word surnames together', () => {
  assert.deepEqual(splitFullName('Elon Reeve Musk'), {
    firstName: 'Elon',
    lastName: 'Reeve Musk'
  });
  assert.deepEqual(splitFullName('Prince'), {
    firstName: 'Prince',
    lastName: ''
  });
});

test('total component weight is exactly 100', () => {
  assert.equal(TOTAL_MAX, 100);
});

test('logNormalize clamps to 0..1 and is monotonic', () => {
  assert.equal(logNormalize(0, 1000), 0);
  assert.equal(logNormalize(-5, 1000), 0);
  assert.equal(logNormalize(1000, 1000), 1);
  assert.equal(
    logNormalize(10000, 1000),
    1,
    'values above reference clamp to 1'
  );
  assert.ok(logNormalize(100, 1000) < logNormalize(500, 1000));
});

test('a person with no signals scores 0', () => {
  const result = calculateFameScore(fullEvidence(), 0);

  assert.equal(result.score, 0);
  assert.equal(result.coverage, 1);
  assert.equal(result.reliable, true);
  assert.deepEqual(result.degradedSources, []);
});

test('a maximal person scores 100', () => {
  const result = calculateFameScore(
    fullEvidence({
      wikipedia: { available: true, exists: true, results: [{ title: 'X' }] },
      pageviews: { available: true, totalViews: 50000000 },
      news: { available: true, totalArticles: 5000 },
      search: {
        available: true,
        hasKnowledgeGraph: true,
        totalResults: 50000000
      },
      wikidata: { available: true, people: [{ id: 'Q1' }] }
    }),
    1
  );

  assert.equal(result.score, 100);
  assert.equal(result.coverage, 1);
});

test('a dead source is excluded instead of subtracting points', () => {
  // NewsAPI is down. Under the old summing logic the person would lose the
  // full news points and be scored out of 100 anyway.
  const result = calculateFameScore(
    fullEvidence({
      wikipedia: { available: true, exists: true, results: [{ title: 'X' }] },
      pageviews: { available: true, totalViews: 10000000 },
      news: { available: false, totalArticles: 0 },
      search: {
        available: true,
        hasKnowledgeGraph: true,
        totalResults: 1000000
      },
      wikidata: { available: true, people: [{ id: 'Q1' }] }
    }),
    1
  );

  // Earned 50 of the 50 points that were actually measurable
  // (social is switched off in tests, so the instrument tops out at 65).
  assert.equal(result.score, 100);
  assert.equal(result.coverage, 0.77);
  assert.deepEqual(result.degradedSources, ['newsCoverage']);
  assert.equal(result.reliable, true, '77% coverage is still reliable');
});

test('low coverage is flagged as unreliable', () => {
  const result = calculateFameScore(
    {
      wikipedia: { available: false },
      pageviews: { available: false },
      news: { available: false },
      search: { available: true, hasKnowledgeGraph: true, totalResults: 0 },
      wikidata: { available: false }
    },
    0.5
  );

  assert.equal(result.reliable, false);
  assert.ok(result.coverage < 0.5);
});

test('the fame threshold is the single source of truth', () => {
  assert.equal(FAME_THRESHOLD, config.fameThreshold);
  assert.equal(
    classifyFame(FAME_THRESHOLD),
    'famous',
    "hitting the threshold must agree with the 'famous' band"
  );
  assert.equal(makeDecision(FAME_THRESHOLD).isFamous, true);
  assert.equal(makeDecision(FAME_THRESHOLD - 1).isFamous, false);
});

test('makeDecision exposes the same threshold it uses', () => {
  const decision = makeDecision(10);

  assert.equal(decision.action, 'PASS');
  assert.equal(decision.threshold, FAME_THRESHOLD);
  assert.equal(decision.needsReview, false);
});

test('makeDecision flags low-evidence results for review', () => {
  assert.equal(makeDecision(80, { reliable: false }).needsReview, true);
  assert.equal(makeDecision(80, { reliable: true }).needsReview, false);
});

test('extractJSON survives models that wrap the object in prose', () => {
  assert.deepEqual(extractJSON('{"a":1}'), { a: 1 });
  assert.deepEqual(
    extractJSON('Sure! Here you go:\n{"a":1,"b":[1,2]}\nHope that helps.'),
    { a: 1, b: [1, 2] }
  );
  assert.throws(() => extractJSON('no json here'), /no JSON object/);
  assert.throws(() => extractJSON(undefined), /no text/);
});

// ---------------------------------------------------------------------------
// Social component integration
// ---------------------------------------------------------------------------

/** The social score result shape produced by src/scoring/socialScore.js. */
function socialEvidence(available, points) {
  return {
    social: {
      score: { available, points, max: 35 }
    }
  };
}

test.afterEach(() => {
  // The social tests below flip the switch; put it back.
  config.social.enabled = false;
});

test('a switched-off social component is not degraded, just absent', () => {
  config.social.enabled = false;

  const result = calculateFameScore(fullEvidence(), 0);

  assert.ok(!('socialPresence' in result.breakdown));
  assert.deepEqual(result.degradedSources, []);
  assert.equal(result.coverage, 1, 'the instrument is smaller, not broken');
});

test('an enabled social component counts toward the maximum', () => {
  config.social.enabled = true;

  const result = calculateFameScore(fullEvidence(socialEvidence(true, 0)), 0);

  assert.deepEqual(result.breakdown.socialPresence, { points: 0, max: 35 });
  assert.deepEqual(result.degradedSources, []);
  assert.equal(result.coverage, 1);
  assert.equal(result.score, 0, 'no signals anywhere, social included');
});

test('a maximal social presence lifts the score by its full allocation', () => {
  config.social.enabled = true;

  const withoutSocial = calculateFameScore(
    fullEvidence({
      wikipedia: { available: true, exists: true, results: [{ title: 'X' }] },
      pageviews: { available: true, totalViews: 50000000 },
      news: { available: true, totalArticles: 5000 },
      search: {
        available: true,
        hasKnowledgeGraph: true,
        totalResults: 50000000
      },
      wikidata: { available: true, people: [{ id: 'Q1' }] }
    }),
    1
  );

  const withSocial = calculateFameScore(
    fullEvidence({
      wikipedia: { available: true, exists: true, results: [{ title: 'X' }] },
      pageviews: { available: true, totalViews: 50000000 },
      news: { available: true, totalArticles: 5000 },
      search: {
        available: true,
        hasKnowledgeGraph: true,
        totalResults: 50000000
      },
      wikidata: { available: true, people: [{ id: 'Q1' }] },
      ...socialEvidence(true, 35)
    }),
    1
  );

  assert.equal(withoutSocial.score, 100, 'non-social max alone = 100%');
  assert.equal(withSocial.breakdown.socialPresence.points, 35);
  assert.equal(
    withSocial.score,
    100,
    '35/35 social points keep a maximal person at 100'
  );
});

test('an unreachable social signal is degraded, not scored as zero', () => {
  config.social.enabled = true;

  const result = calculateFameScore(fullEvidence(socialEvidence(false, 0)), 1);

  assert.deepEqual(result.breakdown.socialPresence, {
    points: 0,
    max: 35,
    excluded: true
  });
  assert.deepEqual(result.degradedSources, ['socialPresence']);
  assert.equal(result.coverage, 0.65);
  assert.equal(result.reliable, true, '65% coverage is still reliable');
});
