/**
 * Tests for the social rescue path in api/server.js.
 *
 * This branch decides whether someone with no encyclopedic footprint - no
 * Wikidata person, no Wikipedia article, no Knowledge Graph panel - can still
 * be recognised as a public figure on social media alone. It is the fix for
 * names like Achraf Sabiri, reported not_found despite a large following, and
 * until now it had no automated coverage at all.
 *
 * Reaching it through analyzePerson() would mean stubbing every upstream
 * service at once, so it is exported for direct testing and only the two
 * services it calls are stubbed. Those stubs are installed BEFORE api/server.js
 * is required: it destructures them at load time, so patching afterwards would
 * have no effect.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');

const config = require('../src/config');
const socialAnalyzer = require('../services/socialAnalyzer');
const socialMetrics = require('../services/socialMetrics');
const {
  markCreditsExhausted,
  resetCreditState
} = require('../services/socialMetrics');

// What each stub returns on the next call. Reassigned per test.
let nextProfiles = null;
let nextMetrics = null;
let profilesArgs = null;
// Counted, because one test has to prove discovery was never called.
let profilesCalls = 0;

socialAnalyzer.findSocialProfiles = async (...args) => {
  profilesArgs = args;
  profilesCalls += 1;
  return nextProfiles;
};
socialMetrics.getSocialMetrics = async () => nextMetrics;

const { rescueViaSocialMedia } = require('../api/server');

// setup.js disables the social signal for the rest of the suite. This file is
// about the social signal, so turn it back on.
config.social.enabled = true;

const availableProfiles = () => ({ available: true, platforms: {} });

const metricsWith = (platforms) => ({ available: true, platforms });

const platform = (followers, verified = false) => ({
  available: true,
  followers,
  verified
});

const rescue = (name = 'Achraf Sabiri', search = { results: [] }) =>
  rescueViaSocialMedia(name, search);

test('returns null when the social signal is switched off', async () => {
  config.social.enabled = false;
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({ instagram: platform(5_000_000, true) });

  try {
    assert.equal(await rescue(), null);
  } finally {
    config.social.enabled = true;
  }
});

test('returns null when no profiles were discovered', async () => {
  nextProfiles = null;
  nextMetrics = metricsWith({ instagram: platform(5_000_000, true) });

  assert.equal(await rescue(), null);
});

test('returns null when profiles exist but are not usable', async () => {
  nextProfiles = { available: false, platforms: {} };
  nextMetrics = metricsWith({ instagram: platform(5_000_000, true) });

  assert.equal(await rescue(), null);
});

test('reports no rescue when metrics could not be measured', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = { available: false, platforms: {} };

  // No longer a bare null. The caller has to know *why* the rescue did not
  // happen: "out of credits" and "nothing found" must not produce the same
  // "not found" answer, or a billing state gets read as a verdict.
  assert.deepEqual(await rescue(), { outOfCredits: false });
});

test('an already-exhausted account skips discovery altogether', async () => {
  // Measured on a live run: findSocialProfiles() spends ~45 s inside Social
  // Analyzer for every name the encyclopedic gate rejects, and its only
  // purpose on this path is to feed getSocialMetrics() - which cannot answer
  // anything without credits. Running it anyway is ~50 minutes of nothing on
  // a 200-row sheet.
  markCreditsExhausted();
  profilesCalls = 0;
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({ instagram: platform(5_000_000, true) });

  try {
    assert.deepEqual(await rescue(), { outOfCredits: true });

    // The point of the whole change, and the only assertion that proves it:
    // not "it was fast", but "it never ran".
    assert.equal(profilesCalls, 0, 'discovery must not be called at all');
  } finally {
    resetCreditState();
  }
});

test('flags an exhausted SocialCrawl account when the rescue was impossible', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = { available: false, platforms: {}, outOfCredits: true };

  // The Sabiri case against a zero-credit account: the rescue cannot run, so
  // the name comes back not_found. The flag is what stops that from reading
  // as a judgement on the person.
  assert.deepEqual(await rescue(), { outOfCredits: true });
});

test('returns null when no platform was actually measured', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({
    instagram: { available: false, followers: null, verified: false },
    tiktok: { available: false, followers: null, verified: false }
  });

  assert.equal(await rescue(), null);
});

test('a verified account qualifies on its own, at any size', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({ instagram: platform(0, true) });

  const result = await rescue();

  assert.ok(result, 'a verified account must reopen the gate');
  assert.equal(result.identity.resolution, 'social');
});

test('reach alone qualifies once it meets the follower floor', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({
    instagram: platform(config.social.gateMinFollowers, false)
  });

  assert.ok(
    await rescue(),
    `${config.social.gateMinFollowers} followers is the floor and must qualify`
  );
});

test('reach just under the follower floor does not qualify', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({
    instagram: platform(config.social.gateMinFollowers - 1, false)
  });

  assert.equal(await rescue(), null);
});

test('the floor is tested against the best platform, not the total', async () => {
  // Three middling accounts must not add up to a pass. A namesake with a
  // handful of small profiles would otherwise clear the gate.
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({
    instagram: platform(10_000, false),
    tiktok: platform(10_000, false),
    youtube: platform(10_000, false)
  });

  assert.equal(
    await rescue(),
    null,
    '30,000 followers spread over three accounts must not qualify'
  );

  // ...but one platform over the floor among several small ones does.
  nextMetrics = metricsWith({
    instagram: platform(400_000, false),
    tiktok: platform(200, false),
    youtube: platform(50, false)
  });

  assert.ok(await rescue(), 'the strongest platform must carry the name');
});

test('the rescued identity has the shape the pipeline expects', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({ instagram: platform(250_000, false) });

  const result = await rescue('Achraf Sabiri');

  assert.equal(result.identity.status, 'identified');
  assert.equal(result.identity.canonicalName, 'Achraf Sabiri');
  assert.equal(result.identity.wikidataId, null);
  assert.equal(result.identity.resolution, 'social');
  assert.equal(result.identity.confidence, config.social.gateConfidence);
  assert.equal(result.identity.publicPresenceScore, 0);
  assert.deepEqual(result.identity.aliases, []);
  assert.match(result.identity.reason, /encyclopedic/i);

  // The caller reuses these for scoring, so they must be passed through
  // untouched rather than summarised.
  assert.equal(result.profiles, nextProfiles);
  assert.equal(result.metrics, nextMetrics);
});

test('the search results are forwarded as handle hints', async () => {
  nextProfiles = availableProfiles();
  nextMetrics = metricsWith({ instagram: platform(250_000, false) });

  const search = { results: [{ link: 'https://instagram.com/example' }] };
  await rescue('Achraf Sabiri', search);

  assert.equal(profilesArgs[0], 'Achraf Sabiri');
  assert.deepEqual(profilesArgs[1], search.results);
  assert.deepEqual(profilesArgs[2], { wikidataId: null });
});

test('the confidence it assigns can survive the ambiguity check', async () => {
  // analyzePerson rejects any identity below identityConfidenceThreshold
  // immediately after the rescue returns. If gateConfidence were retuned below
  // that line, every rescue would be silently discarded - restoring the exact
  // bug this path exists to fix, with nothing failing loudly.
  assert.ok(
    config.social.gateConfidence >= config.identityConfidenceThreshold,
    `gateConfidence ${config.social.gateConfidence} must be >= ` +
      `identityConfidenceThreshold ${config.identityConfidenceThreshold}`
  );
});
