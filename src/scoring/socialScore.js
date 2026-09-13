/**
 * Social-media presence score.
 *
 * Two structural changes against the original tier table, both driven by the
 * same defect: the old curve could not see influencers.
 *
 *   1. Smooth curves instead of step tiers. The tiers needed 100 M Instagram
 *      followers for full marks, so a verified 458 k account scored 5/25 -
 *      the same as someone at 100 k - and 999,999 vs 1,000,000 followers
 *      jumped a whole band. A log curve has no cliffs and no dead zone.
 *
 *   2. The strongest platform drives the result. The old model summed every
 *      platform against a 50-point raw maximum, which capped Instagram
 *      alone at 30/50 - being enormous on one platform was mathematically
 *      limited to 60% of the signal, no matter how large. The best platform
 *      now sets the score and the others add bounded breadth.
 *
 * Raw scale: instagram (0-30) + breadth (0-6) + verification (0-5) = 41.
 * The fame score allocates the social signal 35 of its 100 points, so
 * points = raw / rawMax * 35.
 */

const { logNormalize } = require('./fameScore');
const config = require('../config');

const FAME_ALLOCATION = 35;

const INSTAGRAM_MAX = 30;
/** TikTok / YouTube: 100M followers or subscribers = full marks. */
const OTHER_REFERENCE = 100000000;
/** Lifetime likes as an engagement proxy when follower counts are hidden. */
const LIKES_REFERENCE = 1000000000;

/** Raw maximum, derived so the config knobs cannot drift out of sync. */
function rawMaximum() {
  return INSTAGRAM_MAX + config.social.breadthMax + config.social.verifiedBonus;
}

/**
 * Instagram, log-scaled against config.social.igCeiling.
 *
 * The ceiling is deliberately far above any real account: it is the "maximal
 * presence" reference, and lowering it makes mid-tier influencers score
 * higher without touching anyone at the top.
 */
function instagramPoints(followers) {
  return Math.round(
    logNormalize(followers, config.social.igCeiling) * INSTAGRAM_MAX
  );
}

/** TikTok and YouTube. Likes stand in when follower counts are hidden. */
function platformPoints(followers, likes) {
  const fromFollowers = Math.round(
    logNormalize(followers, OTHER_REFERENCE) * config.social.otherMax
  );

  const fromLikes = likes
    ? Math.round(logNormalize(likes, LIKES_REFERENCE) * config.social.otherMax)
    : 0;

  return Math.max(fromFollowers, fromLikes);
}

/**
 * @param {Object} metrics - the getSocialMetrics() result
 * @returns {{available: boolean, points: number, max: number, raw: number,
 *            rawMax: number, breakdown: Object, measured: string[], error,
 *            outOfCredits: boolean}}
 */
function calculateSocialScore(metrics) {
  if (!metrics || metrics.available !== true) {
    return {
      available: false,
      points: 0,
      max: FAME_ALLOCATION,
      raw: 0,
      rawMax: rawMaximum(),
      breakdown: {},
      measured: [],
      error: metrics?.error || 'social metrics unavailable',
      // Surfaced so the caller can tell an exhausted account apart from a
      // network blip. Both make the signal unavailable, but only one is worth
      // telling the operator about.
      outOfCredits: metrics?.outOfCredits === true
    };
  }

  const platforms = metrics.platforms || {};

  const instagram = platforms.instagram?.available ? platforms.instagram : null;
  const tiktok = platforms.tiktok?.available ? platforms.tiktok : null;
  const youtube = platforms.youtube?.available ? platforms.youtube : null;

  const instagramScore = instagram ? instagramPoints(instagram.followers) : 0;
  const tiktokScore = tiktok
    ? platformPoints(tiktok.followers, tiktok.likes)
    : 0;
  const youtubeScore = youtube
    ? platformPoints(youtube.followers, youtube.subscribers)
    : 0;

  const anyVerified = Object.values(platforms).some(
    (p) => p?.available && p.verified === true
  );

  const best = Math.max(instagramScore, tiktokScore, youtubeScore);
  const breadth = Math.min(
    instagramScore + tiktokScore + youtubeScore - best,
    config.social.breadthMax
  );
  const verified = anyVerified ? config.social.verifiedBonus : 0;

  const raw = best + breadth + verified;
  const rawMax = rawMaximum();
  const points = Math.round((raw / rawMax) * FAME_ALLOCATION);

  return {
    available: true,
    points: Math.min(points, FAME_ALLOCATION),
    max: FAME_ALLOCATION,
    raw,
    rawMax,
    breakdown: {
      instagram: { points: instagramScore, max: INSTAGRAM_MAX },
      // Shown as the strongest platform plus what the others contributed.
      strongest: { points: best, max: INSTAGRAM_MAX },
      breadth: { points: breadth, max: config.social.breadthMax },
      verification: { points: verified, max: config.social.verifiedBonus }
    },
    measured: Object.keys(platforms).filter((p) => platforms[p]?.available),
    error: null
  };
}

module.exports = {
  calculateSocialScore,
  instagramPoints,
  platformPoints,
  rawMaximum,
  FAME_ALLOCATION,
  INSTAGRAM_MAX
};
