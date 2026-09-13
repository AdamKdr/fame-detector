const { spawn } = require('node:child_process');

const config = require('../src/config');
const log = require('../utils/logger');
const cache = require('./cache');
const { nameKey, nameTokens } = require('../utils/normalize');
const { safeAskOllama } = require('./ollama');
const { fetchSocialHandles } = require('./wikidata');

/**
 * Social account discovery.
 *
 * Three evidence sources, strongest first:
 *
 *  0. Wikidata's social-account properties (P2002 X, P2003 Instagram,
 *     P7085 TikTok, P6634 LinkedIn, P2397 YouTube). These are curated,
 *     sourced assertions - "this entity owns this account" - so they are
 *     the only source that can find a handle sharing nothing with the
 *     legal name, and the only one that reaches the three platforms the
 *     OSINT tool cannot. Deprecated claims are discarded.
 *
 *  1. Handles extracted from the SerpAPI organic results we ALREADY fetched
 *     for the identity round - a instagram.com/<handle> link ranking for a
 *     search on the person's full name is decent evidence, and it costs
 *     nothing extra.
 *
 *  2. Social Analyzer (https://github.com/qeeqbox/social-analyzer), an
 *     OSINT tool that verifies a username across 1000+ sites. It searches by
 *     USERNAME, not by name, so it can only confirm candidates we already
 *     suspect - it cannot turn "Dwayne Johnson" into "@therock".
 *
 * What the tool CAN and CANNOT reach from an anonymous server, measured
 * 2026-08-31 (see docs/social-discovery-diagnosis.md):
 *
 *   reachable  : YouTube, X/Twitter
 *   unreachable: Instagram (login wall), TikTok (1.4KB stub),
 *                LinkedIn (HTTP 999 + reCAPTCHA)
 *
 * The unreachable three answer every username with the same interstitial, so
 * their "detections" carry no information and are filtered by page title
 * (WALL_TITLES) rather than trusted.
 */

// ---------------------------------------------------------------------------
// URL parsing
// ---------------------------------------------------------------------------

// Host -> platform, then a PATH pattern that extracts the handle.
//
// The platform is resolved from the hostname FIRST and only then is the
// handle pulled out of the path. Doing it the other way round (one big
// regex per platform) mis-reads mobile.twitter.com/therock as the username
// "twitter", because after stripping "mobile." the host itself looks like a
// path segment.
const PLATFORM_RULES = [
  {
    platform: 'instagram',
    host: /^instagram\.com$/,
    path: /^\/([A-Za-z0-9._]{2,40})\/?$/
  },
  {
    platform: 'tiktok',
    host: /^tiktok\.com$/,
    path: /^\/@([A-Za-z0-9._]{1,30})\/?$/
  },
  {
    platform: 'twitter',
    host: /^(?:twitter|x)\.com$/,
    path: /^\/([A-Za-z0-9_]{1,20})\/?$/
  },
  {
    // /c/<handle> is what Social Analyzer probes, and it appends /about.
    // /videos, /shorts ... are the tabs YouTube puts on a channel page.
    platform: 'youtube',
    host: /^youtube\.com$/,
    path: /^\/(?:@([A-Za-z0-9._-]{1,40})|c\/([A-Za-z0-9._-]{1,40})|user\/([A-Za-z0-9._-]{1,40}))(?:\/(?:about|videos|shorts|streams|community|playlists|featured|posts|channels|live))?\/?$/
  },
  {
    platform: 'linkedin',
    host: /^(?:[a-z]{2,3}\.)?linkedin\.com$/,
    path: /^\/in\/([A-Za-z0-9._-]{2,60})\/?$/
  }
];

// Edge prefixes the platforms - and the OSINT tool - put in front of the real
// host. Stripped repeatedly, so "www.mobile.twitter.com" also normalises.
const HOST_PREFIX = /^(?:www|mobile|m)\./;

// Path segments that make an Instagram/TikTok URL a post, not a profile.
const NON_PROFILE_SEGMENTS = new Set([
  'p',
  'reel',
  'reels',
  'tv',
  'explore',
  'search',
  'hashtag',
  'tag',
  'status',
  'video',
  'shorts',
  'watch',
  'playlist',
  'posts',
  'videos'
]);

function normalizeHost(hostname) {
  let host = String(hostname || '').toLowerCase();

  for (;;) {
    const next = host.replace(HOST_PREFIX, '');
    if (next === host) return host;
    host = next;
  }
}

/** Map a profile URL to { platform, username }, or null. */
function parseProfileUrl(url) {
  if (typeof url !== 'string') return null;

  let candidate;
  try {
    candidate = new URL(url);
  } catch {
    return null;
  }

  const host = normalizeHost(candidate.hostname);

  for (const rule of PLATFORM_RULES) {
    if (!rule.host.test(host)) continue;

    // Right platform, wrong shape: this is a post, a tab, a search page -
    // not a profile. Don't keep looking, the host already told us the answer.
    const match = candidate.pathname.match(rule.path);
    if (!match) return null;

    const username = match[1] || match[2] || match[3];
    if (!username || NON_PROFILE_SEGMENTS.has(username.toLowerCase())) {
      return null;
    }

    return { platform: rule.platform, username: username.replace(/^@/, '') };
  }

  return null;
}

/**
 * Pull candidate handles out of SerpAPI organic results.
 * Returns { platform: [{ username, source: 'search', title }] }.
 */
function extractHandlesFromSearch(results) {
  const found = {};

  for (const item of Array.isArray(results) ? results : []) {
    const parsed = parseProfileUrl(item.link);

    if (!parsed) continue;

    found[parsed.platform] ??= [];
    if (!found[parsed.platform].some((c) => c.username === parsed.username)) {
      found[parsed.platform].push({
        username: parsed.username,
        source: 'search',
        title: item.title || ''
      });
    }
  }

  return found;
}

// ---------------------------------------------------------------------------
// Anti-bot interstitials
// ---------------------------------------------------------------------------

// Instagram answers every anonymous request with the same login wall (title
// "Instagram", rate 33.33%), TikTok with a stub ("unavailable"), LinkedIn
// with "Checking your browser - reCAPTCHA". Social Analyzer reports these as
// detections, so they have to be filtered by page title: the rate is no help
// at all, since X returns 50% for a real profile AND for a blocked page.
const WALL_TITLES = new Set(['instagram', 'unavailable', 'filtered']);

function isWallPage(detection) {
  const title = String(detection?.title || '')
    .trim()
    .toLowerCase();
  if (!title) return false;

  return WALL_TITLES.has(title) || title.startsWith('checking your browser');
}

// Broader marker, used to classify the "unknown" bucket for diagnostics.
const BLOCK_MARKER =
  /recaptcha|checking your browser|unavailable|filtered|blocked|too many requests|rate limit|access denied/i;

function isBlocked(entry) {
  return BLOCK_MARKER.test(String(entry?.title || ''));
}

// ---------------------------------------------------------------------------
// Username candidates
// ---------------------------------------------------------------------------

/**
 * Simple username variants derived from the full name.
 *
 * Deliberately does NOT emit the bare first name or surname: those are
 * high-collision ("johnson"), produce nothing but login walls, and cost a
 * probe each. Handles rarely spell the name anyway (Dwayne Johnson ->
 * @therock), so these are a cheap long shot, not the main strategy.
 */
function nameVariants(fullName) {
  const tokens = nameTokens(fullName);
  if (tokens.length === 0) return [];

  const first = tokens[0];
  const last = tokens.slice(1).join('');
  const variants = new Set();

  if (last) {
    variants.add(`${first}${last}`);
    variants.add(`${first}_${last}`);
    variants.add(`${first}.${last}`);
    variants.add(`${first}-${last}`);
    variants.add(`${first}${last}official`);
  } else {
    variants.add(first);
  }

  return [...variants]
    .filter((v) => v.length >= 3 && v.length <= 30)
    .slice(0, 5);
}

// A handle that ranks in the organic results for a query on the person's
// full name is moderate evidence on its own - regardless of whether the
// handle spells the name (Dwayne Johnson -> @therock). The confidence is
// deliberately flat and moderate; disambiguation is the threshold's,
// Ollama's and the operator's job, not spelling heuristics'.
const SEARCH_HANDLE_CONFIDENCE = 0.65;

// A Wikidata social claim is an assertion someone sourced and defended, not
// a guess: it beats anything the other two sources can produce. It is not a
// flat 1.0 because Wikidata does lag reality, and the threshold is the
// operator's lever for how much they trust it.
const WIKIDATA_CONFIDENCE = 0.95;

// Strongest first: a curated assertion beats a page the OSINT tool could
// load, which beats a URL that merely ranked in a search.
const SOURCE_RANK = { wikidata: 3, analyzer: 2, search: 1 };

// Two independent sources naming the same handle is the strongest case this
// instrument can make.
const CORROBORATION_BONUS = 0.1;

/**
 * How much the account looks like it belongs to this name.
 * Used to discount the "same username exists" false-positive class of CLI
 * detections; not applied to search-extracted handles.
 */
function nameAffinity(username, title, fullName) {
  const handle = nameKey(String(username).replace(/[^A-Za-z0-9]/g, ' '));
  const key = nameKey(fullName);

  if (!handle || !key) return 0.5;

  // Compare with the spaces removed. nameKey() collapses punctuation to
  // single spaces but keeps them, so without this the "handle spells the
  // name" case can never fire for a two-token name: "dwayne johnson" would
  // be compared against "dwaynejohnson".
  if (handle.replace(/\s/g, '') === key.replace(/\s/g, '')) return 1;

  // First+last both appear somewhere (handle or page title).
  const haystack = `${handle} ${nameKey(title || '')}`;
  const tokens = key.split(' ');
  const allPresent = tokens.every((t) => t.length > 1 && haystack.includes(t));

  if (allPresent) return 0.9;
  if (tokens.some((t) => t.length > 2 && haystack.includes(t))) return 0.7;

  return 0.5;
}

/**
 * How far the scan actually got, as a 0..1 multiplier - or 0 for "reject".
 *
 * This is a GATE, never a multiplier on top of name similarity. `rate`
 * measures how well the *scrape* went, not how much the account looks like
 * the person. Multiplying the two made a real X profile (rate 50%) score
 * identically to an X login wall (also rate 50%), so nothing could tell
 * them apart. Wall pages are now removed earlier, by title.
 */
function scanQuality(detection) {
  const rate = parseFloat(String(detection?.rate || '0').replace('%', ''));
  const status = String(detection?.status || '').toLowerCase();

  if (status === 'bad') return 0;
  if (status === 'good' || rate >= 100) return 1;
  // 50% is the floor: it is what X reports for a genuine profile behind a
  // partial block, and we only get here once wall pages are gone.
  if (status === 'maybe' || rate >= 50) return 0.8;

  return 0;
}

// ---------------------------------------------------------------------------
// Social Analyzer CLI bridge
// ---------------------------------------------------------------------------

/**
 * Runs the Social Analyzer CLI and parses its JSON output:
 *   { detected: [...], unknown: [...], failed: [...] }
 *
 * Returns { ok, detected, unknown, failed } or { ok: false, error }.
 * Never throws - a missing install or a hung process must degrade, not
 * break the analysis. Swappable in tests via __setRunner.
 */
async function defaultRunner(usernames, sites) {
  const home = config.social.analyzerHome;
  const [cmd, ...baseArgs] = config.social.analyzerCommand.split(/\s+/);

  // Flags verified against social-analyzer v2.0.32 (app.js):
  //  - no --method: the default "all" is required; "find" silently drops
  //    detections whose scanner reports method "all" (e.g. GitHub, YouTube)
  //  - no --options: clean_up_item() deletes every field not named in
  //    --options - including the link and status we parse, and the status
  //    the --filter stage matches on
  //  - --profiles all: it defaults to "detected", and app.js deletes the
  //    unknown/failed arrays before printing. Without "all" a LinkedIn
  //    reCAPTCHA and an account that genuinely does not exist look
  //    identical - both are simply absent.
  //  - --filter all: it defaults to "good", and X only ever reports a real
  //    profile as "maybe".
  const args = [
    ...baseArgs,
    '--username',
    usernames.join(','),
    '--websites',
    sites,
    '--output',
    'json',
    '--profiles',
    'all',
    '--filter',
    'all'
  ];

  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const child = spawn(cmd, args, {
      cwd: home,
      shell: true,
      windowsHide: true
    });

    const timer = setTimeout(() => {
      child.kill();
      finish({
        ok: false,
        error: `timed out after ${config.social.analyzerTimeoutMs}ms`
      });
    }, config.social.analyzerTimeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      // Social Analyzer is chatty on stderr; keep it out of the way.
      const line = chunk.toString().trim();
      if (line) log.debug(`social-analyzer: ${line}`);
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      finish({ ok: false, error: error.message });
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      if (code !== 0) {
        finish({ ok: false, error: `exited with code ${code}` });
        return;
      }

      try {
        // The tool prints its log lines first and the JSON object last. A
        // run that detects nothing omits every key, so do not hunt for a
        // particular shape - parse whatever top-level object is there.
        const candidate = extractJsonObject(stdout);

        if (!candidate) {
          finish({
            ok: false,
            error: 'no JSON object in Social Analyzer output'
          });
          return;
        }

        const parsed = JSON.parse(candidate);
        finish({
          ok: true,
          detected: parsed.detected || [],
          unknown: parsed.unknown || [],
          failed: parsed.failed || []
        });
      } catch (error) {
        finish({ ok: false, error: `unparsable output: ${error.message}` });
      }
    });
  });
}

let runAnalyzerCommand = defaultRunner;

/** Test seam: swap the CLI runner for a stub. */
function __setRunner(fn) {
  runAnalyzerCommand = fn || defaultRunner;
}

/**
 * Ask Ollama to pick between multiple candidate accounts for one platform.
 * Falls back deterministically when the model is unavailable.
 */
async function disambiguate(fullName, platform, candidates) {
  // A Wikidata YouTube claim carries a channel ID instead of a handle, so
  // fall back to it when there is no username to print or match on.
  const label = (c) => c.username || c.channelId || '(unknown)';

  const listed = candidates
    .map((c) => `- @${label(c)}${c.title ? ` (page title: "${c.title}")` : ''}`)
    .join('\n');

  const prompt =
    `A person named "${fullName}" may have several ${platform} accounts. ` +
    `Which account most likely belongs to this person?\n${listed}\n\n` +
    `Answer as JSON: {"username": "<the best username>"}. If none clearly ` +
    `belong to them, answer {"username": null}.`;

  const result = await safeAskOllama(prompt);

  const picked =
    result.ok &&
    typeof result.data?.username === 'string' &&
    candidates.find(
      (c) => label(c).toLowerCase() === result.data.username.toLowerCase()
    );

  if (picked) return { picked, by: 'ollama' };

  // Fallback: highest confidence wins; search-sourced beats name-derived.
  const ranked = [...candidates].sort(
    (a, b) =>
      b.confidence - a.confidence ||
      (b.source === 'search') - (a.source === 'search')
  );

  return { picked: ranked[0], by: 'fallback' };
}

/**
 * Which platforms we could not check at all.
 *
 * Two guards, both needed:
 *  - every unresolved probe for that platform carried an anti-bot marker, AND
 *  - the platform produced NO successful detection for any username.
 *
 * The second one matters because "filtered" is ambiguous: the tool also
 * uses it for a handle that simply does not exist. Without the guard, a
 * platform that happily resolved @therock but drew a blank on
 * "dwaynejohnson" gets reported as blocked, which is a lie.
 */
function blockedPlatforms(unknownEntries, resolvedPlatforms = new Set()) {
  const stats = {};

  for (const entry of unknownEntries || []) {
    const parsed = parseProfileUrl(entry.link);
    if (!parsed) continue; // e.g. twittercommunity.com - not a platform we track

    stats[parsed.platform] ??= { total: 0, blocked: 0 };
    stats[parsed.platform].total += 1;
    if (isBlocked(entry)) stats[parsed.platform].blocked += 1;
  }

  return Object.entries(stats)
    .filter(
      ([platform, s]) =>
        s.total > 0 && s.blocked === s.total && !resolvedPlatforms.has(platform)
    )
    .map(([platform]) => platform)
    .sort();
}

/**
 * Discover social profiles for a person.
 *
 * @param {string} fullName - the canonical name to search for
 * @param {Array} searchResults - SerpAPI organic results ({title, link})
 * @param {Object} [options] - { wikidataId } - the Q-id identity resolution
 *   already found. Passing it is what enables source 0; it costs one cached
 *   Wikidata call and is the only source that reaches Instagram/TikTok/
 *   LinkedIn. Omit it and the pipeline behaves exactly as it did before.
 * @returns {Promise<{available: boolean, profiles: Object, error: string|null}>}
 *   profiles: { platform: { username, confidence, source, sources } }
 *
 * `diagnostics` reports what the instrument saw, so a caller can tell the
 * difference between "this person has no discoverable social presence" and
 * "we were blocked and could not look". Reporting the second as the first
 * silently scores a blocked platform as zero.
 */
async function findSocialProfiles(fullName, searchResults = [], options = {}) {
  if (!config.social.enabled) {
    return unavailable('social signal disabled (SOCIAL_ENABLED=false)');
  }

  const key = `socialprofiles:${nameKey(fullName)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const searchHandles = extractHandlesFromSearch(searchResults);
  const variants = nameVariants(fullName);

  // Candidates: search-extracted handles first (they are real evidence),
  // then name-derived variants for the CLI to verify.
  const searchUsernames = Object.values(searchHandles)
    .flat()
    .map((c) => c.username);
  const cliUsernames = [...new Set([...searchUsernames, ...variants])].slice(
    0,
    config.social.maxCandidates
  );

  // 0. Wikidata, when the caller passed a Q-id.
  //
  // One entity, one request, cached. It runs before everything else because
  // its answers make the rest unnecessary: where Wikidata names an account,
  // that account is the answer and the other sources are not asked to
  // second-guess it on that platform.
  const wikidataId = options.wikidataId || null;
  let wikidataInfo = null;
  const wikidataPlatforms = new Set();

  const candidates = {}; // platform -> [{username, confidence, source, sources, title}]
  const diagnostics = {
    wallPagesRejected: 0,
    unknown: 0,
    failed: 0,
    blockedPlatforms: [],
    wikidata: {
      id: wikidataId,
      requested: Boolean(wikidataId) && config.social.wikidataEnabled,
      platforms: [],
      // Surfaced, not acted on: a 2026 account found for someone who died
      // in 1955 is a tribute page. Worth seeing before trusting a score.
      deceased: false
    }
  };

  const addCandidate = (platform, candidate) => {
    candidates[platform] ??= [];
    const existing = candidates[platform].find(
      (c) => c.username === candidate.username
    );

    if (!existing) {
      candidates[platform].push({ ...candidate, sources: [candidate.source] });
      return;
    }

    if (!existing.sources.includes(candidate.source)) {
      existing.sources.push(candidate.source);
      existing.confidence = clamp01(existing.confidence + CORROBORATION_BONUS);
    }

    // Report the strongest source that vouched for the handle.
    if (SOURCE_RANK[candidate.source] > SOURCE_RANK[existing.source]) {
      existing.source = candidate.source;
    }

    // A channel ID is strictly better than nothing: Wikidata stores one for
    // YouTube while the CLI only ever finds the handle.
    if (!existing.channelId && candidate.channelId) {
      existing.channelId = candidate.channelId;
    }
  };

  if (wikidataId && config.social.wikidataEnabled) {
    const byId = await fetchSocialHandles([wikidataId]);
    wikidataInfo = byId.get(wikidataId) || null;
  }

  if (wikidataInfo) {
    for (const [platform, handles] of Object.entries(wikidataInfo.handles)) {
      wikidataPlatforms.add(platform);

      for (const handle of handles) {
        addCandidate(platform, {
          username: handle.username,
          channelId: handle.channelId,
          confidence: WIKIDATA_CONFIDENCE,
          source: 'wikidata',
          title: ''
        });
      }
    }

    diagnostics.wikidata.platforms = [...wikidataPlatforms].sort();
    diagnostics.wikidata.deceased = Boolean(wikidataInfo.deceased);

    if (wikidataPlatforms.size > 0) {
      log.debug(
        `Wikidata ${wikidataId}: ${[...wikidataPlatforms].join(', ')}` +
          ` asserted for "${fullName}"`
      );
    }
  }

  const hasWikidataEvidence = wikidataPlatforms.size > 0;

  // Did anything actually get measured? Without the CLI, without Wikidata
  // and without search handles we verified nothing - reporting "no social
  // presence" would be a claim we cannot back up.
  const hasSearchEvidence = Object.keys(searchHandles).length > 0;

  if (
    !hasSearchEvidence &&
    !hasWikidataEvidence &&
    !config.social.analyzerHome
  ) {
    return unavailable(
      'nothing to measure: Social Analyzer is not installed ' +
        '(SOCIAL_ANALYZER_HOME unset), Wikidata asserted no accounts and ' +
        'the search results carried no social profile links'
    );
  }

  // 1. CLI verification, when installed.
  let cliRan = false;
  let cliError = null;

  if (config.social.analyzerHome && cliUsernames.length > 0) {
    const result = await runAnalyzerCommand(
      cliUsernames,
      config.social.analyzerSites
    );

    if (result.ok) {
      cliRan = true;

      for (const detection of result.detected) {
        // Login walls are reported as detections but describe the platform's
        // front door, not the account. Drop them before anything else -
        // otherwise a fix to the URL parser would immediately start
        // admitting every Instagram wall page as a real profile.
        if (isWallPage(detection)) {
          diagnostics.wallPagesRejected += 1;
          continue;
        }

        const parsed = parseProfileUrl(detection.link);
        if (!parsed) continue;

        // Wikidata already named this person's account here. A scraped page
        // may confirm that exact handle, but it is not allowed to
        // contradict a sourced assertion.
        if (
          wikidataPlatforms.has(parsed.platform) &&
          !candidates[parsed.platform]?.some(
            (c) => c.username === parsed.username
          )
        ) {
          continue;
        }

        const quality = scanQuality(detection);
        if (quality === 0) continue;

        const confidence = clamp01(
          quality * nameAffinity(parsed.username, detection.title, fullName)
        );

        addCandidate(parsed.platform, {
          username: parsed.username,
          confidence,
          source: 'analyzer',
          title: detection.title || ''
        });
      }

      diagnostics.unknown = (result.unknown || []).length;
      diagnostics.failed = (result.failed || []).length;
      diagnostics.blockedPlatforms = blockedPlatforms(
        result.unknown,
        new Set(Object.keys(candidates))
      );

      if (diagnostics.blockedPlatforms.length > 0) {
        log.warn(
          `social discovery blocked by ${diagnostics.blockedPlatforms.join(
            ', '
          )} for "${fullName}" - those platforms could not be checked`
        );
      }
    } else {
      cliError = result.error;
      log.warn(`Social Analyzer failed: ${result.error}`);
    }
  }

  // CLI configured but broken, and nothing else to fall back on:
  // the signal did not answer.
  if (!cliRan && !hasSearchEvidence && !hasWikidataEvidence) {
    return unavailable(
      `Social Analyzer failed, Wikidata asserted nothing and the search ` +
        `results carried no social profile links: ${cliError || 'not configured'}`
    );
  }

  // 2. Search-extracted handles. These stand on their own even without the
  //    CLI: they ranked for a query on the person's full name. But when the
  //    CLI already verified an account on a platform, unconfirmed search
  //    hits for that platform add nothing.
  for (const [platform, handles] of Object.entries(searchHandles)) {
    const verified = candidates[platform] || [];
    const cliSpokeOnPlatform = cliRan && verified.length > 0;
    // Wikidata named an account here, so a search hit only matters if it
    // names the same one - it corroborates, it does not get a vote.
    const wikidataNamed = wikidataPlatforms.has(platform);

    for (const handle of handles) {
      const corroborates = verified.some((c) => c.username === handle.username);

      if ((cliSpokeOnPlatform || wikidataNamed) && !corroborates) continue;

      addCandidate(platform, {
        username: handle.username,
        confidence: SEARCH_HANDLE_CONFIDENCE,
        source: 'search',
        title: handle.title
      });
    }
  }

  // 3. Resolve multiple candidates per platform.
  const profiles = {};

  for (const [platform, platformCandidates] of Object.entries(candidates)) {
    const aboveThreshold = platformCandidates.filter(
      (c) => c.confidence >= config.social.minConfidence
    );

    if (aboveThreshold.length === 0) continue;

    let winner;

    if (aboveThreshold.length === 1) {
      winner = aboveThreshold[0];
    } else {
      // Multiple plausible accounts - this is the one case where the
      // local model gets a vote.
      const { picked, by } = await disambiguate(
        fullName,
        platform,
        aboveThreshold
      );
      winner = picked;
      log.debug(
        `social ${platform} for "${fullName}": ` +
          `@${winner.username || winner.channelId} (${by})`
      );
    }

    profiles[platform] = {
      username: winner.username ?? null,
      confidence: Number(winner.confidence.toFixed(2)),
      source: winner.source,
      sources: winner.sources
    };

    // Only ever set for a Wikidata YouTube claim: P2397 stores a channel
    // ID rather than a handle, and SocialCrawl can measure it as-is.
    if (winner.channelId) profiles[platform].channelId = winner.channelId;
  }

  const output = {
    available: true,
    profiles,
    candidatesConsidered: cliUsernames.length,
    analyzerUsed: cliRan,
    diagnostics,
    error: null
  };

  cache.set(key, output);
  return output;
}

function unavailable(error) {
  return {
    available: false,
    profiles: {},
    candidatesConsidered: 0,
    analyzerUsed: false,
    diagnostics: {
      wallPagesRejected: 0,
      unknown: 0,
      failed: 0,
      blockedPlatforms: [],
      wikidata: { id: null, requested: false, platforms: [], deceased: false }
    },
    error
  };
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/**
 * Pull the first complete top-level {...} out of the tool's stdout.
 *
 * The output is "[Setting] ...\n[init] ...\n{...json...}". The old approach
 * looked for the last "\n{", which silently breaks whenever the JSON is not
 * preceded by a newline - and it did, intermittently, on Windows. Brace
 * matching is deterministic; string contents are skipped so scraped page
 * text full of braces cannot confuse it.
 */
function extractJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const char = text[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (inString) {
      if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }

  // Unbalanced: the process was killed mid-write or the output is truncated.
  return null;
}

module.exports = {
  findSocialProfiles,
  extractHandlesFromSearch,
  nameVariants,
  nameAffinity,
  parseProfileUrl,
  isWallPage,
  blockedPlatforms,
  extractJsonObject,
  __setRunner
};
