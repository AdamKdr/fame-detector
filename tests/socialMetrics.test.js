/**
 * Tests for services/socialMetrics.js (SocialCrawl client).
 *
 * SocialCrawl bills ~1 credit per profile, so the caching test at the
 * bottom is a budget concern, like the SerpAPI one.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const config = require('../src/config');
const {
  getSocialMetrics,
  requestFor,
  isSocialCrawlExhausted,
  primeCreditState,
  checkCreditBalance,
  markCreditsExhausted,
  resetCreditState,
  setCreditRecheckMs
} = require('../services/socialMetrics');

const SC = 'https://api.socialcrawl.test';

function profilesResult(profiles, overrides = {}) {
  return {
    available: true,
    profiles,
    candidatesConsidered: Object.keys(profiles).length,
    analyzerUsed: false,
    error: null,
    ...overrides
  };
}

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();

  // The "account is empty" flag is process-wide, so a 402 in one test would
  // suppress the requests every later test is trying to make.
  resetCreditState();

  config.social.enabled = true;
  config.social.socialcrawlBaseUrl = SC;
  config.social.socialcrawlApiKey = 'sc_test_key';
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();

  config.social.enabled = false;
  config.social.socialcrawlApiKey = '';
});

function envelope(author = {}, engagement = {}) {
  return {
    success: true,
    platform: 'instagram',
    endpoint: '/v1/instagram/profile',
    data: { author, engagement },
    credits_used: 1,
    credits_remaining: 99
  };
}

test('the unified envelope is parsed into the metrics shape', async () => {
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(
      200,
      envelope({ username: 'therock', followers: 396000000, verified: true })
    );

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.available, true);
  assert.equal(result.platforms.instagram.available, true);
  assert.equal(result.platforms.instagram.followers, 396000000);
  assert.equal(result.platforms.instagram.verified, true);
});

test('lifetime likes are surfaced for TikTok', async () => {
  nock(SC)
    .get('/v1/tiktok/profile')
    .query({ handle: 'therock' })
    .reply(
      200,
      envelope(
        { username: 'therock', followers: 85000000, likes_count: 1200000000 },
        {}
      )
    );

  const result = await getSocialMetrics(
    profilesResult({ tiktok: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.platforms.tiktok.followers, 85000000);
  assert.equal(result.platforms.tiktok.likes, 1200000000);
});

test('engagement.likes still works as a fallback', async () => {
  nock(SC)
    .get('/v1/tiktok/profile')
    .query({ handle: 'someone' })
    .reply(200, envelope({}, { likes: 5000 }));

  const result = await getSocialMetrics(
    profilesResult({ tiktok: { username: 'someone', confidence: 0.9 } })
  );

  assert.equal(result.platforms.tiktok.likes, 5000);
});

test('a missing API key makes the whole signal unavailable', async () => {
  config.social.socialcrawlApiKey = '';

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.available, false);
  assert.match(result.error, /SOCIALCRAWL_API_KEY/);
});

test('a 404 handle marks that platform unavailable without failing the batch', async () => {
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'ghost' })
    .reply(404, {});

  nock(SC)
    .get('/v1/tiktok/profile')
    .query({ handle: 'therock' })
    .reply(200, envelope({ username: 'therock', followers: 100 }));

  const result = await getSocialMetrics(
    profilesResult({
      instagram: { username: 'ghost', confidence: 0.9 },
      tiktok: { username: 'therock', confidence: 0.9 }
    })
  );

  assert.equal(result.available, true, 'the platform that answered counts');
  assert.equal(result.platforms.instagram.available, false);
  assert.match(result.platforms.instagram.error, /not found/);
  assert.equal(result.platforms.tiktok.available, true);
});

test('every platform failing means the signal is unavailable', async () => {
  // 503 is retryable - three attempts per the retry policy.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .times(3)
    .reply(503, {});

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.available, false);
  // A retryable outage is not a billing state.
  assert.equal(result.outOfCredits, false);
});

test('an exhausted account is flagged as out of credits', async () => {
  // Verified against the live API on 2026-09-05: this is exactly what a
  // zero-credit account answers. 402 is not in RETRYABLE_STATUS, so one try.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(402, {
      error:
        'Your account has 0 credits remaining. ' +
        'This endpoint requires 1 credits.'
    });

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.available, false);
  assert.equal(result.outOfCredits, true);
});

test('a bare 402 counts as exhaustion even with an unhelpful message', async () => {
  // Deliberately no credit wording in the body. This isolates the status
  // check: the first test above passes even if the status branch is broken,
  // because the message fallback catches it. Without this, a regression in
  // the 402 branch would sit behind the fallback and go unnoticed.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(402, { error: 'Payment Required' });

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.outOfCredits, true);
});

test('a non-402 failure with credit wording is still caught', async () => {
  // The other direction: a provider that reports exhaustion under a different
  // status. 403 is not retryable, so one attempt.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(403, { error: 'insufficient credits' });

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(result.outOfCredits, true);
});

test('a partial measurement is not reported as a credit failure', async () => {
  // TikTok is refused for credits, Instagram answers. The social lane still
  // holds real data, so this must score normally and stay silent.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(200, envelope({ username: 'therock', followers: 396000000 }));

  nock(SC)
    .get('/v1/tiktok/profile')
    .query({ handle: 'therock' })
    .reply(402, { error: 'Your account has 0 credits remaining.' });

  const result = await getSocialMetrics(
    profilesResult({
      instagram: { username: 'therock', confidence: 0.9 },
      tiktok: { username: 'therock', confidence: 0.7 }
    })
  );

  assert.equal(result.available, true);
  assert.equal(result.outOfCredits, false);
});

test('once the account is empty, later names spend no requests on it', async () => {
  // The first row discovers the hard way.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(402, { error: 'Your account has 0 credits remaining.' });

  const first = await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );

  assert.equal(first.outOfCredits, true);

  // Every row after it is spared the attempt. That is the entire point: on a
  // 200-name sheet, rows 2..200 must not repeat a call that already failed.
  // An interceptor still pending at the end proves it was never attempted.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'second' })
    .reply(200, envelope({ username: 'second', followers: 1000 }));

  const second = await getSocialMetrics(
    profilesResult({ instagram: { username: 'second', confidence: 0.9 } })
  );

  assert.equal(second.available, false);
  assert.equal(second.outOfCredits, true, 'still reported as a credit failure');
  assert.equal(
    nock.pendingMocks().length,
    1,
    'the second request must never have been attempted'
  );
});

test('a remembered exhaustion expires, so a topped-up account recovers', async () => {
  // Without an expiry, paying for credits would leave the signal dark until
  // the process restarted - indistinguishable from a bug in the scorer.
  // -1, not 0: the window has to be smaller than the gap between two calls,
  // and both of these land inside the same millisecond.
  setCreditRecheckMs(-1);

  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(402, { error: 'Your account has 0 credits remaining.' });

  const first = await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );
  assert.equal(first.outOfCredits, true);

  // Same account, now funded: the request answers normally again.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'second' })
    .reply(200, envelope({ username: 'second', followers: 1000 }));

  const second = await getSocialMetrics(
    profilesResult({ instagram: { username: 'second', confidence: 0.9 } })
  );

  assert.equal(second.available, true, 'a funded account is used again');
  assert.equal(second.outOfCredits, false);
});

test('the remembered state can be cleared', async () => {
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(402, { error: 'Your account has 0 credits remaining.' });

  await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );

  assert.equal(isSocialCrawlExhausted(), true);

  resetCreditState();
  assert.equal(isSocialCrawlExhausted(), false);
});

// ---------------------------------------------------------------------------
// Reading the balance up front.
//
// Inferring exhaustion from a 402 works, but it is a per-name inference about
// an account-level fact, and it has two holes that were both measured against
// a genuinely empty account on 2026-09-05: the first name pays ~45 s for
// profile discovery before finding out, and a name whose discovery times out
// never reaches SocialCrawl at all, so it is never counted in the alert.
// ---------------------------------------------------------------------------

/** The real envelope shape, verified live: the balance is data.balance. */
function balanceEnvelope(balance) {
  return {
    success: true,
    platform: 'meta',
    endpoint: '/v1/credits/balance',
    data: { balance, recent_deductions: 0 },
    credits_used: 0,
    credits_remaining: balance,
    request_id: 'req_test',
    cached: false
  };
}

test('an empty account is known before the first name is measured', async () => {
  nock(SC).get('/v1/credits/balance').reply(200, balanceEnvelope(0));

  assert.equal(await primeCreditState(), 0);
  assert.equal(isSocialCrawlExhausted(), true);

  // And the first name never pays for a measurement that cannot succeed.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(200, envelope({ username: 'first', followers: 1000 }));

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );

  assert.equal(result.outOfCredits, true);
  assert.equal(
    nock.pendingMocks().length,
    1,
    'no profile request may be attempted on an account known to be empty'
  );
});

test('a funded account is left alone', async () => {
  nock(SC).get('/v1/credits/balance').reply(200, balanceEnvelope(4999));

  assert.equal(await primeCreditState(), 4999);
  assert.equal(isSocialCrawlExhausted(), false);

  // A balance check must never suppress a working signal.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(200, envelope({ username: 'first', followers: 1000 }));

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );

  assert.equal(result.available, true);
  assert.equal(result.outOfCredits, false);
});

test('an unreadable balance leaves the credit state alone', async () => {
  // "Unknown" must not be treated as "empty". If a flaky balance endpoint
  // could mark the account exhausted, a transient blip would silently remove
  // 35 of the 100 points from every row in a run.
  nock(SC).get('/v1/credits/balance').reply(500, { error: 'upstream error' });

  assert.equal(await primeCreditState(), null);
  assert.equal(isSocialCrawlExhausted(), false);

  // So the real attempt still happens, and the 402 inference still applies.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'first' })
    .reply(200, envelope({ username: 'first', followers: 1000 }));

  const result = await getSocialMetrics(
    profilesResult({ instagram: { username: 'first', confidence: 0.9 } })
  );

  assert.equal(
    result.available,
    true,
    'an unknown balance must not disable social'
  );
});

test('a funded balance clears a remembered exhaustion immediately', async () => {
  // Buying credits should not require a restart, or a 15-minute wait, to take
  // effect once the run itself has re-checked the account.
  markCreditsExhausted();
  assert.equal(isSocialCrawlExhausted(), true);

  nock(SC).get('/v1/credits/balance').reply(200, balanceEnvelope(500));

  await primeCreditState();

  assert.equal(isSocialCrawlExhausted(), false);
});

test('the balance is read once per process, not once per concurrent caller', async () => {
  // A batch fans out across names. Without sharing, every name in the first
  // concurrency window would issue its own balance request.
  nock(SC).get('/v1/credits/balance').reply(200, balanceEnvelope(4999));

  const results = await Promise.all([
    checkCreditBalance(),
    checkCreditBalance(),
    checkCreditBalance()
  ]);

  assert.deepEqual(results, [4999, 4999, 4999]);

  // One interceptor, fully consumed - had the calls not been shared, the
  // second and third would have failed on an empty interceptor list.
  assert.equal(nock.pendingMocks().length, 0);
  assert.equal(nock.isDone(), true);
});

test('discovery with no profiles is a legitimate empty measurement', async () => {
  const result = await getSocialMetrics(profilesResult({}));

  assert.equal(result.available, true);
  assert.deepEqual(result.platforms, {});
});

test('unavailable discovery propagates as unavailable', async () => {
  const result = await getSocialMetrics({
    available: false,
    profiles: {},
    error: 'nothing to measure'
  });

  assert.equal(result.available, false);
});

test('metrics are cached per platform to protect credits', async () => {
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'therock' })
    .reply(200, envelope({ username: 'therock', followers: 100 }));

  await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  // No second interceptor - a second call must come from the cache.
  const second = await getSocialMetrics(
    profilesResult({ instagram: { username: 'therock', confidence: 0.9 } })
  );

  assert.equal(second.available, true);
  assert.equal(second.platforms.instagram.followers, 100);
});

test('YouTube is measured on the channel endpoint', async () => {
  // Regression guard: the code used /v1/youtube/profile, which does not
  // exist. It answered 404 "Unknown endpoint", so every discovered YouTube
  // channel scored 0 while looking like "not found".
  nock(SC)
    .get('/v1/youtube/channel')
    .query({ handle: 'MrBeast' })
    .reply(
      200,
      envelope({ username: '@mrbeast', followers: 515000000, verified: true })
    );

  const result = await getSocialMetrics(
    profilesResult({ youtube: { username: 'MrBeast', confidence: 0.95 } })
  );

  assert.equal(result.available, true);
  assert.equal(result.platforms.youtube.available, true);
  assert.equal(result.platforms.youtube.followers, 515000000);
  // The API returns "@mrbeast" with the sigil; keep the shape uniform.
  assert.equal(result.platforms.youtube.username, 'mrbeast');
});

test('a Wikidata channel ID is passed straight through', async () => {
  // P2397 stores a channel ID, not a handle. Sending it as `handle` would
  // 404; the channel endpoint takes channelId directly.
  nock(SC)
    .get('/v1/youtube/channel')
    .query({ channelId: 'UCX6OQ3DkcsbYNE6H8uQQuVA' })
    .reply(200, envelope({ username: '@mrbeast', followers: 515000000 }));

  const result = await getSocialMetrics(
    profilesResult({
      youtube: {
        username: null,
        channelId: 'UCX6OQ3DkcsbYNE6H8uQQuVA',
        confidence: 0.95
      }
    })
  );

  assert.equal(result.platforms.youtube.followers, 515000000);
});

test('LinkedIn is queried by URL, not by handle', async () => {
  // /v1/linkedin/profile rejects `handle` outright with
  // 400 "Unknown query parameter". Wikidata's P6634 stores the slug, so the
  // canonical URL is built from it.
  nock(SC)
    .get('/v1/linkedin/profile')
    .query({ url: 'https://www.linkedin.com/in/barackobama' })
    .reply(200, envelope({ username: 'barackobama', followers: 12000000 }));

  const result = await getSocialMetrics(
    profilesResult({ linkedin: { username: 'barackobama', confidence: 0.95 } })
  );

  assert.equal(result.platforms.linkedin.followers, 12000000);
});

test('a profile with nothing to query is reported, never requested', async () => {
  assert.deepEqual(requestFor('youtube', { username: null }), null);
  assert.deepEqual(requestFor('linkedin', { username: '' }), null);
});

test('transient failures are not cached, 404s are', async () => {
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'flaky' })
    .times(3)
    .reply(503, {});

  const first = await getSocialMetrics(
    profilesResult({ instagram: { username: 'flaky', confidence: 0.9 } })
  );
  assert.equal(first.available, false);

  // Now it works - the failure must not have been cached.
  nock(SC)
    .get('/v1/instagram/profile')
    .query({ handle: 'flaky' })
    .reply(200, envelope({ username: 'flaky', followers: 5 }));

  const second = await getSocialMetrics(
    profilesResult({ instagram: { username: 'flaky', confidence: 0.9 } })
  );
  assert.equal(second.platforms.instagram.followers, 5);
});
