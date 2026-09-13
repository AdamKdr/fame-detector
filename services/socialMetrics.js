const { getJSON } = require('../utils/http');
const config = require('../src/config');
const log = require('../utils/logger');
const cache = require('./cache');
const { nameKey } = require('../utils/normalize');

/**
 * Social metrics via SocialCrawl (https://socialcrawl.dev).
 *
 * One unified response envelope for every platform:
 *   { success, platform, endpoint, data: { author: { username, followers, ... },
 *     engagement: { likes, ... }, ... }, credits_used, credits_remaining }
 *
 * Every profile costs ~1 credit, and follower counts barely move day to
 * day, so each platform result is cached for SOCIAL_METRICS_TTL_MS (24h
 * by default). A batch of 25 travelers where 10 are repeats costs 15/25
 * of the credits it otherwise would.
 */

// Verified against the live OpenAPI spec (GET /v1/openapi.json, 2026-09).
//
// Read the spec's path keys with care: they OMIT the /v1 prefix. The key
// "/youtube/channel" is really /v1/youtube/channel. The `endpoint` example
// inside each schema gives the true path - /v1/credits/balance is declared
// under the key "/credits/balance" - so trust the example, not the key.
// Calling the unprefixed form does not fail usefully: it answers with a 404
// HTML page, not JSON.
//
// Two of these were wrong before and both failed silently:
//   youtube  - /v1/youtube/profile does not exist. It answered 404
//              "Unknown endpoint", so every discovered YouTube channel was
//              unmeasurable and scored 0 while looking "not found".
//              The channel endpoint takes a handle OR a channelId, which is
//              exactly what Wikidata's P2397 gives us.
//   linkedin - takes `url` (a full profile URL), not `handle`. Sending
//              handle= returned 400 "Unknown query parameter".
const ENDPOINTS = {
  instagram: { path: '/v1/instagram/profile', param: 'handle' },
  tiktok: { path: '/v1/tiktok/profile', param: 'handle' },
  youtube: { path: '/v1/youtube/channel', param: 'handle' },
  twitter: { path: '/v1/twitter/profile', param: 'handle' },
  linkedin: { path: '/v1/linkedin/profile', param: 'url' }
};

const LINKEDIN_URL = 'https://www.linkedin.com/in/';
const ABSOLUTE_URL = /^https?:\/\//i;

/**
 * Account balance, so the credit state can be read directly instead of being
 * inferred from the first 402.
 *
 * Verified live on 2026-09-05. Three things worth recording:
 *
 *  - The path is /v1/credits/balance. The OpenAPI spec lists it as
 *    "/credits/balance" - the spec's path keys omit the /v1 prefix - but its
 *    own schema example names the real path (endpoint: "/v1/credits/balance"),
 *    and calling the unprefixed form returns a 404 HTML page, not JSON. This
 *    is the same trap that silently broke youtube and linkedin above: the
 *    spec's path keys are not the request path.
 *  - The balance is data.balance, an integer (4999 in the spec's example).
 *  - The check is free: the envelope reports credits_used: 0, and two calls
 *    back to back deducted nothing.
 *
 * Response: { success, platform, endpoint, data: { balance, recent_deductions },
 *             credits_used, credits_remaining, request_id, cached }
 */
const CREDIT_BALANCE_PATH = '/v1/credits/balance';

/**
 * Build the query for one platform, plus the string the cache key and the
 * log line are derived from.
 *
 * Returns null when there is nothing to ask for, which happens for a
 * Wikidata YouTube claim that carries only a channel ID.
 */
function requestFor(platform, profile) {
  const spec = ENDPOINTS[platform];
  const username = String(profile?.username || '').replace(/^@/, '');

  // LinkedIn is queried by URL. Wikidata's P6634 stores the profile slug
  // ("barackobama"), so build the canonical URL from it.
  if (platform === 'linkedin') {
    if (!username) return null;
    const url = ABSOLUTE_URL.test(username)
      ? username
      : `${LINKEDIN_URL}${username}`;
    return { params: { [spec.param]: url }, label: url };
  }

  // A channel ID is exact and costs no handle-resolution step; prefer it
  // whenever Wikidata supplied one.
  const channelId = profile?.channelId;
  if (platform === 'youtube' && channelId) {
    return { params: { channelId }, label: channelId };
  }

  if (!username) return null;

  return { params: { [spec.param]: username }, label: username };
}

/** Normalize the envelope into the fields the scorer understands. */
function extractMetrics(envelope) {
  const author = envelope?.data?.author || {};
  const engagement = envelope?.data?.engagement || {};

  const metrics = {
    available: true,
    // YouTube hands back "@mrbeast" while every other platform returns a
    // bare username; normalise so the downstream shape is uniform.
    username: String(author.username || '').replace(/^@/, '') || null,
    followers: toCount(author.followers),
    verified:
      author.verified === true ||
      author.is_verified === true ||
      author.verified === 'true',
    // Verified against the live API (2026-08): lifetime likes are on
    // data.author.likes_count; the documented envelope mentions
    // data.engagement.likes, so read both.
    likes: toCount(author.likes_count ?? engagement.likes),
    error: null
  };

  return metrics;
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function notMeasured(message) {
  return {
    available: false,
    followers: null,
    verified: false,
    likes: null,
    error: message
  };
}

/**
 * Does this failure mean the SocialCrawl account is out of credits?
 *
 * Verified against the live API on 2026-09-05: an exhausted account answers
 *   402 "Your account has 0 credits remaining. This endpoint requires 1 credits."
 *
 * Worth separating from every other failure. A 500 or a timeout is transient
 * and a retry may fix it; zero credits is a billing state that will not
 * resolve itself, and it silently removes 35 of the 100 points from every row
 * in a run. The score is not wrong - combineLanes() already drops the social
 * lane when it is unavailable rather than averaging in a zero - but a whole
 * spreadsheet then comes back looking as though nobody has a social presence,
 * and nothing in the output says why.
 *
 * 402 is the primary signal. The message check is a fallback for a provider
 * that reports exhaustion under a different status with the same wording.
 */
function isOutOfCredits(result) {
  if (result?.error?.status === 402) return true;

  const message = String(result?.error?.message || result?.data?.error || '');

  return /credits?\s+(remaining|left)|out of credits|insufficient (credits|balance)/i.test(
    message
  );
}

/**
 * Account-level credit state, remembered for the life of the process.
 *
 * Exhaustion is a property of the account, not of a name: once one request
 * has been refused for lack of credits, every later request in this run will
 * be refused too. Remembering that lets callers skip work that is provably
 * pointless - which is not a micro-optimisation. Measured on 2026-09-05: for
 * a name the encyclopedic gate rejects, social discovery ran Social Analyzer
 * for 45 s, found nothing, and so never even reached SocialCrawl. At
 * concurrency 3 a 200-row sheet spends ~50 minutes on that, and the social
 * rescue it feeds cannot succeed without credits anyway.
 *
 * It expires, so topping the account up heals itself without a restart. A
 * permanent flag would keep a paid-up account dark until the process died,
 * which would read as a bug in the scorer rather than as a billing state.
 */
const CREDIT_RECHECK_MS = 15 * 60 * 1000;

let creditsExhaustedAt = 0;
let creditRecheckMs = CREDIT_RECHECK_MS;

/**
 * @returns {boolean} true when a recent 402 says further requests will fail.
 */
function isSocialCrawlExhausted() {
  if (!creditsExhaustedAt) return false;

  // Stale: the account may have been topped up. Worth one more attempt.
  if (Date.now() - creditsExhaustedAt > creditRecheckMs) {
    creditsExhaustedAt = 0;
    return false;
  }

  return true;
}

function markCreditsExhausted() {
  creditsExhaustedAt = Date.now();
}

// Test-only: the cache is process-wide and must not leak between cases.
// Restores the recheck window too, so a test that shrinks it cannot leave
// later tests retrying forever. The one-shot balance lookup is cleared as
// well, or a test that primed once could never prime again.
function resetCreditState() {
  creditsExhaustedAt = 0;
  creditRecheckMs = CREDIT_RECHECK_MS;
  balanceProbe = null;
}

/** Test-only: drives the expiry without waiting a quarter of an hour. */
function setCreditRecheckMs(ms) {
  creditRecheckMs = ms;
}

// One balance lookup per process, shared by every concurrent caller. A batch
// fans out across names, and without this each of the first few names in
// flight would issue its own balance request.
let balanceProbe = null;

/**
 * Read the account balance once.
 *
 * @returns {Promise<number|null>} the balance, or null when it could not be
 *   determined. null deliberately does not mean "empty" - it means "unknown",
 *   and must leave the credit state exactly as it was.
 */
async function checkCreditBalance() {
  if (balanceProbe) return balanceProbe;

  balanceProbe = (async () => {
    if (!config.social.enabled || !config.social.socialcrawlApiKey) return null;

    try {
      const result = await getJSON(
        `${config.social.socialcrawlBaseUrl}${CREDIT_BALANCE_PATH}`,
        {
          headers: { 'x-api-key': config.social.socialcrawlApiKey },
          timeout: config.httpTimeoutMs,
          label: 'SocialCrawl credit balance'
        }
      );

      if (!result.ok) return null;

      const balance = Number(result.data?.data?.balance);
      return Number.isFinite(balance) ? balance : null;
    } catch (error) {
      // getJSON does not throw, but this runs before a whole batch and a
      // throw here would take the run down. Being unable to read the balance
      // costs nothing: the 402 inference still catches the state one name
      // later.
      log.warn(
        `Could not read the SocialCrawl credit balance: ${error.message}`
      );
      return null;
    }
  })();

  return balanceProbe;
}

/**
 * Establish the account's credit state before a run starts.
 *
 * This is what makes the out-of-credits alert an account-level fact rather
 * than a per-name one. Inferring exhaustion from a 402 has two holes, both
 * measured on 2026-09-05 against a genuinely empty account:
 *
 *  1. The first name pays for profile discovery before discovering there are
 *     no credits to measure with - 45 s of Social Analyzer sweep for a name
 *     whose social rescue cannot succeed by construction.
 *  2. A name whose discovery times out never reaches SocialCrawl, so it never
 *     sees a 402 and is never counted. The alert then reports "affects 1 of
 *     2 names" when the truth is that social measurement was impossible for
 *     both. It was honest but understated, and understating it by 50% makes
 *     the number hard to act on.
 *
 * Reading the balance up front closes both: every name in the run reports the
 * same state, and none of them pays for discovery that cannot succeed.
 *
 * A positive balance also clears a remembered exhaustion, so topping the
 * account up heals immediately instead of after the 15-minute window.
 *
 * @returns {Promise<number|null>} the balance, or null if unknown.
 */
async function primeCreditState() {
  const balance = await checkCreditBalance();

  if (balance === null) return null;

  if (balance <= 0) markCreditsExhausted();
  else creditsExhaustedAt = 0;

  return balance;
}

/**
 * Fetch metrics for one platform profile. Cached per platform+identifier.
 *
 * @param {string} platform
 * @param {Object|string} profile - { username, channelId? } or just a username
 */
async function getPlatformMetrics(platform, profile) {
  const spec = ENDPOINTS[platform];

  if (!spec) return notMeasured(`unsupported platform "${platform}"`);

  const parsed =
    typeof profile === 'string' ? { username: profile } : profile || {};

  const request = requestFor(platform, parsed);

  if (!request) {
    return notMeasured(`no ${platform} identifier to query`);
  }

  const key = `socialmetrics:${platform}:${nameKey(request.label)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const result = await getJSON(
    `${config.social.socialcrawlBaseUrl}${spec.path}`,
    {
      params: request.params,
      // The API asks for the key in x-api-key (Bearer also works, but the
      // quickstart endpoint's own error message names x-api-key).
      headers: { 'x-api-key': config.social.socialcrawlApiKey },
      timeout: config.httpTimeoutMs,
      label: `SocialCrawl ${platform} ${request.label}`
    }
  );

  let output;

  if (!result.ok) {
    const notFound = result.error?.status === 404;

    output = {
      ...notMeasured(
        notFound
          ? `${request.label} not found on ${platform}`
          : result.error?.message || 'request failed'
      ),
      username: parsed.username || null,
      outOfCredits: isOutOfCredits(result)
    };

    // A 404 is a real answer (the account is gone); other failures are
    // transient and must not poison the cache.
    if (notFound) cache.set(key, output, config.social.metricsTtlMs);
  } else if (result.data?.success === false) {
    output = {
      ...notMeasured(result.data?.error || 'SocialCrawl reported failure'),
      username: parsed.username || null,
      outOfCredits: isOutOfCredits(result)
    };
  } else {
    output = extractMetrics(result.data);
    output.username = output.username || parsed.username || null;
    cache.set(key, output, config.social.metricsTtlMs);
  }

  return output;
}

/**
 * Fetch metrics for every discovered profile.
 *
 * @param {Object} profilesResult - the findSocialProfiles() result
 * @returns {Promise<{available: boolean, platforms: Object, error: string|null,
 *   outOfCredits: boolean}>}
 *   platforms: { instagram: { available, followers, verified, likes }, ... }
 *
 * Semantics of `available`:
 *   - discovery unavailable        -> available: false (nothing to measure)
 *   - discovery OK, no profiles    -> available: true, empty platforms
 *   - discovery OK, no API key     -> available: false (cannot measure)
 *   - discovery OK, API answered   -> available: true (per-platform gaps
 *                                    stay available:false and simply score 0)
 *
 * `outOfCredits` is set on every path so callers can read it without optional
 * chaining. It is true only when nothing could be measured AND at least one
 * platform was refused for lack of credits - a partial measurement is not a
 * credit failure and must not be reported as one.
 */
async function getSocialMetrics(profilesResult) {
  if (!config.social.enabled) {
    return {
      available: false,
      platforms: {},
      error: 'social signal disabled',
      outOfCredits: false
    };
  }

  if (!profilesResult || profilesResult.available !== true) {
    return {
      available: false,
      platforms: {},
      error: profilesResult?.error || 'profile discovery unavailable',
      outOfCredits: false
    };
  }

  const profiles = profilesResult.profiles || {};
  const platforms = Object.keys(profiles);

  if (platforms.length === 0) {
    // Discovery answered and found nothing. That is a measurement, not a
    // failure: the person has no discoverable social presence.
    return {
      available: true,
      platforms: {},
      error: null,
      outOfCredits: false
    };
  }

  if (!config.social.socialcrawlApiKey) {
    log.warn(
      'SOCIALCRAWL_API_KEY is not set - social metrics disabled, ' +
        'the social score will be excluded rather than guessed.'
    );
    return {
      available: false,
      platforms: {},
      error: 'SOCIALCRAWL_API_KEY is not configured',
      outOfCredits: false
    };
  }

  // Already known to be empty: spend no more requests on it. Remembering this
  // is what lets a 402 on row 1 shorten every row after it.
  if (isSocialCrawlExhausted()) {
    return {
      available: false,
      platforms: {},
      error: 'SocialCrawl has 0 credits remaining',
      outOfCredits: true
    };
  }

  const entries = await Promise.all(
    platforms.map(async (platform) => [
      platform,
      await getPlatformMetrics(platform, profiles[platform])
    ])
  );

  const measured = Object.fromEntries(entries);
  const anyAnswered = Object.values(measured).some((m) => m.available === true);

  // Only meaningful when nothing could be measured. If one platform answered,
  // the social lane still holds real data and this is not a credit failure -
  // it is a partial measurement, which scores normally.
  const outOfCredits =
    !anyAnswered &&
    Object.values(measured).some((m) => m.outOfCredits === true);

  if (outOfCredits) markCreditsExhausted();

  return {
    available: anyAnswered,
    platforms: measured,
    error: anyAnswered ? null : 'every platform request failed',
    outOfCredits
  };
}

module.exports = {
  getSocialMetrics,
  getPlatformMetrics,
  extractMetrics,
  requestFor,
  isSocialCrawlExhausted,
  primeCreditState,
  checkCreditBalance,
  // markCreditsExhausted / resetCreditState / setCreditRecheckMs are exported
  // for the tests only: they exist so a process-wide cache can be driven
  // deterministically. api/server.js destructures isSocialCrawlExhausted at
  // load time, so a test cannot patch it after the fact - it has to move the
  // real state this function owns.
  markCreditsExhausted,
  resetCreditState,
  setCreditRecheckMs
};
