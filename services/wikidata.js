const { getJSON } = require('../utils/http');
const { nameKey } = require('../utils/normalize');
const log = require('../utils/logger');
const cache = require('./cache');

const API = 'https://www.wikidata.org/w/api.php';

const HUMAN = 'Q5';
const INSTANCE_OF = 'P31';
const OCCUPATION = 'P106';
const DATE_OF_DEATH = 'P570';

// Curated "this entity owns this account" assertions. These are edited by
// humans and sourced, so a value here is far stronger evidence than a URL
// that happened to rank in a search or a page the OSINT tool could load.
//
// They are also the ONLY way to reach three of the five platforms: Social
// Analyzer gets a login wall from Instagram, a 1.4KB stub from TikTok and
// HTTP 999 + reCAPTCHA from LinkedIn (docs/social-discovery-diagnosis.md).
//
// Measured coverage 2026-09 on 16 well-known entities: 11 carried at least
// one property (28 claims in total). Living celebrities are well covered -
// Dwayne Johnson (Q10738) has all four, Obama has five claims across four
// platforms - while historical figures carry none at all (Ada Lovelace,
// Douglas Adams, Carl Linnaeus, Plato). So this is a strong addition to the
// pipeline, never a replacement for the other two sources.
const SOCIAL_PROPERTIES = {
  twitter: 'P2002',
  instagram: 'P2003',
  tiktok: 'P7085',
  linkedin: 'P6634',
  youtube: 'P2397'
};

// P2397 is a CHANNEL ID, not a handle: "UCdn86UYrf54lXfVli9CB6Aw". Every
// value seen in the sample is UC + 22 chars. SocialCrawl's YouTube endpoint
// takes channelId directly, so the id is passed through untouched instead of
// being mistaken for a username.
const YOUTUBE_CHANNEL_ID = /^UC[\w-]{20,}$/;

// Several values per property are common (Obama has three X accounts). Keep
// a few ranked candidates - disambiguation decides - but cap the fan-out.
const MAX_VALUES_PER_PROPERTY = 3;

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function claimIds(entity, property) {
  const claims = entity?.claims?.[property] || [];

  return claims
    .map((claim) => claim?.mainsnak?.datavalue?.value?.id)
    .filter(Boolean);
}

/**
 * String values of a property, best rank first, de-duplicated.
 *
 * Deprecated claims are dropped. They are how Wikidata records an account
 * the person no longer uses, and picking one yields a handle that looks
 * completely plausible: Obama's deprecated X value is @POTUS (the office),
 * his current one is @BarackObama. Elon Musk's deprecated Instagram is
 * @elonmusk while his live one is also @elonmusk - so this is not academic.
 *
 * A claim marked 'preferred' is the community's pick when several exist, so
 * it goes to the front.
 */
function claimStrings(entity, property) {
  const claims = Array.isArray(entity?.claims?.[property])
    ? entity.claims[property]
    : [];

  const values = [];

  for (const claim of claims) {
    if (claim?.rank === 'deprecated') continue;

    const value = claim?.mainsnak?.datavalue?.value;
    if (typeof value !== 'string') continue;

    const trimmed = value.trim();
    if (!trimmed) continue;

    if (claim.rank === 'preferred') values.unshift(trimmed);
    else values.push(trimmed);
  }

  return [...new Set(values)];
}

/** True when the entity has any non-deprecated value for the property. */
function hasClaim(entity, property) {
  if (!Array.isArray(entity?.claims?.[property])) return false;

  return entity.claims[property].some(
    (claim) =>
      claim?.rank !== 'deprecated' && claim?.mainsnak?.snaktype === 'value'
  );
}

/**
 * Pull the social-account claims out of one entity.
 *
 * @returns {Object} { platform: [{ username, channelId, property }] }
 *   `username` is null for a YouTube channel ID, `channelId` is null
 *   everywhere else - the two are never both set.
 */
function socialHandlesFrom(entity) {
  const handles = {};

  for (const [platform, property] of Object.entries(SOCIAL_PROPERTIES)) {
    const values = claimStrings(entity, property);
    if (values.length === 0) continue;

    handles[platform] = values
      .slice(0, MAX_VALUES_PER_PROPERTY)
      .map((value) => {
        const isChannelId =
          platform === 'youtube' && YOUTUBE_CHANNEL_ID.test(value);

        return {
          username: isChannelId ? null : value,
          channelId: isChannelId ? value : null,
          property
        };
      });
  }

  return handles;
}

/**
 * Social accounts asserted on Wikidata entities.
 *
 * @param {string[]} ids - Q-ids (one, in practice: the resolved identity)
 * @returns {Promise<Map<string, {handles: Object, deceased: boolean}>>}
 *
 * `deceased` is not scored, but it explains a great deal: an account
 * discovered for someone who died in 1955 is a tribute channel, not theirs.
 * It is surfaced in the response diagnostics so an operator can see it.
 */
async function fetchSocialHandles(ids) {
  const out = new Map();
  const unique = [...new Set(ids)].filter(Boolean);

  const missing = unique.filter((id) => {
    const cached = cache.get(`wikidata:social:${id}`);
    if (!cached) return true;
    out.set(id, cached);
    return false;
  });

  for (const batch of chunk(missing, 20)) {
    const result = await getJSON(API, {
      params: {
        action: 'wbgetentities',
        ids: batch.join('|'),
        props: 'claims',
        languages: 'en',
        format: 'json'
      },
      label: `Wikidata social ${batch.length}`
    });

    for (const id of batch) {
      const entity = result.ok ? result.data?.entities?.[id] : null;

      const built = {
        handles: socialHandlesFrom(entity),
        deceased: hasClaim(entity, DATE_OF_DEATH)
      };

      out.set(id, built);

      // Cached even when empty, because empty is the common case and
      // re-asking for every traveler in a batch is pure quota spend. But
      // only on success - a network blip must not be remembered as "this
      // person has no accounts".
      if (result.ok) cache.set(`wikidata:social:${id}`, built);
    }
  }

  return out;
}

/**
 * Search Wikidata for entities matching a name.
 *
 * wbsearchentities matches on label AND aliases, which is exactly what
 * lets "The Rock" find Q488187 (Dwayne Johnson).
 */
async function searchWikidata(name) {
  const key = `wikidata:search:${nameKey(name)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const result = await getJSON(API, {
    params: {
      action: 'wbsearchentities',
      search: name,
      language: 'en',
      uselang: 'en',
      format: 'json',
      type: 'item',
      limit: 10
    },
    label: `Wikidata search "${name}"`
  });

  let output;

  if (!result.ok || !Array.isArray(result.data?.search)) {
    output = {
      available: false,
      results: [],
      error: result.error?.message || 'no results'
    };
  } else {
    output = {
      available: true,
      results: result.data.search.map((item) => ({
        id: item.id,
        label: item.label,
        description: item.description || '',
        aliases: Array.isArray(item.aliases)
          ? item.aliases.map((alias) => alias)
          : []
      })),
      error: null
    };
  }

  if (output.available) cache.set(key, output);

  return output;
}

/**
 * Batch-fetch entity claims so we can tell people from mountains, rivers
 * and companies. Also yields sitelink count (a strong notability signal)
 * and occupation ids.
 */
async function fetchEntities(ids) {
  const details = new Map();
  if (ids.length === 0) return details;

  for (const batch of chunk(ids, 20)) {
    const result = await getJSON(API, {
      params: {
        action: 'wbgetentities',
        ids: batch.join('|'),
        props: 'claims|sitelinks',
        languages: 'en',
        format: 'json'
      },
      label: `Wikidata entities ${batch.length}`
    });

    if (!result.ok) continue;

    for (const [id, entity] of Object.entries(result.data?.entities || {})) {
      details.set(id, {
        isHuman: claimIds(entity, INSTANCE_OF).includes(HUMAN),
        occupationIds: claimIds(entity, OCCUPATION),
        sitelinksCount: Object.keys(entity.sitelinks || {}).length
      });
    }
  }

  return details;
}

/** Resolve Q-ids to English labels (used for occupations). */
async function fetchLabels(ids) {
  const labels = new Map();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return labels;

  for (const batch of chunk(unique, 40)) {
    const result = await getJSON(API, {
      params: {
        action: 'wbgetentities',
        ids: batch.join('|'),
        props: 'labels',
        languages: 'en',
        format: 'json'
      },
      label: `Wikidata labels ${batch.length}`
    });

    if (!result.ok) continue;

    for (const [id, entity] of Object.entries(result.data?.entities || {})) {
      if (entity.labels?.en?.value) {
        labels.set(id, entity.labels.en.value);
      }
    }
  }

  return labels;
}

/**
 * Search + enrich in one step.
 *
 * Returns human candidates first, sorted by sitelink count, each with
 * real occupations instead of the always-empty `profession` field.
 */
async function searchWikidataPeople(name) {
  const search = await searchWikidata(name);

  if (!search.available || search.results.length === 0) {
    return { ...search, people: [] };
  }

  const details = await fetchEntities(search.results.map((r) => r.id));

  const occupationIds = [];
  for (const detail of details.values()) {
    occupationIds.push(...detail.occupationIds);
  }

  const labels = await fetchLabels(occupationIds);

  const people = search.results
    .map((result) => {
      const detail = details.get(result.id) || {
        isHuman: false,
        occupationIds: [],
        sitelinksCount: 0
      };

      return {
        ...result,
        isHuman: detail.isHuman,
        sitelinksCount: detail.sitelinksCount,
        professions: detail.occupationIds
          .map((id) => labels.get(id))
          .filter(Boolean)
      };
    })
    .filter((person) => person.isHuman)
    .sort((a, b) => b.sitelinksCount - a.sitelinksCount);

  log.debug(`Wikidata: ${search.results.length} hits, ${people.length} human`);

  return {
    available: search.available,
    results: search.results,
    people,
    error: search.error
  };
}

module.exports = {
  searchWikidata,
  searchWikidataPeople,
  fetchEntities,
  fetchLabels,
  fetchSocialHandles,
  socialHandlesFrom,
  claimStrings,
  SOCIAL_PROPERTIES
};
