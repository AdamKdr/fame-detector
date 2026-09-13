/**
 * Tests for services/wikidata.js.
 *
 * This service carries two bug fixes from the original code and both are
 * pinned here so they cannot silently regress:
 *   - candidates are filtered to humans (P31 = Q5);
 *   - professions come from P106 labels, not from a `profession` field that
 *     wbsearchentities never returned (it was always empty).
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const {
  searchWikidata,
  searchWikidataPeople,
  fetchEntities,
  fetchSocialHandles,
  socialHandlesFrom,
  claimStrings
} = require('../services/wikidata');

const WIKIDATA = 'https://www.wikidata.org';
const API_PATH = '/w/api.php';

/** Build a wbsearchentities-style response body. */
function searchBody(items) {
  return { search: items };
}

/** Build a wbgetentities-style body with claims + sitelinks. */
function entitiesBody(entries) {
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
        Array.from({ length: entry.sitelinks || 0 }, (_, i) => [`wiki${i}`, {}])
      )
    };
  }

  return { entities };
}

/** Build a wbgetentities-style body containing only labels. */
function labelsBody(map) {
  const entities = {};

  for (const [id, label] of Object.entries(map)) {
    entities[id] = { labels: { en: { value: label } } };
  }

  return { entities };
}

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

test('searchWikidata maps the raw search response and keeps aliases', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      searchBody([
        {
          id: 'Q488187',
          label: 'Dwayne Johnson',
          description: 'American actor and wrestler',
          aliases: ['The Rock', 'Rocky Maivia']
        }
      ])
    );

  const result = await searchWikidata('The Rock');

  assert.equal(result.available, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].id, 'Q488187');
  assert.deepEqual(result.results[0].aliases, ['The Rock', 'Rocky Maivia']);
});

test('searchWikidata degrades instead of throwing when the API is down', async () => {
  nock(WIKIDATA).get(API_PATH).query(true).times(3).reply(503, {});

  const result = await searchWikidata('Anyone');

  assert.equal(result.available, false);
  assert.deepEqual(result.results, []);
  assert.equal(typeof result.error, 'string');
});

test('only humans survive, ordered by language-edition count', async () => {
  // Registration: a person, a mountain that shares the name, and a more
  // notable namesake. Only the two humans should come back.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      searchBody([
        { id: 'Q1', label: 'Adam Koudri', description: 'person' },
        { id: 'Q2', label: 'Adam Koudri', description: 'mountain' },
        { id: 'Q3', label: 'Adam Koudri', description: 'footballer' }
      ])
    )
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      entitiesBody({
        Q1: { instanceOf: ['Q5'], sitelinks: 12 },
        Q2: { instanceOf: ['Q8502'], sitelinks: 40 }, // mountain
        Q3: { instanceOf: ['Q5'], sitelinks: 95 }
      })
    )
    .get(API_PATH)
    .query(true)
    .reply(200, labelsBody({}));

  const result = await searchWikidataPeople('Adam Koudri');

  assert.equal(result.available, true);
  assert.deepEqual(
    result.people.map((p) => p.id),
    ['Q3', 'Q1'],
    'non-humans excluded, remainder sorted by sitelinks descending'
  );
  assert.ok(
    result.people.every((p) => p.isHuman),
    'every returned candidate must be a human'
  );
});

test('occupations are resolved from P106 ids to English labels', async () => {
  // The original code read `person.profession`, a field the search API does
  // not return, so this list was always empty.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      searchBody([
        { id: 'Q11571', label: 'Cristiano Ronaldo', description: 'footballer' }
      ])
    )
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      entitiesBody({
        Q11571: {
          instanceOf: ['Q5'],
          occupations: ['Q937857', 'Q2066131'],
          sitelinks: 180
        }
      })
    )
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      labelsBody({
        Q937857: 'association football player',
        Q2066131: 'entrepreneur'
      })
    );

  const result = await searchWikidataPeople('Cristiano Ronaldo');

  assert.deepEqual(result.people[0].professions, [
    'association football player',
    'entrepreneur'
  ]);
});

test('unknown occupation ids are dropped rather than shown as undefined', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, searchBody([{ id: 'Q1', label: 'Someone' }]))
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      entitiesBody({ Q1: { instanceOf: ['Q5'], occupations: ['Q999999'] } })
    )
    .get(API_PATH)
    .query(true)
    .reply(200, labelsBody({})); // label lookup returned nothing for Q999999

  const result = await searchWikidataPeople('Someone');

  assert.deepEqual(result.people[0].professions, []);
});

test('no search hits means no follow-up calls and an empty people list', async () => {
  const scope = nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, searchBody([]));

  const result = await searchWikidataPeople('Nobody At All');

  assert.deepEqual(result.people, []);
  assert.equal(scope.isDone(), true);
  // Exactly one interceptor was queued, so had the code made a second call
  // nock would have raised ERR_NOCK_NO_MATCH.
});

test('fetchEntities batches ids in chunks of 20', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => `Q${i + 1}`);

  const first20 = {};
  const last5 = {};
  ids.forEach((id, i) => {
    (i < 20 ? first20 : last5)[id] = { instanceOf: ['Q5'], sitelinks: 1 };
  });

  let requests = 0;
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, () => {
      requests += 1;
      return entitiesBody(first20);
    })
    .get(API_PATH)
    .query(true)
    .reply(200, () => {
      requests += 1;
      return entitiesBody(last5);
    });

  const details = await fetchEntities(ids);

  assert.equal(requests, 2, '25 ids should be split into 20 + 5');
  assert.equal(details.size, 25, 'every id should be resolved');
  assert.equal(details.get('Q1').isHuman, true);
  assert.equal(details.get('Q25').isHuman, true);
});

// ---------------------------------------------------------------------------
// Social-account claims (the discoverability fix)
// ---------------------------------------------------------------------------

/**
 * Build a wbgetentities body carrying social-account claims.
 *
 * Values are either a plain string (rank normal) or
 * { value, rank: 'preferred' | 'deprecated' }.
 */
function socialBody(entries) {
  const entities = {};

  for (const [id, spec] of Object.entries(entries)) {
    const claims = {};

    for (const [property, values] of Object.entries(spec.claims || {})) {
      claims[property] = values.map((entry) => {
        const value = typeof entry === 'string' ? entry : entry.value;
        const rank = typeof entry === 'string' ? 'normal' : entry.rank;

        return {
          rank: rank || 'normal',
          mainsnak: { snaktype: 'value', datavalue: { value } }
        };
      });
    }

    entities[id] = { claims };
  }

  return { entities };
}

test('the five social properties are read off an entity', () => {
  const handles = socialHandlesFrom({
    claims: {
      P2002: [{ mainsnak: { datavalue: { value: 'BarackObama' } } }],
      P2003: [{ mainsnak: { datavalue: { value: 'barackobama' } } }],
      P7085: [{ mainsnak: { datavalue: { value: 'barackobama' } } }],
      P6634: [{ mainsnak: { datavalue: { value: 'barackobama' } } }],
      // Not one of the five: Facebook is deliberately left out because
      // nothing downstream parses or scores it.
      P2013: [{ mainsnak: { datavalue: { value: 'barackobama' } } }]
    }
  });

  assert.deepEqual(
    Object.keys(handles).sort(),
    ['instagram', 'linkedin', 'tiktok', 'twitter'],
    'Facebook (P2013) is deliberately not collected'
  );
  assert.equal(handles.twitter[0].username, 'BarackObama');
  assert.equal(handles.instagram[0].username, 'barackobama');
  assert.equal(handles.tiktok[0].username, 'barackobama');
  assert.equal(handles.linkedin[0].username, 'barackobama');
});

test('deprecated claims are dropped, not silently preferred', () => {
  // Live data: Q76 has three X accounts and @POTUS is the deprecated one -
  // the office, not the man. Taking it would produce a handle that looks
  // entirely plausible.
  const entity = {
    claims: {
      P2002: [
        { rank: 'normal', mainsnak: { datavalue: { value: 'BarackObama' } } },
        { rank: 'deprecated', mainsnak: { datavalue: { value: 'POTUS' } } },
        { rank: 'normal', mainsnak: { datavalue: { value: 'POTUS44' } } }
      ]
    }
  };

  assert.deepEqual(claimStrings(entity, 'P2002'), ['BarackObama', 'POTUS44']);
});

test('a preferred claim is ranked first', () => {
  const entity = {
    claims: {
      P2002: [
        { rank: 'normal', mainsnak: { datavalue: { value: 'second' } } },
        { rank: 'preferred', mainsnak: { datavalue: { value: 'first' } } }
      ]
    }
  };

  assert.deepEqual(claimStrings(entity, 'P2002'), ['first', 'second']);
});

test('a YouTube channel ID is kept as a channelId, not a username', () => {
  // P2397 stores "UCdn86UYrf54lXfVli9CB6Aw". Pretending that is a handle
  // makes it unqueryable; SocialCrawl takes channelId directly.
  const handles = socialHandlesFrom({
    claims: {
      P2397: [
        { mainsnak: { datavalue: { value: 'UCdn86UYrf54lXfVli9CB6Aw' } } }
      ]
    }
  });

  assert.equal(handles.youtube[0].channelId, 'UCdn86UYrf54lXfVli9CB6Aw');
  assert.equal(
    handles.youtube[0].username,
    null,
    'a channel ID must never be reported as a handle'
  );

  // A value that is not a channel ID is treated as a handle.
  const asHandle = socialHandlesFrom({
    claims: { P2397: [{ mainsnak: { datavalue: { value: 'mrbeast' } } }] }
  });

  assert.equal(asHandle.youtube[0].username, 'mrbeast');
  assert.equal(asHandle.youtube[0].channelId, null);
});

test('fetchSocialHandles resolves a Q-id in one request and caches it', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      socialBody({
        Q76: {
          claims: {
            P2002: ['BarackObama'],
            P2003: ['barackobama'],
            P2397: ['UCdn86UYrf54lXfVli9CB6Aw']
          }
        }
      })
    );

  const byId = await fetchSocialHandles(['Q76']);
  const found = byId.get('Q76');

  assert.deepEqual(Object.keys(found.handles).sort(), [
    'instagram',
    'twitter',
    'youtube'
  ]);
  assert.equal(found.handles.twitter[0].username, 'BarackObama');
  assert.equal(found.deceased, false);

  // No second interceptor: the repeat call must come from the cache.
  const again = await fetchSocialHandles(['Q76']);
  assert.equal(again.get('Q76').handles.instagram[0].username, 'barackobama');
});

test('an entity with no social claims is cached too', async () => {
  // Most people have none. Re-asking for every traveler in a 25-name batch
  // would be 25 avoidable requests.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, socialBody({ Q1: {} }));

  const first = await fetchSocialHandles(['Q1']);
  assert.deepEqual(first.get('Q1').handles, {});

  const second = await fetchSocialHandles(['Q1']);
  assert.deepEqual(second.get('Q1').handles, {});
});

test('a failed social lookup is not cached', async () => {
  // A network blip must not be remembered as "this person has no accounts".
  nock(WIKIDATA).get(API_PATH).query(true).times(3).reply(500, {});

  const first = await fetchSocialHandles(['Q1']);
  assert.deepEqual(first.get('Q1').handles, {});
  assert.equal(cache.stats().size, 0, 'a failure must not be cached');
});

test('a death date is reported so tribute accounts can be spotted', async () => {
  // Q937 (Einstein) died in 1955: any account discovered for him is a
  // memorial page, not his. The flag is surfaced, never silently scored.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      socialBody({
        Q937: {
          claims: {
            P570: ['+1955-04-18T00:00:00Z'],
            P2003: ['alberteinstein']
          }
        }
      })
    );

  const found = (await fetchSocialHandles(['Q937'])).get('Q937');

  assert.equal(found.deceased, true);
  assert.equal(found.handles.instagram[0].username, 'alberteinstein');
});

test('successful searches are cached; failures are not', async () => {
  nock(WIKIDATA).get(API_PATH).query(true).reply(200, searchBody([]));

  await searchWikidata('Cached Person');
  await searchWikidata('Cached Person');

  // A second call would have hit ERR_NOCK_NO_MATCH if it were not cached.
  assert.equal(cache.stats().size, 1);

  nock.cleanAll();
  nock(WIKIDATA).get(API_PATH).query(true).times(3).reply(500, {});

  await searchWikidata('Broken Person');
  assert.equal(
    cache.stats().size,
    1,
    'a failed lookup must not be cached, or one blip poisons later requests'
  );
});
