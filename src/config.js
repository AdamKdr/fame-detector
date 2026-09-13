require('dotenv').config();

function num(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

/**
 * Single source of truth for every tunable number in the project.
 */
module.exports = {
  port: num(process.env.PORT, 3000),

  // Fame
  fameThreshold: num(process.env.FAME_THRESHOLD, 60),
  identityConfidenceThreshold: num(
    process.env.IDENTITY_CONFIDENCE_THRESHOLD,
    0.7
  ),
  publicPresenceThreshold: num(process.env.PUBLIC_PRESENCE_THRESHOLD, 30),
  pageviewMonths: num(process.env.PAGEVIEW_MONTHS, 12),

  // Infrastructure
  httpTimeoutMs: num(process.env.HTTP_TIMEOUT_MS, 15000),
  httpMaxRetries: num(process.env.HTTP_MAX_RETRIES, 3),
  httpRetryBaseMs: num(process.env.HTTP_RETRY_BASE_MS, 400),
  cacheEnabled: bool(process.env.CACHE_ENABLED, true),
  cacheTtlMs: num(process.env.CACHE_TTL_MS, 6 * 60 * 60 * 1000),
  logLevel: process.env.LOG_LEVEL || 'info',
  // Wikimedia aggressively rate-limits generic agents; put a real contact
  // address here if you run this at any volume.
  userAgent:
    process.env.USER_AGENT ||
    'FameDetector/1.0 (https://github.com/your-org/fame-detector; contact: you@example.com)',

  newsDaysBack: num(process.env.NEWS_DAYS_BACK, 30),

  // Bulk processing (POST /analyze/batch). Bounded so one n8n call cannot
  // pin the process for minutes or blow through every API quota at once.
  batchMaxItems: num(process.env.BATCH_MAX_ITEMS, 25),
  batchConcurrency: num(process.env.BATCH_CONCURRENCY, 3),

  // Social-media presence signal (Social Analyzer + SocialCrawl).
  social: {
    // Master switch. false removes the social component from the score
    // entirely (not "degraded" - the instrument is deliberately smaller).
    enabled: bool(process.env.SOCIAL_ENABLED, true),

    // Social Analyzer (https://github.com/qeeqbox/social-analyzer).
    // Path to a cloned checkout, e.g. D:\social-analyzer. When empty the
    // discovery falls back to handles extracted from the SerpAPI results
    // we already fetch - no extra calls, lower confidence.
    analyzerHome: process.env.SOCIAL_ANALYZER_HOME || '',
    analyzerCommand: process.env.SOCIAL_ANALYZER_COMMAND || 'node app.js',
    // 45s, not 180s: a full run is ~10s, and this is a hard cap on how long
    // one traveler can hold up a batch. The old 180s made the worst case
    // ceil(25/3) x 180s = 1620s, well past the n8n node's 600s timeout,
    // which replayed the whole batch and spent the SerpAPI quota twice.
    analyzerTimeoutMs: num(process.env.SOCIAL_ANALYZER_TIMEOUT_MS, 45000),
    // Only the platforms Social Analyzer can actually reach from an
    // anonymous server. Instagram (login wall), TikTok (1.4KB stub) and
    // LinkedIn (HTTP 999) return the same interstitial for every username,
    // so probing them only spends time and produces false positives. Their
    // handles come from search results / Wikidata and are measured by
    // SocialCrawl instead. See docs/social-discovery-diagnosis.md.
    analyzerSites: process.env.SOCIAL_ANALYZER_SITES || 'youtube twitter',

    // Wikidata's social-account properties (P2002 X, P2003 Instagram,
    // P7085 TikTok, P6634 LinkedIn, P2397 YouTube). These are curated
    // assertions, and the only source that reaches the three platforms
    // Social Analyzer cannot. It only fires when the caller passes a
    // resolved Q-id, and costs one cached request per person.
    wikidataEnabled: bool(process.env.SOCIAL_WIKIDATA_ENABLED, true),

    // SocialCrawl (https://socialcrawl.dev) - follower counts, verification.
    // The API is served from the www host (NOT api.socialcrawl.dev, which
    // 525s behind Cloudflare). Key format sc_..., ~1 credit per profile,
    // 100 free credits to start.
    socialcrawlBaseUrl:
      process.env.SOCIALCRAWL_BASE_URL || 'https://www.socialcrawl.dev',
    socialcrawlApiKey: process.env.SOCIALCRAWL_API_KEY || '',

    // Discovery knobs. maxCandidates bounds the probe fan-out: each
    // candidate costs one request per site. 3 x 2 sites is 6 probes instead
    // of the 48 measured before, and name-derived variants have never once
    // produced a real handle - the useful candidates always come from the
    // search results, which are placed first.
    maxCandidates: num(process.env.SOCIAL_MAX_CANDIDATES, 3),
    minConfidence: num(process.env.SOCIAL_MIN_CONFIDENCE, 0.5),

    // Follower counts move slowly; a day is plenty and saves credits.
    metricsTtlMs: num(process.env.SOCIAL_METRICS_TTL_MS, 24 * 60 * 60 * 1000),

    // Second-chance gate. The encyclopedic gate (assessPublicPresence) only
    // knows Wikidata / Wikipedia / Knowledge Graph, so someone famous purely
    // on social media scores at most 10 against a threshold of 30 and is
    // discarded before discovery ever runs. When that gate is about to
    // reject, social is the only instrument left that can still say "this
    // is a real public figure" - so spend it there, and only there.
    //   gateMinFollowers - reach required to reopen the gate. A verified
    //     account of any size qualifies; otherwise a namesake's dormant
    //     40-follower profile must not.
    //   gateConfidence   - identity confidence assigned to a social-only
    //     resolution. Must be >= identityConfidenceThreshold to survive the
    //     ambiguity check.
    gateMinFollowers: num(process.env.SOCIAL_GATE_MIN_FOLLOWERS, 25000),
    gateConfidence: num(process.env.SOCIAL_GATE_CONFIDENCE, 0.7),

    // Shape of the social curve.
    //
    // The original step tiers needed 100 M Instagram followers to score full
    // marks, so a verified half-million account earned 5/25. That is
    // calibrated for global superstardom and blind to influencers, which is
    // the entire point of having the signal.
    //
    //   igCeiling     - follower count treated as a maximal Instagram presence
    //   otherMax      - TikTok / YouTube contribution (log-scaled to 1e8)
    //   breadthMax    - cap on what secondary platforms may add
    //   verifiedBonus - flat award for a verification tick
    igCeiling: num(process.env.SOCIAL_IG_CEILING, 1000000000),
    otherMax: num(process.env.SOCIAL_OTHER_MAX, 12),
    breadthMax: num(process.env.SOCIAL_BREADTH_MAX, 6),
    verifiedBonus: num(process.env.SOCIAL_VERIFIED_BONUS, 5)
  },

  // How much the weaker evidence lane may supplement the stronger one.
  //
  // Fame is fame however it was earned, so the dominant lane carries the
  // score rather than being averaged down by the other. The bonus shrinks
  // as the primary approaches 100, so being strong in both lanes cannot
  // simply saturate everyone at 100.
  crossLaneBonus: num(process.env.CROSS_LANE_BONUS, 0.35),

  // Where the n8n workflow's production webhook lives. The UI calls it
  // server-side rather than from the browser: n8n answers a CORS preflight
  // with `Access-Control-Allow-Methods: OPTIONS`, so a browser POST never
  // gets off the ground.
  n8nWebhookUrl:
    process.env.N8N_WEBHOOK_URL ||
    'http://localhost:5678/webhook/fame-detector',
  n8nTimeoutMs: num(process.env.N8N_TIMEOUT_MS, 180000),

  ollama: {
    url: process.env.OLLAMA_URL || 'http://localhost:11434/api/generate',
    model: process.env.OLLAMA_MODEL || 'llama3.1:8b',
    // 90s. Measured 2026-09-10 on this machine: llama3.1:8b Q4_K_M answers
    // this prompt in 38-48s at 2.25 tok/s, with size_vram 0 - there is no
    // GPU here, so the whole model runs on CPU and decode dominates. 90s is
    // ~2x the observed worst case, which leaves room for a longer candidate
    // list without letting a wedged server hold a batch hostage.
    //
    // Do not "optimise" this down to 30s: 30s is below the real generation
    // time, so every call fails while still costing the full timeout.
    // The 120s default it replaced was not the problem by itself - it was
    // 120s x 3 retries = 361s of hang that still returned nothing, which
    // was 86% of a 14-name batch's 422s runtime.
    timeoutMs: num(process.env.OLLAMA_TIMEOUT_MS, 90000),
    // Ollama serves generate calls serially - measured: 8 concurrent took
    // 56.8s and 8 sequential took 53.0s for identical work. Extra
    // concurrency only deepens the queue, so cap in-flight requests and let
    // the queue drain at full speed instead.
    maxConcurrency: num(process.env.OLLAMA_MAX_CONCURRENCY, 1),
    // Retrying a timed-out generation re-queues it behind the very backlog
    // that timed it out. Both call sites fall back deterministically, so
    // there is nothing to gain and up to 361s to lose.
    maxRetries: num(process.env.OLLAMA_MAX_RETRIES, 0),
    // Off by default, measured on 2026-09-10 rather than assumed.
    //
    // llama3.1:8b answers in ~40s when the machine is idle, but a batch run
    // keeps 3 lookups in flight and Ollama is CPU-only here (size_vram 0,
    // 2.25 tok/s), so under load every call overran even the 90s timeout:
    // a 14-name sheet ran 224.8s with Ollama and 25.7s without, and the two
    // output files were row-for-row identical - including Madonna, which
    // still came out Ambiguous because the model never answered. ~199s spent
    // for zero change in verdict.
    //
    // It is a refinement, not a source: it only runs on names the
    // deterministic resolver already called ambiguous, and both call sites
    // fall back cleanly. So leaving it off costs nothing on this hardware
    // and makes the batch 8.7x faster. Set OLLAMA_ENABLED=true if the model
    // gets a GPU or is swapped for something small enough to answer in a few
    // seconds; the limiter and timeout above exist for that case.
    enabled: bool(process.env.OLLAMA_ENABLED, false)
  }
};
