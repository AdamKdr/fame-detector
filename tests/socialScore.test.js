/**
 * Tests for src/scoring/socialScore.js.
 *
 * Pure functions - no network, no mocks.
 *
 * The curve is log-scaled rather than tiered, so these tests assert shape
 * (zero at zero, monotonic, capped, no cliffs) rather than exact band
 * boundaries. That is deliberate: it lets the ceiling be retuned without
 * rewriting the suite, while still catching an inverted or dead curve.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateSocialScore,
  instagramPoints,
  platformPoints,
  rawMaximum,
  FAME_ALLOCATION
} = require('../src/scoring/socialScore');

test('instagram points are zero at zero and increase monotonically', () => {
  assert.equal(instagramPoints(0), 0);
  assert.equal(instagramPoints(null), 0);
  assert.equal(instagramPoints(undefined), 0);

  const ladder = [
    1_000, 100_000, 250_000, 1_000_000, 10_000_000, 100_000_000, 500_000_000
  ];

  for (let i = 1; i < ladder.length; i += 1) {
    assert.ok(
      instagramPoints(ladder[i]) > instagramPoints(ladder[i - 1]),
      `${ladder[i]} must outscore ${ladder[i - 1]}`
    );
  }
});

test('instagram points have no cliff at the old tier boundaries', () => {
  // The old step tiers jumped a whole band here (5 -> 10 points). A smooth
  // curve must treat neighbouring follower counts almost identically.
  const below = instagramPoints(999_999);
  const above = instagramPoints(1_000_001);

  assert.ok(Math.abs(above - below) <= 1, 'no cliff at 1M');
});

test('instagram points cap at the component maximum', () => {
  assert.equal(instagramPoints(999_999_999), 30);
  assert.equal(
    instagramPoints(50_000_000_000),
    30,
    'far past the ceiling still caps'
  );
});

test('scaled platform points are monotonic and capped', () => {
  assert.equal(platformPoints(0), 0);
  assert.equal(platformPoints(100_000_000), 12);
  assert.equal(platformPoints(2_000_000_000), 12, 'caps at max');
  assert.ok(platformPoints(1_000) < platformPoints(1_000_000));
});

test('likes act as an engagement proxy when followers are hidden', () => {
  assert.equal(
    platformPoints(0, 1_200_000_000),
    12,
    '1.2B likes max out the platform component'
  );
  assert.ok(
    platformPoints(0, 50_000_000) > 0,
    'likes-only accounts still score'
  );
});

test('unavailable metrics produce an unavailable, zero-point score', () => {
  const result = calculateSocialScore({ available: false, error: 'no key' });

  assert.equal(result.available, false);
  assert.equal(result.points, 0);
  assert.equal(result.max, FAME_ALLOCATION);
  assert.match(result.error, /no key/);
});

test('discovery that found no profiles is a legitimate zero', () => {
  const result = calculateSocialScore({ available: true, platforms: {} });

  assert.equal(result.available, true);
  assert.equal(result.points, 0);
});

function metrics(overrides = {}) {
  return {
    available: true,
    platforms: {
      instagram: { available: true, followers: 0, verified: false },
      tiktok: { available: true, followers: 0, likes: null },
      youtube: { available: true, followers: 0 }
    },
    ...overrides
  };
}

test('the Dwayne Johnson example still scores near the allocation', () => {
  const result = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 396_000_000, verified: true },
        tiktok: {
          available: true,
          followers: 85_000_000,
          likes: 1_200_000_000
        },
        youtube: { available: true, followers: 12_500_000 }
      }
    })
  );

  // Raw: 29 (IG, log-scaled) + 6 (breadth, capped) + 5 (verified) = 40/41.
  assert.equal(result.raw, 40);
  assert.equal(result.points, 34);
  assert.equal(result.breakdown.instagram.points, 29);
  assert.equal(result.breakdown.verification.points, 5);
});

test('verification on any platform earns the bonus', () => {
  const verifiedOnTikTok = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 500_000, verified: false },
        tiktok: { available: true, followers: 2_000_000, verified: true }
      }
    })
  );

  assert.equal(verifiedOnTikTok.breakdown.verification.points, 5);
});

test('a mid-size unverified presence scores proportionally', () => {
  const result = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 250_000, verified: false },
        tiktok: { available: false },
        youtube: { available: false }
      }
    })
  );

  // Raw: 18 (IG 250k, log-scaled). No verification, no breadth.
  assert.equal(result.raw, 18);
  assert.equal(result.points, Math.round((18 / rawMaximum()) * 35));
  assert.deepEqual(result.measured, ['instagram']);
});

test('the strongest platform drives the score, not the sum', () => {
  // Regression guard for the structural change: under the old model every
  // platform was summed against a 50-point raw maximum, which capped a
  // single platform at 30/50 - being enormous on Instagram alone could never
  // exceed 60% of the signal.
  const oneHugePlatform = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 400_000_000, verified: true },
        tiktok: { available: false },
        youtube: { available: false }
      }
    })
  );

  // 29 (IG) + 0 (breadth) + 5 (verified) = 34/41 = 83% of the allocation.
  assert.equal(oneHugePlatform.raw, 34);
  assert.equal(oneHugePlatform.points, 29);
  assert.ok(
    oneHugePlatform.points / FAME_ALLOCATION > 0.8,
    'one huge platform must be able to carry the social signal'
  );
});

test('secondary platforms add breadth only up to the cap', () => {
  const many = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 300_000_000, verified: true },
        tiktok: { available: true, followers: 90_000_000 },
        youtube: { available: true, followers: 90_000_000 }
      }
    })
  );

  assert.equal(many.breakdown.breadth.points, 6, 'breadth is capped');
  assert.equal(
    many.raw,
    many.breakdown.strongest.points + 6 + 5,
    'raw is strongest + capped breadth + verification'
  );
});

test('points never exceed the fame allocation', () => {
  const result = calculateSocialScore(
    metrics({
      platforms: {
        instagram: { available: true, followers: 999_999_999, verified: true },
        tiktok: {
          available: true,
          followers: 999_999_999,
          likes: 9_999_999_999
        },
        youtube: { available: true, followers: 999_999_999 }
      }
    })
  );

  assert.equal(result.raw, rawMaximum());
  assert.equal(result.points, 35);
});
