/**
 * Fame scoring engine (0-100).
 *
 * Measures public RECOGNITION, not achievement.
 *
 * Key change vs. the original: every component reports whether its data
 * source actually answered. When a source fails (expired NewsAPI key,
 * SerpAPI quota, Wikimedia 5xx) the component is dropped from both the
 * earned and the maximum total, and the score is renormalised.
 *
 * Without this, one dead API silently subtracted up to 25 points from every
 * person analysed and pushed famous people below the threshold.
 *
 * Weight allocation (total 100):
 *   wikipediaPresence  3   wikipediaPageviews 17   newsCoverage      15
 *   searchPresence    10   knowledgeGraph      5   wikidataNotability 5
 *   identityConfidence 10  socialPresence     35
 *
 * The social component can be switched off entirely (SOCIAL_ENABLED=false);
 * it is then removed from the maximum too, so coverage does not read as
 * degraded - the instrument is deliberately smaller, not broken.
 *
 * Aggregation is by lane, not by average - see combineLanes(). The media
 * components and the social signal are each normalised to a percentage, and
 * the stronger one carries the score. Averaging let the media components
 * drown out a large social audience; the response reports both lanes so the
 * verdict can always be traced to whichever evidence carried it.
 */

const config = require('../config');

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Fame signals are extremely skewed: a global star has millions of views,
 * an ordinary person has near zero. Log scale keeps the low end readable.
 */
function logNormalize(value, reference) {
  if (!value || value <= 0) return 0;

  return clamp(Math.log10(value) / Math.log10(reference), 0, 1);
}

/**
 * Each component receives the evidence bundle and optionally the identity
 * confidence, and reports { points, available }.
 */
const COMPONENTS = [
  {
    key: 'wikipediaPresence',
    max: 3,
    note: 'An English Wikipedia article exists.',
    compute: (evidence) => (evidence.wikipedia?.exists === true ? 3 : 0),
    isAvailable: (evidence) => evidence.wikipedia?.available === true
  },

  {
    key: 'wikipediaPageviews',
    max: 17,
    note: 'Wikipedia traffic; 10M+ views over the window = max.',
    compute: (evidence) =>
      Math.round(
        logNormalize(evidence.pageviews?.totalViews || 0, 10000000) * 17
      ),
    isAvailable: (evidence) => evidence.pageviews?.available === true
  },

  {
    key: 'newsCoverage',
    max: 15,
    note: 'Recent news articles; 1,000+ = max.',
    compute: (evidence) =>
      Math.round(logNormalize(evidence.news?.totalArticles || 0, 1000) * 15),
    isAvailable: (evidence) => evidence.news?.available === true
  },

  {
    key: 'searchPresence',
    max: 10,
    note: 'Google result count; deliberately low weight (noisy).',
    compute: (evidence) =>
      Math.round(
        logNormalize(evidence.search?.totalResults || 0, 1000000) * 10
      ),
    isAvailable: (evidence) => evidence.search?.available === true
  },

  {
    key: 'knowledgeGraph',
    max: 5,
    note: 'Google Knowledge Graph entry.',
    compute: (evidence) =>
      evidence.search?.hasKnowledgeGraph === true ? 5 : 0,
    isAvailable: (evidence) => evidence.search?.available === true
  },

  {
    key: 'wikidataNotability',
    max: 5,
    note: 'A human Wikidata entity exists.',
    compute: (evidence) =>
      (evidence.wikidata?.people || []).length > 0 ? 5 : 0,
    isAvailable: (evidence) => evidence.wikidata?.available === true
  },

  {
    key: 'identityConfidence',
    max: 10,
    note: 'How sure we are we scored the right person.',
    compute: (evidence, identityConfidence) =>
      Math.round(clamp(identityConfidence || 0, 0, 1) * 10),
    isAvailable: () => true
  },

  {
    key: 'socialPresence',
    max: 35,
    note: 'Followers, verification and engagement across major platforms.',
    // The component is only part of the instrument while the social signal
    // is switched on. Evaluated per call (config is a mutable snapshot), so
    // tests can toggle it.
    isEnabled: () => config.social.enabled === true,
    compute: (evidence) => evidence.social?.score?.points || 0,
    isAvailable: (evidence) => evidence.social?.score?.available === true
  }
];

const TOTAL_MAX = COMPONENTS.reduce((sum, c) => sum + c.max, 0);

const SOCIAL_KEY = 'socialPresence';

/**
 * Combine the two evidence lanes.
 *
 * A plain weighted average cannot express fame that lives entirely in one
 * lane: an influencer with 458k verified Instagram followers and no
 * Wikipedia article scores ~25% on the media components, so averaging
 * dragged their social 73% down to 28 - below the fame threshold, while
 * reading as "not famous" for someone with a very large audience.
 *
 * So the dominant lane carries the score. The weaker lane still contributes,
 * but as a bonus that shrinks as the primary approaches 100, so being
 * strong in both lanes adds something without flattening everyone at 100.
 *
 * When the social signal is unavailable the media lane is the whole score,
 * which is exactly the previous behaviour.
 */
function combineLanes(mediaPct, socialPct, socialAvailable) {
  if (!socialAvailable) return mediaPct;

  const primary = Math.max(mediaPct, socialPct);
  const secondary = Math.min(mediaPct, socialPct);

  return primary + (100 - primary) * (secondary / 100) * config.crossLaneBonus;
}

function calculateFameScore(evidence, identityConfidence = 0) {
  const breakdown = {};
  const degraded = [];

  // Components switched off by config are neither scored nor "degraded" -
  // they are not part of the instrument in this configuration.
  const active = COMPONENTS.filter(
    (c) => !c.isEnabled || c.isEnabled(evidence) === true
  );
  const activeMax = active.reduce((sum, c) => sum + c.max, 0);

  let maxAvailable = 0;
  let mediaEarned = 0;
  let mediaMax = 0;

  for (const component of active) {
    const available = component.isAvailable(evidence);

    if (available) {
      const points = clamp(
        component.compute(evidence, identityConfidence),
        0,
        component.max
      );
      breakdown[component.key] = { points, max: component.max };
      maxAvailable += component.max;

      // The media lane is everything except the social signal.
      if (component.key !== SOCIAL_KEY) {
        mediaEarned += points;
        mediaMax += component.max;
      }
    } else {
      breakdown[component.key] = {
        points: 0,
        max: component.max,
        excluded: true
      };
      degraded.push(component.key);
    }
  }

  const coverage = activeMax > 0 ? maxAvailable / activeMax : 0;

  const social = evidence.social?.score;
  const socialAvailable = social?.available === true;

  const mediaPct = mediaMax > 0 ? (mediaEarned / mediaMax) * 100 : 0;
  const socialPct = socialAvailable ? (social.points / social.max) * 100 : 0;

  const score = combineLanes(mediaPct, socialPct, socialAvailable);

  return {
    score: clamp(Math.round(score), 0, 100),
    breakdown,
    coverage: Number(coverage.toFixed(2)),
    degradedSources: degraded,
    // Exposed so an operator can see which lane carried the verdict - the
    // first question asked when a score looks wrong.
    lanes: {
      media: Math.round(mediaPct),
      social: socialAvailable ? Math.round(socialPct) : null
    },
    // Under half the evidence available -> treat the verdict as provisional.
    reliable: coverage >= 0.5
  };
}

/** Human-readable band for a score. */
function classifyFame(score) {
  if (score >= 90) return 'global_fame';
  if (score >= 75) return 'highly_famous';
  if (score >= 60) return 'famous';
  if (score >= 40) return 'notable';
  if (score >= 20) return 'limited_recognition';
  return 'unknown';
}

module.exports = {
  calculateFameScore,
  classifyFame,
  logNormalize,
  COMPONENTS,
  TOTAL_MAX
};
