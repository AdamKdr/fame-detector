const config = require('../config');
const { classifyFame } = require('./fameScore');

/**
 * One threshold, defined in config, used everywhere.
 *
 * The original code had three different numbers in play:
 *   - FAME_THRESHOLD = 45 here,
 *   - classifyFame() calling 60 "famous",
 *   - a hardcoded `threshold: 60` in the not_found branch of the API.
 * A person could therefore be reported as "famous" and "not famous" at once.
 */
const FAME_THRESHOLD = config.fameThreshold;

function makeDecision(score, { reliable = true } = {}) {
  const isFamous = score >= FAME_THRESHOLD;

  return {
    isFamous,
    threshold: FAME_THRESHOLD,
    action: isFamous ? 'FLAG' : 'PASS',
    // Surfaced so callers (and n8n) can choose to route low-evidence
    // results to a manual review queue instead of trusting them.
    needsReview: !reliable
  };
}

module.exports = {
  makeDecision,
  classifyFame,
  FAME_THRESHOLD
};
