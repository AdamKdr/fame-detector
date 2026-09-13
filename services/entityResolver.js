const { nameKey, namesMatch, matchesAny } = require('../utils/normalize');
const { safeAskOllama } = require('./ollama');
const log = require('../utils/logger');
const config = require('../src/config');

/**
 * Identity resolution.
 *
 * Goal: decide whether the input string names ONE real, publicly documented
 * person, and if so which one — before any fame score is computed.
 *
 * Design notes vs. the original implementation:
 *  - name matching now covers Wikidata ALIASES, so "The Rock" resolves to
 *    Dwayne Johnson instead of scoring 0;
 *  - candidates are filtered to humans (P31 = Q5), so "Amazon" no longer
 *    resolves to the river or the company;
 *  - professions come from P106 labels instead of a field the API never
 *    returned (the old `person.profession` was always []).
 */

/**
 * Compare the input name against a candidate's label + aliases.
 */
function candidateMatches(inputName, candidate) {
  return matchesAny(inputName, [candidate.label, ...(candidate.aliases || [])]);
}

function matchedPeople(inputName, people) {
  return people.filter((person) => candidateMatches(inputName, person));
}

function exactWikipediaMatch(inputName, wikipediaResult) {
  const results = wikipediaResult?.results || [];

  return results.filter(
    (result) => result.title && namesMatch(result.title, inputName)
  );
}

/**
 * How much evidence is there that this name denotes a public person at all?
 * Runs BEFORE any LLM call.
 */
function assessPublicPresence(
  inputName,
  wikidataResult,
  wikipediaResult,
  searchResult
) {
  const people = wikidataResult?.people || [];
  const humanMatches = matchedPeople(inputName, people);

  const wikipediaMatches = exactWikipediaMatch(inputName, wikipediaResult);

  const hasKnowledgeGraph = Boolean(searchResult?.hasKnowledgeGraph);
  const searchCount = searchResult?.totalResults || 0;

  let score = 0;

  if (humanMatches.length > 0) score += 40;
  if (wikipediaMatches.length > 0) score += 30;
  if (hasKnowledgeGraph) score += 30;

  // Google's total_results is heavily inflated, so this is a nudge, not a
  // deciding vote. It can never reach the threshold on its own.
  if (searchCount >= 100000) score += 10;
  else if (searchCount >= 10000) score += 5;

  return {
    score,
    humanMatches,
    wikipediaMatches,
    hasKnowledgeGraph,
    searchCount
  };
}

/**
 * Resolve without the LLM when the evidence is unambiguous.
 */
function deterministicResolution(inputName, presence) {
  const people = presence.humanMatches;

  if (people.length === 1) {
    const person = people[0];
    const supportedByWikipedia = presence.wikipediaMatches.length > 0;

    return {
      canonicalName: person.label,
      wikidataId: person.id,
      aliases: person.aliases || [],
      profession: person.professions || [],
      description: person.description || '',
      confidence: supportedByWikipedia ? 0.95 : 0.9,
      reason: supportedByWikipedia
        ? 'Exact Wikidata match (label or alias) corroborated by Wikipedia.'
        : 'Exact Wikidata match on label or alias.'
    };
  }

  if (people.length > 1) {
    const sorted = [...people].sort(
      (a, b) => b.sitelinksCount - a.sitelinksCount
    );

    const top = sorted[0];
    const runnerUp = sorted[1];

    // One clearly dominant edition count -> safe to pick it.
    if (top.sitelinksCount >= runnerUp.sitelinksCount * 5) {
      return {
        canonicalName: top.label,
        wikidataId: top.id,
        aliases: top.aliases || [],
        profession: top.professions || [],
        description: top.description || '',
        confidence: 0.85,
        reason: `Several Wikidata people share this name; picked the dominant one (${top.sitelinksCount} language editions vs ${runnerUp.sitelinksCount}).`
      };
    }

    return null; // genuinely ambiguous -> let the model decide
  }

  // No Wikidata human match, but Wikipedia/Knowledge Graph say a person exists.
  const wikipediaTitle = presence.wikipediaMatches[0]?.title;

  if (wikipediaTitle && presence.hasKnowledgeGraph) {
    return {
      canonicalName: wikipediaTitle,
      wikidataId: null,
      aliases: [],
      profession: [],
      description: '',
      confidence: 0.8,
      reason:
        'No Wikidata person match, but Wikipedia article title and Google Knowledge Graph agree.'
    };
  }

  if (wikipediaTitle) {
    return {
      canonicalName: wikipediaTitle,
      wikidataId: null,
      aliases: [],
      profession: [],
      description: '',
      confidence: 0.75,
      reason:
        'Resolved from an exact Wikipedia article title (no Wikidata person match).'
    };
  }

  return null;
}

function buildCandidates(wikidataResult, wikipediaResult, searchResult) {
  return {
    wikidataPeople: (wikidataResult?.people || [])
      .slice(0, 5)
      .map((person) => ({
        id: person.id,
        label: person.label,
        description: person.description,
        aliases: (person.aliases || []).slice(0, 10),
        languageEditions: person.sitelinksCount
      })),

    otherWikidata: (wikidataResult?.results || [])
      .filter(
        (item) => !(wikidataResult?.people || []).some((p) => p.id === item.id)
      )
      .slice(0, 3)
      .map((item) => ({
        id: item.id,
        label: item.label,
        description: item.description
      })),

    wikipedia: (wikipediaResult?.results || []).slice(0, 5).map((result) => ({
      title: result.title,
      snippet: (result.snippet || '').replace(/<[^>]+>/g, '')
    })),

    google: (searchResult?.results || []).slice(0, 5).map((result) => ({
      title: result.title,
      snippet: result.snippet
    }))
  };
}

function buildPrompt(inputName, candidates) {
  return `You are an identity resolution system.

Input name:
${inputName}

Candidate evidence:
${JSON.stringify(candidates, null, 2)}

Decide whether the evidence identifies exactly one real human being.

Rules:
- Use only the evidence provided. Do not invent facts.
- Do not merge two different people without evidence.
- Prefer candidates supported by several independent sources.
- "languageEditions" counts Wikipedia language versions; higher means more notable.
- If the evidence is weak or contradictory, return a low confidence.
- Return ONLY a JSON object.

Return exactly:
{
  "canonicalName": "string",
  "wikidataId": "string or null",
  "aliases": [],
  "profession": [],
  "confidence": 0,
  "reason": "string"
}`;
}

/** Coerce whatever the model produced into a usable shape. */
function sanitizeModelResult(result, inputName) {
  const confidence = Number(result?.confidence);

  return {
    canonicalName:
      typeof result?.canonicalName === 'string' &&
      result.canonicalName.trim() !== ''
        ? result.canonicalName.trim()
        : inputName,

    wikidataId:
      typeof result?.wikidataId === 'string' ? result.wikidataId : null,

    aliases: Array.isArray(result?.aliases)
      ? result.aliases.filter((a) => typeof a === 'string').slice(0, 20)
      : [],

    profession: Array.isArray(result?.profession)
      ? result.profession.filter((p) => typeof p === 'string').slice(0, 10)
      : [],

    description: '',

    confidence: Number.isFinite(confidence)
      ? Math.max(0, Math.min(1, confidence))
      : 0.3,

    reason:
      typeof result?.reason === 'string'
        ? result.reason
        : 'Model returned no explanation.'
  };
}

/**
 * Resolve a person's identity from the collected evidence.
 */
async function resolvePerson(
  inputName,
  wikidataResult,
  wikipediaResult,
  searchResult
) {
  // ------------------------------------------------------------------
  // 1. Public-person gate
  // ------------------------------------------------------------------
  const presence = assessPublicPresence(
    inputName,
    wikidataResult,
    wikipediaResult,
    searchResult
  );

  log.info(
    `Public presence: ${presence.score}/${config.publicPresenceThreshold} ` +
      `(wikidata humans: ${presence.humanMatches.length}, ` +
      `wikipedia: ${presence.wikipediaMatches.length}, ` +
      `kg: ${presence.hasKnowledgeGraph})`
  );

  if (presence.score < config.publicPresenceThreshold) {
    return {
      status: 'not_found',
      canonicalName: inputName,
      wikidataId: null,
      aliases: [],
      profession: [],
      description: '',
      confidence: 0,
      publicPresenceScore: presence.score,
      resolution: 'gate',
      reason:
        'No strong evidence that this name belongs to a publicly documented person.'
    };
  }

  // ------------------------------------------------------------------
  // 2. Deterministic resolution
  // ------------------------------------------------------------------
  const deterministic = deterministicResolution(inputName, presence);

  if (deterministic) {
    log.info(
      `Identity resolved deterministically: ${deterministic.canonicalName}`
    );

    return {
      ...deterministic,
      status: 'identified',
      publicPresenceScore: presence.score,
      resolution: 'deterministic'
    };
  }

  // ------------------------------------------------------------------
  // 3. Ambiguous -> ask the model
  // ------------------------------------------------------------------
  const candidates = buildCandidates(
    wikidataResult,
    wikipediaResult,
    searchResult
  );

  const model = await safeAskOllama(buildPrompt(inputName, candidates));

  if (model.ok) {
    const resolved = sanitizeModelResult(model.data, inputName);

    return {
      ...resolved,
      status: 'identified',
      publicPresenceScore: presence.score,
      resolution: 'model'
    };
  }

  // ------------------------------------------------------------------
  // 4. Model unavailable -> best deterministic guess, clearly labelled
  // ------------------------------------------------------------------
  const fallback = presence.humanMatches[0];

  if (fallback) {
    return {
      canonicalName: fallback.label,
      wikidataId: fallback.id,
      aliases: fallback.aliases || [],
      profession: fallback.professions || [],
      description: fallback.description || '',
      confidence: 0.6,
      status: 'ambiguous',
      publicPresenceScore: presence.score,
      resolution: 'fallback',
      reason: `Model unavailable (${model.error}). Ambiguous name; picked the most notable Wikidata candidate.`
    };
  }

  return {
    status: 'ambiguous',
    canonicalName: inputName,
    wikidataId: null,
    aliases: [],
    profession: [],
    description: '',
    confidence: 0.5,
    publicPresenceScore: presence.score,
    resolution: 'fallback',
    reason: `Model unavailable (${model.error}) and no unique candidate.`
  };
}

module.exports = { resolvePerson, assessPublicPresence };

// `nameKey` is re-exported for tests that build fixtures.
module.exports.nameKey = nameKey;
