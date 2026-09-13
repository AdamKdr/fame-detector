require('dotenv').config();

const path = require('path');
const express = require('express');
const axios = require('axios');

const config = require('../src/config');
const log = require('../utils/logger');
const { nameKey, splitFullName } = require('../utils/normalize');
const cache = require('../services/cache');

const {
  searchWikipedia,
  getWikipediaPageViews
} = require('../services/wikipedia');
const { searchWikidataPeople } = require('../services/wikidata');
const { searchPerson } = require('../services/search');
const { searchNews } = require('../services/news');
const { resolvePerson } = require('../services/entityResolver');
const { findSocialProfiles } = require('../services/socialAnalyzer');
const {
  getSocialMetrics,
  isSocialCrawlExhausted,
  primeCreditState
} = require('../services/socialMetrics');

const {
  calculateFameScore,
  classifyFame
} = require('../src/scoring/fameScore');
const { calculateSocialScore } = require('../src/scoring/socialScore');
const { makeDecision } = require('../src/scoring/decision');

const app = express();
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

/**
 * Second chance for names the encyclopedic gate rejects.
 *
 * assessPublicPresence() scores only Wikidata humans (+40), a Wikipedia
 * article (+30) and a Knowledge Graph panel (+30), against
 * config.publicPresenceThreshold (30). Someone famous purely on social
 * media - no article, no KG panel, no Wikidata entry - can therefore reach
 * at most 10 (the search-count nudge) and is reported "not found" BEFORE
 * findSocialProfiles() is ever called. A verified account with hundreds of
 * thousands of followers goes completely unexamined.
 *
 * So when the gate is about to reject, spend the social lookups: they are
 * the only instrument left that can still establish a public figure. The
 * cost lands only on people who would otherwise be discarded, so bulk runs
 * do not pay for it on every private individual.
 *
 * @returns {null|{profiles, metrics, identity}|{outOfCredits: boolean}} null
 *   when social cannot vouch for this name, leaving the caller to report
 *   not_found. `{outOfCredits:true}` when the rescue did not run at all
 *   because the SocialCrawl account is already known to be empty.
 */
async function rescueViaSocialMedia(fullName, search) {
  if (!config.social.enabled) return null;

  // Short-circuit: findSocialProfiles() exists here only to feed
  // getSocialMetrics(), which cannot answer anything without credits. Running
  // it anyway costs a ~45 s Social Analyzer sweep on every rejected name and
  // discovers nothing usable. Skip it, and tell the caller why - so this is
  // reported as a billing state instead of a bare "not found".
  if (isSocialCrawlExhausted()) {
    return { outOfCredits: true };
  }

  const profiles = await findSocialProfiles(fullName, search.results || [], {
    wikidataId: null
  });

  if (!profiles || profiles.available !== true) return null;

  const metrics = await getSocialMetrics(profiles);
  if (!metrics || metrics.available !== true) {
    // Returning a bare null here would throw away the one fact that matters:
    // if the account is out of credits, the rescue did not fail on the
    // merits. The caller would report "not found", which reads as a verdict
    // when it is really a billing state - and anyone famous purely on social
    // media (the exact person this rescue exists for) would be reported as
    // nobody at all.
    return { outOfCredits: metrics?.outOfCredits === true };
  }

  const measured = Object.values(metrics.platforms || {}).filter(
    (p) => p && p.available === true
  );

  if (measured.length === 0) return null;

  const topFollowers = Math.max(0, ...measured.map((p) => p.followers || 0));
  const anyVerified = measured.some((p) => p.verified === true);

  // A verified account is strong enough on its own; otherwise require real
  // reach, so a namesake's dormant profile cannot reopen the gate.
  if (!anyVerified && topFollowers < config.social.gateMinFollowers) {
    return null;
  }

  log.info(
    `Social rescue for "${fullName}": ${measured.length} platform(s), ` +
      `top ${topFollowers} followers${anyVerified ? ', verified' : ''}`
  );

  return {
    profiles,
    metrics,
    identity: {
      status: 'identified',
      canonicalName: fullName,
      wikidataId: null,
      aliases: [],
      profession: [],
      description: '',
      confidence: config.social.gateConfidence,
      publicPresenceScore: 0,
      resolution: 'social',
      reason:
        'No encyclopedic record (no Wikidata person, Wikipedia article or ' +
        'Knowledge Graph entry), but a measurable social media presence was ' +
        'found for this name.'
    }
  };
}

/**
 * ---------------------------------------------------------------------
 * Core analysis
 * ---------------------------------------------------------------------
 */
async function analyzePerson(firstName, lastName) {
  const fullName = `${firstName} ${lastName}`.trim();
  const startedAt = Date.now();

  log.info(`Analyzing "${fullName}"`);

  // ------------------------------------------------------------------
  // Round 1 - identity discovery (all three sources in parallel)
  // ------------------------------------------------------------------
  const [wikidata, wikipedia, search] = await Promise.all([
    searchWikidataPeople(fullName),
    searchWikipedia(fullName),
    searchPerson(fullName)
  ]);

  log.debug('Round 1 (identity discovery) complete');

  // ------------------------------------------------------------------
  // Resolve who this is
  // ------------------------------------------------------------------
  let identity = await resolvePerson(fullName, wikidata, wikipedia, search);

  // The gate only consults encyclopedic sources, so it is blind to anyone
  // famous purely on social media. Before accepting its verdict, let social
  // vouch for the name.
  let socialRescue = null;

  if (identity.status === 'not_found') {
    socialRescue = await rescueViaSocialMedia(fullName, search);

    // A failed rescue is now a truthy object (it carries the credit state),
    // so test for the identity, not for the rescue itself.
    if (socialRescue?.identity) {
      identity = socialRescue.identity;
    } else {
      return buildNotfound(firstName, lastName, fullName, identity, startedAt, {
        outOfCredits: socialRescue?.outOfCredits === true
      });
    }
  }

  if (identity.confidence < config.identityConfidenceThreshold) {
    return buildAmbiguous(firstName, lastName, fullName, identity, startedAt);
  }

  // ------------------------------------------------------------------
  // Round 2 - evidence for the resolved canonical name
  //
  // When the canonical name equals the input we already have these
  // results; re-requesting them wasted 2 of SerpAPI's 100 monthly calls.
  //
  // Social discovery runs in parallel using the round-1 search results as
  // handle hints: the organic links often contain the person's real
  // accounts (instagram.com/<handle> ranking for their name), which is
  // both free evidence and the only way to find handles that share
  // nothing with the legal name (Dwayne Johnson -> @therock).
  // ------------------------------------------------------------------
  const canonicalName = identity.canonicalName;
  const sameName = nameKey(canonicalName) === nameKey(fullName);

  // Social discovery needs organic results for the CANONICAL name, because
  // the handles it harvests are later affinity-scored against that name.
  // When the resolver did not rename the person, round-1 results are exactly
  // that - so start the discovery now and let it run in parallel.
  //
  // When it DID rename them ("The Rock" -> "Dwayne Johnson"), the round-1
  // results belong to a different query. canonicalSearch then holds the
  // right ones, and it is already being fetched - so wait for it rather
  // than spending a third SerpAPI call. Costs latency only in the rename
  // case, and costs nothing in quota.
  //
  // The resolved Q-id unlocks Wikidata's social-account claims, which is
  // the only way to reach Instagram, TikTok and LinkedIn at all.
  const socialOptions = { wikidataId: identity.wikidataId || null };

  // A rescued identity already carries measured social results - reuse them
  // rather than spending the SocialCrawl credits a second time.
  const socialPromise =
    socialRescue || !sameName
      ? null
      : findSocialProfiles(canonicalName, search.results || [], socialOptions);

  const [canonicalWikipedia, canonicalSearch, news] = await Promise.all([
    sameName ? wikipedia : searchWikipedia(canonicalName),
    sameName ? search : searchPerson(canonicalName),
    searchNews(canonicalName)
  ]);

  let socialProfiles;

  if (socialRescue) {
    socialProfiles = socialRescue.profiles;
  } else if (sameName) {
    socialProfiles = await socialPromise;
  } else {
    socialProfiles = await findSocialProfiles(
      canonicalName,
      [
        // canonical first: these belong to the name being scored
        ...(canonicalSearch.results || []),
        ...(search.results || [])
      ],
      socialOptions
    );
  }

  // ------------------------------------------------------------------
  // Social metrics for the discovered profiles (SocialCrawl, cached 24h)
  // ------------------------------------------------------------------
  const socialMetrics = socialRescue
    ? socialRescue.metrics
    : await getSocialMetrics(socialProfiles);
  const socialScore = calculateSocialScore(socialMetrics);

  // ------------------------------------------------------------------
  // Wikipedia traffic for the resolved article
  // ------------------------------------------------------------------
  // Attribute an article - and its traffic - to the person only when the
  // article title actually matches their name. Falling back to results[0]
  // scored "2022 FIFA World Cup knockout stage"'s pageviews (13/17) against
  // Achraf Sabiri, who has no article of his own.
  const articleTitle =
    (identity.wikidataId
      ? canonicalWikipedia.results?.find((r) => r.title === canonicalName)
          ?.title
      : null) || canonicalWikipedia.matchedTitle;

  const pageviews = articleTitle
    ? await getWikipediaPageViews(articleTitle)
    : { available: false, totalViews: 0, monthlyData: [], error: 'no article' };

  // ------------------------------------------------------------------
  // Score
  // ------------------------------------------------------------------
  const evidence = {
    wikipedia: canonicalWikipedia,
    pageviews,
    wikidata,
    search: canonicalSearch,
    news,
    social: {
      profiles: socialProfiles,
      metrics: socialMetrics,
      score: socialScore
    }
  };

  const scoreResult = calculateFameScore(evidence, identity.confidence);
  const decision = makeDecision(scoreResult.score, {
    reliable: scoreResult.reliable
  });

  log.info(
    `${fullName} -> ${canonicalName}: ${scoreResult.score}/100 ` +
      `(${classifyFame(scoreResult.score)}, ${decision.action}` +
      `${socialScore.available ? `, social ${socialScore.points}/${socialScore.max}` : ''})`
  );

  return {
    status: decision.isFamous ? 'famous' : 'not_famous',

    input: { firstName, lastName, fullName },

    person: {
      name: canonicalName,
      canonicalName,
      wikidataId: identity.wikidataId,
      aliases: identity.aliases,
      profession: identity.profession,
      description: identity.description,
      confidence: identity.confidence
    },

    social: buildSocialSummary(socialProfiles, socialMetrics),
    socialScore: socialScore.available ? socialScore.points : null,
    // Why discovery found what it found. Without this, a platform that
    // blocked us and a person with no accounts look identical, and the
    // score silently treats "could not check" as "zero followers".
    socialDiagnostics: socialProfiles?.diagnostics || null,

    fame: {
      score: scoreResult.score,
      classification: classifyFame(scoreResult.score),
      coverage: scoreResult.coverage,
      reliable: scoreResult.reliable,
      breakdown: scoreResult.breakdown,
      degradedSources: scoreResult.degradedSources,
      // Which evidence lane carried the verdict: the first thing to look at
      // when a score looks wrong.
      lanes: scoreResult.lanes
    },

    decision,

    evidence: summarizeEvidence(evidence),

    meta: {
      resolution: identity.resolution,
      publicPresenceScore: identity.publicPresenceScore,
      durationMs: Date.now() - startedAt
    },

    reason: identity.reason,

    warnings: buildWarnings({ outOfCredits: socialScore.outOfCredits === true })
  };
}

/**
 * Non-fatal problems worth telling the operator about.
 *
 * Nothing here stops an analysis. A run against an exhausted SocialCrawl
 * account still produces a valid score, just without the social lane -
 * combineLanes() drops it rather than scoring a zero. The reason to surface
 * it is that the output otherwise looks exactly like a normal run in which
 * nobody happens to have a social presence, and a whole spreadsheet can be
 * read as a set of verdicts when 35 of its 100 points were never measured.
 *
 * Each entry is a {code, message} pair. The code is stable so a batch
 * front-end can collapse the same warning across hundreds of rows into one
 * alert; the message is what a person reads.
 */
function buildWarnings({ outOfCredits = false } = {}) {
  if (!outOfCredits) return [];

  return [
    {
      code: 'socialcrawl_out_of_credits',
      message:
        'SocialCrawl has 0 credits remaining. Social media was excluded ' +
        'from scoring; the score is based on other evidence only.'
    }
  ];
}

function buildNotfound(
  firstName,
  lastName,
  fullName,
  identity,
  startedAt,
  { outOfCredits = false } = {}
) {
  const decision = makeDecision(0);

  return {
    status: 'not_found',
    input: { firstName, lastName, fullName },
    person: null,
    social: null,
    socialScore: null,
    socialDiagnostics: null,
    fame: {
      score: 0,
      classification: 'unknown',
      coverage: 0,
      reliable: false,
      breakdown: {},
      degradedSources: [],
      lanes: { media: 0, social: null }
    },
    decision,
    evidence: null,
    meta: {
      resolution: identity.resolution,
      publicPresenceScore: identity.publicPresenceScore,
      durationMs: Date.now() - startedAt
    },
    reason: identity.reason,
    warnings: buildWarnings({ outOfCredits })
  };
}

function buildAmbiguous(firstName, lastName, fullName, identity, startedAt) {
  // Deliberately no fame score: we are not sure whose fame we would be
  // measuring, and a number here would imply more certainty than we have.
  return {
    status: 'ambiguous',
    input: { firstName, lastName, fullName },
    person: {
      name: identity.canonicalName,
      canonicalName: identity.canonicalName,
      wikidataId: identity.wikidataId,
      aliases: identity.aliases,
      profession: identity.profession,
      description: identity.description,
      confidence: identity.confidence
    },
    social: null,
    socialScore: null,
    socialDiagnostics: null,
    fame: null,
    decision: {
      isFamous: false,
      threshold: config.fameThreshold,
      action: 'REVIEW',
      needsReview: true
    },
    evidence: null,
    meta: {
      resolution: identity.resolution,
      publicPresenceScore: identity.publicPresenceScore,
      requiredConfidence: config.identityConfidenceThreshold,
      durationMs: Date.now() - startedAt
    },
    reason: identity.reason,
    // The gate bailed before social was ever measured, so there is no credit
    // state to report here either way.
    warnings: []
  };
}

/**
 * Merge discovery + metrics into the caller-facing `social` object:
 * one entry per platform, the handle and whatever was measured for it.
 * YouTube reports `subscribers` (its native term) rather than followers.
 *
 * `channelId` only ever appears for a Wikidata YouTube claim: P2397 stores
 * a channel ID instead of a handle, so it is the sole identifier until
 * SocialCrawl resolves the channel and hands back its @handle.
 */
function buildSocialSummary(profilesResult, metricsResult) {
  const profiles = profilesResult?.profiles || {};
  const platforms = metricsResult?.platforms || {};
  const summary = {};

  for (const [platform, profile] of Object.entries(profiles)) {
    const metrics = platforms[platform] || {};
    const entry = {
      // A channel ID has no handle of its own; whatever the measurement
      // resolved is the most useful thing to show.
      username: profile.username || metrics.username || null,
      confidence: profile.confidence,
      source: profile.source,
      sources: profile.sources || [profile.source]
    };

    if (profile.channelId) entry.channelId = profile.channelId;

    if (metrics.available) {
      if (platform === 'youtube') {
        entry.subscribers = metrics.followers;
      } else if (metrics.followers !== null) {
        entry.followers = metrics.followers;
      }

      if (metrics.verified) entry.verified = true;
      if (metrics.likes !== null && metrics.likes !== undefined) {
        entry.likes = metrics.likes;
      }
    }

    summary[platform] = entry;
  }

  return Object.keys(summary).length > 0 ? summary : null;
}

/** Trim the raw API payloads down to what a caller actually needs. */
function summarizeEvidence(evidence) {
  return {
    wikipedia: {
      available: evidence.wikipedia.available,
      exists: evidence.wikipedia.exists,
      topResults: (evidence.wikipedia.results || []).slice(0, 5)
    },
    pageviews: {
      available: evidence.pageviews.available,
      totalViews: evidence.pageviews.totalViews,
      months: evidence.pageviews.window?.months ?? null
    },
    wikidata: {
      available: evidence.wikidata.available,
      humanCandidates: (evidence.wikidata.people || []).length,
      top: (evidence.wikidata.people || []).slice(0, 3).map((p) => ({
        id: p.id,
        label: p.label,
        description: p.description,
        languageEditions: p.sitelinksCount
      }))
    },
    search: {
      available: evidence.search.available,
      hasKnowledgeGraph: evidence.search.hasKnowledgeGraph,
      totalResults: evidence.search.totalResults
    },
    news: {
      available: evidence.news.available,
      totalArticles: evidence.news.totalArticles,
      windowDays: evidence.news.windowDays,
      capped: evidence.news.capped,
      topHeadlines: (evidence.news.articles || [])
        .slice(0, 5)
        .map((a) => ({ title: a.title, source: a.source }))
    },
    social: evidence.social
      ? {
          profiles: {
            available: evidence.social.profiles.available,
            analyzerUsed: evidence.social.profiles.analyzerUsed === true,
            platforms: Object.fromEntries(
              Object.entries(evidence.social.profiles.profiles || {}).map(
                ([platform, p]) => [platform, p.username]
              )
            )
          },
          metrics: {
            available: evidence.social.metrics.available,
            measured: evidence.social.score.measured || []
          },
          score: {
            available: evidence.social.score.available,
            points: evidence.social.score.points,
            max: evidence.social.score.max
          }
        }
      : null,
    degradedSources: [
      !evidence.wikipedia.available && 'wikipedia',
      !evidence.pageviews.available && 'pageviews',
      !evidence.wikidata.available && 'wikidata',
      !evidence.search.available && 'search',
      !evidence.news.available && 'news',
      evidence.social &&
        evidence.social.profiles.available &&
        !evidence.social.score.available &&
        'social'
    ].filter(Boolean)
  };
}

/**
 * ---------------------------------------------------------------------
 * HTTP layer
 * ---------------------------------------------------------------------
 */
function parseInput(body) {
  const { firstName, lastName, name, fullName } = body || {};

  const explicitFirst = typeof firstName === 'string' ? firstName.trim() : '';
  const explicitLast = typeof lastName === 'string' ? lastName.trim() : '';

  if (explicitFirst && explicitLast) {
    return { firstName: explicitFirst, lastName: explicitLast };
  }

  const combined = name || fullName;
  if (typeof combined === 'string' && combined.trim().includes(' ')) {
    const parts = splitFullName(combined);
    if (parts.firstName && parts.lastName) return parts;
  }

  return null;
}

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    cache: cache.stats(),
    config: {
      fameThreshold: config.fameThreshold,
      identityConfidenceThreshold: config.identityConfidenceThreshold,
      ollamaEnabled: config.ollama.enabled
    }
  });
});

app.post('/analyze', async (req, res) => {
  const parsed = parseInput(req.body);

  if (!parsed) {
    return res.status(400).json({
      error:
        "Provide firstName + lastName, or a single name containing both (e.g. 'Ada Lovelace')."
    });
  }

  try {
    const result = await analyzePerson(parsed.firstName, parsed.lastName);

    res.json(result);
  } catch (error) {
    log.error(
      `Analysis failed for "${parsed.firstName} ${parsed.lastName}"`,
      error
    );

    res.status(500).json({
      error: 'Failed to analyze this person.',
      details: error.message
    });
  }
});

/**
 * Bulk processing for n8n (one call, many travelers).
 *
 * Accepts any of:
 *   { "travelers": [{ "firstName": "A", "lastName": "B" }, "C D"] }
 *   { "names": ["A B", "C D"] }
 *   ["A B", { "firstName": "C", "lastName": "D" }]
 *
 * Runs with bounded concurrency so one large batch cannot pin the process
 * or burn through every API quota at once. Results keep the input order;
 * a traveler that fails analysis appears in `errors` and does not abort
 * the rest of the batch.
 */
function parseTraveler(entry) {
  if (typeof entry === 'string') return parseInput({ name: entry });
  if (entry && typeof entry === 'object') return parseInput(entry);
  return null;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;

  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index], index);
      }
    }
  );

  await Promise.all(runners);
  return results;
}

app.post('/analyze/batch', async (req, res) => {
  const body = req.body || {};
  const rawList = Array.isArray(body)
    ? body
    : body.travelers || body.names || body.people;

  if (!Array.isArray(rawList) || rawList.length === 0) {
    return res.status(400).json({
      error:
        'Provide a batch: { "travelers": ["Full Name", { "firstName": "A", "lastName": "B" }] }'
    });
  }

  if (rawList.length > config.batchMaxItems) {
    return res.status(400).json({
      error: `Batch too large: ${rawList.length} items, maximum is ${config.batchMaxItems}.`
    });
  }

  const travelers = rawList.map((entry, index) => ({
    index,
    parsed: parseTraveler(entry),
    raw: entry
  }));

  const invalid = travelers.filter((t) => !t.parsed);

  if (invalid.length === travelers.length) {
    return res.status(400).json({
      error:
        'No valid traveler in the batch. Each entry needs firstName + lastName or a full name with a space.'
    });
  }

  const valid = travelers.filter((t) => t.parsed);

  const results = await mapLimit(valid, config.batchConcurrency, async (t) => {
    try {
      return {
        input: {
          ...t.parsed,
          fullName: `${t.parsed.firstName} ${t.parsed.lastName}`
        },
        result: await analyzePerson(t.parsed.firstName, t.parsed.lastName)
      };
    } catch (error) {
      log.error(`Batch analysis failed for traveler #${t.index}`, error);
      return {
        input: t.raw,
        error: error.message
      };
    }
  });

  const errors = [
    ...invalid.map((t) => ({
      input: t.raw,
      error:
        'Could not parse this traveler - need firstName + lastName or a full name.'
    })),
    ...results.filter((r) => r.error)
  ];

  const okResults = results.filter((r) => r.result);
  const summary = {
    total: travelers.length,
    analyzed: okResults.length,
    famous: okResults.filter((r) => r.result.decision?.isFamous).length,
    notFamous: okResults.filter((r) => r.result.status === 'not_famous').length,
    ambiguous: okResults.filter((r) => r.result.status === 'ambiguous').length,
    notFound: okResults.filter((r) => r.result.status === 'not_found').length,
    errors: errors.length
  };

  res.json({
    summary,
    results: okResults.map((r) => r.result),
    errors
  });
});

/**
 * The n8n workflow adds a flat `verdict` field on top of the same payload.
 * Copy that behaviour so the UI can render both routes identically.
 */
function verdictFor(result) {
  if (result.decision?.isFamous) return 'FAMOUS';
  if (result.status === 'ambiguous') return 'AMBIGUOUS';
  if (result.status === 'not_found') return 'NOT_FOUND';
  if (result.status === 'not_famous') return 'NOT_FAMOUS';
  return 'UNKNOWN';
}

// n8n runs on localhost. An inherited HTTP_PROXY would send this hop out
// through the proxy, so the client opts out explicitly.
const n8nClient = axios.create({ proxy: false });

/**
 * Browser-facing endpoint.
 *
 * Default (`via=n8n`) forwards to the running n8n workflow, so the request
 * really goes through the orchestration layer. `via=api` skips n8n and calls
 * the analyzer directly - useful when n8n is down, and handy for telling
 * "the workflow is broken" apart from "the analyzer is broken".
 */
app.post('/api/check', async (req, res) => {
  const parsed = parseInput(req.body);

  if (!parsed) {
    return res.status(400).json({
      error: 'Enter a first and last name.',
      route: 'none'
    });
  }

  if (req.query.via === 'api') {
    try {
      const result = await analyzePerson(parsed.firstName, parsed.lastName);
      return res.json({ ...result, verdict: verdictFor(result), route: 'api' });
    } catch (error) {
      log.error(
        `Direct analysis failed for "${parsed.firstName} ${parsed.lastName}"`,
        error
      );
      return res.status(500).json({
        error: 'Analysis failed.',
        details: error.message,
        route: 'api'
      });
    }
  }

  try {
    const response = await n8nClient.post(
      config.n8nWebhookUrl,
      { firstName: parsed.firstName, lastName: parsed.lastName },
      {
        timeout: config.n8nTimeoutMs,
        // A 4xx/5xx from n8n still carries a body worth showing.
        validateStatus: () => true
      }
    );

    return res.status(response.status).json({
      ...response.data,
      route: 'n8n'
    });
  } catch (error) {
    log.error(`n8n unreachable at ${config.n8nWebhookUrl}`, error);

    return res.status(502).json({
      error: 'Could not reach the n8n workflow.',
      details: `Is n8n running on ${config.n8nWebhookUrl}?`,
      route: 'n8n'
    });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: `Unknown route: ${req.method} ${req.path}` });
});

if (require.main === module) {
  app.listen(config.port, () => {
    log.info(`Fame Detector API listening on http://localhost:${config.port}`);
    log.info(`Fame threshold: ${config.fameThreshold}`);
  });
}

// rescueViaSocialMedia is exported for testing only. It is internal to
// analyzePerson; nothing outside the test suite should call it. It is the one
// path with no other entry point - it only runs on names the encyclopedic gate
// has already rejected, so reaching it through analyzePerson means mocking
// every upstream service at once.
//
// primeCreditState is exported for batch callers. It reads the SocialCrawl
// balance once before a run, which turns the out-of-credits alert from a
// per-name inference into an account-level fact. Per-name callers do not need
// it: the first 402 still sets the same state, one name later.
module.exports = {
  app,
  analyzePerson,
  rescueViaSocialMedia,
  primeCreditState
};
