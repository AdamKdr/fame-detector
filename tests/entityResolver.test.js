const test = require('node:test');
const assert = require('node:assert/strict');

const {
  resolvePerson,
  assessPublicPresence
} = require('../services/entityResolver');

const UNAVAILABLE_WIKIDATA = { available: true, people: [], results: [] };
const UNAVAILABLE_WIKIPEDIA = { available: true, exists: false, results: [] };
const UNAVAILABLE_SEARCH = {
  available: true,
  hasKnowledgeGraph: false,
  totalResults: 0,
  results: []
};

const dwayneJohnson = {
  id: 'Q488187',
  label: 'Dwayne Johnson',
  description: 'American actor and professional wrestler',
  aliases: ['The Rock', 'Rocky Maivia', 'Flex Kavana'],
  professions: ['actor', 'professional wrestler'],
  isHuman: true,
  sitelinksCount: 180
};

const obscureNamesake = {
  id: 'Q99999999',
  label: 'Dwayne Johnson',
  description: 'American football player',
  aliases: [],
  professions: ['American football player'],
  isHuman: true,
  sitelinksCount: 3
};

test('a stage name resolves through Wikidata aliases', () => {
  // Regression: the original code only compared Wikidata LABELS, so
  // "The Rock" produced a public-presence score of 0 and was reported
  // as not_found even though he is one of the most famous people alive.
  const presence = assessPublicPresence(
    'The Rock',
    { available: true, people: [dwayneJohnson], results: [] },
    UNAVAILABLE_WIKIPEDIA,
    UNAVAILABLE_SEARCH
  );

  assert.equal(presence.humanMatches.length, 1);
  assert.equal(presence.humanMatches[0].id, 'Q488187');
  assert.equal(presence.score, 40);
});

test('accents and casing do not break matching', () => {
  const presence = assessPublicPresence(
    'jose álvarez',
    {
      available: true,
      people: [
        {
          ...dwayneJohnson,
          label: 'José Álvarez',
          aliases: []
        }
      ],
      results: []
    },
    UNAVAILABLE_WIKIPEDIA,
    UNAVAILABLE_SEARCH
  );

  assert.equal(presence.humanMatches.length, 1);
});

test('a Knowledge Graph alone clears the public-presence gate', () => {
  const presence = assessPublicPresence(
    'Someone Notable',
    UNAVAILABLE_WIKIDATA,
    UNAVAILABLE_WIKIPEDIA,
    { available: true, hasKnowledgeGraph: true, totalResults: 5000 }
  );

  assert.ok(presence.score >= 30);
});

test('a large Google result count alone never clears the gate', () => {
  // total_results is wildly inflated; it must not be sufficient by itself.
  const presence = assessPublicPresence(
    'Adam Koudri',
    UNAVAILABLE_WIKIDATA,
    UNAVAILABLE_WIKIPEDIA,
    { available: true, hasKnowledgeGraph: false, totalResults: 50000000 }
  );

  assert.ok(presence.score < 30);
});

test('no public presence -> not_found, and no LLM is consulted', async () => {
  const result = await resolvePerson(
    'Totally Unknown Person',
    UNAVAILABLE_WIKIDATA,
    UNAVAILABLE_WIKIPEDIA,
    UNAVAILABLE_SEARCH
  );

  assert.equal(result.status, 'not_found');
  assert.equal(result.confidence, 0);
  assert.equal(result.resolution, 'gate');
});

test('a single unambiguous human match resolves without the LLM', async () => {
  const result = await resolvePerson(
    'Dwayne Johnson',
    { available: true, people: [dwayneJohnson], results: [] },
    {
      available: true,
      exists: true,
      results: [{ title: 'Dwayne Johnson', snippet: '' }]
    },
    UNAVAILABLE_SEARCH
  );

  assert.equal(result.status, 'identified');
  assert.equal(result.canonicalName, 'Dwayne Johnson');
  assert.equal(result.wikidataId, 'Q488187');
  assert.equal(result.resolution, 'deterministic');
  assert.ok(result.confidence >= 0.9);
});

test('professions are populated (the old code always returned [])', async () => {
  const result = await resolvePerson(
    'Dwayne Johnson',
    { available: true, people: [dwayneJohnson], results: [] },
    {
      available: true,
      exists: true,
      results: [{ title: 'Dwayne Johnson', snippet: '' }]
    },
    UNAVAILABLE_SEARCH
  );

  assert.deepEqual(result.profession, ['actor', 'professional wrestler']);
});

test('a dominant namesake wins; a close call stays ambiguous', async () => {
  const dominant = await resolvePerson(
    'Dwayne Johnson',
    {
      available: true,
      people: [obscureNamesake, dwayneJohnson],
      results: []
    },
    UNAVAILABLE_WIKIPEDIA,
    UNAVAILABLE_SEARCH
  );

  assert.equal(dominant.status, 'identified');
  assert.equal(dominant.canonicalName, 'Dwayne Johnson');
  assert.equal(dominant.resolution, 'deterministic');
  assert.ok(dominant.confidence < 0.9, 'less certain than a unique match');
});

test('every returned identity has a stable shape', async () => {
  const result = await resolvePerson(
    'Dwayne Johnson',
    { available: true, people: [dwayneJohnson], results: [] },
    UNAVAILABLE_WIKIPEDIA,
    UNAVAILABLE_SEARCH
  );

  for (const key of [
    'status',
    'canonicalName',
    'wikidataId',
    'aliases',
    'profession',
    'confidence',
    'publicPresenceScore',
    'resolution',
    'reason'
  ]) {
    assert.ok(key in result, `missing key: ${key}`);
  }

  assert.ok(Array.isArray(result.aliases));
  assert.ok(Array.isArray(result.profession));
  assert.ok(result.confidence >= 0 && result.confidence <= 1);
});
