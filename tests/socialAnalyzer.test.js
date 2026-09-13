/**
 * Tests for services/socialAnalyzer.js.
 *
 * The CLI bridge is swapped for a stub, so no Social Analyzer install is
 * needed and nothing is spawned. The Ollama path is exercised through its
 * real HTTP client (nock) by flipping the config snapshot the module reads
 * at call time.
 */
require('./setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const nock = require('nock');

const cache = require('../services/cache');
const config = require('../src/config');
const {
  findSocialProfiles,
  extractHandlesFromSearch,
  nameVariants,
  nameAffinity,
  parseProfileUrl,
  isWallPage,
  blockedPlatforms,
  extractJsonObject,
  __setRunner
} = require('../services/socialAnalyzer');

const OLLAMA = 'http://localhost:11434';
const WIKIDATA = 'https://www.wikidata.org';
const API_PATH = '/w/api.php';

function enableSocial() {
  config.social.enabled = true;
  config.social.analyzerHome = '';
  config.social.socialcrawlApiKey = '';
  config.social.minConfidence = 0.5;
  config.social.wikidataEnabled = true;
}

// Wikidata's social properties, as the discovery pipeline reads them.
const SOCIAL_PROP = {
  twitter: 'P2002',
  instagram: 'P2003',
  tiktok: 'P7085',
  linkedin: 'P6634',
  youtube: 'P2397'
};

/**
 * Build a wbgetentities body carrying social claims for one Q-id.
 * Keys are platform names (mapped through SOCIAL_PROP) or raw property ids.
 */
function wikidataBody(claims, qid = 'Q76') {
  const built = {};

  for (const [key, values] of Object.entries(claims)) {
    built[SOCIAL_PROP[key] || key] = values.map((value) => ({
      rank: 'normal',
      mainsnak: { snaktype: 'value', datavalue: { value } }
    }));
  }

  return { entities: { [qid]: { claims: built } } };
}

test.beforeEach(() => {
  nock.cleanAll();
  nock.disableNetConnect();
  cache.clear();
  enableSocial();
  __setRunner(null);
});

test.afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
  __setRunner(null);
  config.social.enabled = false;
  config.social.analyzerHome = '';
  config.social.minConfidence = 0.5;
});

// ---------------------------------------------------------------------------
// URL parsing
// ---------------------------------------------------------------------------

test('profile URLs are mapped to platform + username', () => {
  assert.deepEqual(parseProfileUrl('https://www.instagram.com/therock/'), {
    platform: 'instagram',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://tiktok.com/@therock'), {
    platform: 'tiktok',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://x.com/TheRock'), {
    platform: 'twitter',
    username: 'TheRock'
  });
  assert.deepEqual(parseProfileUrl('https://youtube.com/@therock'), {
    platform: 'youtube',
    username: 'therock'
  });
  assert.deepEqual(
    parseProfileUrl('https://linkedin.com/in/dwayne-johnson-123'),
    {
      platform: 'linkedin',
      username: 'dwayne-johnson-123'
    }
  );
});

test('post and search URLs are not mistaken for profiles', () => {
  assert.equal(parseProfileUrl('https://www.instagram.com/p/CxYz/'), null);
  assert.equal(parseProfileUrl('https://www.instagram.com/reel/abc/'), null);
  assert.equal(parseProfileUrl('https://tiktok.com/@user/video/123'), null);
  assert.equal(parseProfileUrl('https://x.com/user/status/123'), null);
  assert.equal(parseProfileUrl('https://youtube.com/watch?v=abc'), null);
  assert.equal(parseProfileUrl('https://example.com/therock'), null);
  assert.equal(parseProfileUrl('not a url'), null);
});

test('the URL shapes Social Analyzer actually emits are accepted', () => {
  // sites.json canonical URLs. Before this was fixed the parser rejected
  // both of these, which is why the CLI contributed nothing at all.
  assert.deepEqual(parseProfileUrl('https://mobile.twitter.com/therock'), {
    platform: 'twitter',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://youtube.com/c/therock/about'), {
    platform: 'youtube',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://www.youtube.com/@therock'), {
    platform: 'youtube',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://youtube.com/user/therock'), {
    platform: 'youtube',
    username: 'therock'
  });
  assert.deepEqual(parseProfileUrl('https://m.youtube.com/@therock/videos'), {
    platform: 'youtube',
    username: 'therock'
  });
});

test('the platform is resolved from the host, not from the path', () => {
  // Regression guard for the trap in fixing the above: strip "mobile." and
  // match one big regex per platform and the host leaks into the username.
  assert.equal(
    parseProfileUrl('https://mobile.twitter.com/therock').username,
    'therock',
    'the username must not be "twitter"'
  );
  assert.equal(
    parseProfileUrl('https://www.x.com/therock').username,
    'therock'
  );
});

test('lookalike hosts are not mistaken for the real platform', () => {
  // --websites is a substring match, so "twitter" also selects
  // twittercommunity.com. It must never yield a profile.
  assert.equal(parseProfileUrl('https://twittercommunity.com/u/therock'), null);
  assert.equal(parseProfileUrl('https://notinstagram.com/therock'), null);
  assert.equal(parseProfileUrl('https://youtube.com.evil.net/@therock'), null);
});

test('wall pages are recognised by title', () => {
  // Instagram answers every anonymous request with the same login wall and
  // Social Analyzer reports it as a detection at a flat 33.33%.
  assert.equal(isWallPage({ title: 'Instagram' }), true);
  assert.equal(isWallPage({ title: 'unavailable' }), true);
  assert.equal(isWallPage({ title: 'filtered' }), true);
  assert.equal(
    isWallPage({ title: 'Checking your browser - reCAPTCHA' }),
    true
  );

  assert.equal(isWallPage({ title: 'Dwayne Johnson (@TheRock) / X' }), false);
  assert.equal(isWallPage({ title: 'The Rock - YouTube' }), false);
  assert.equal(isWallPage({ title: '' }), false);
});

test('a platform is only reported blocked when nothing resolved on it', () => {
  const unknown = [
    {
      link: 'https://linkedin.com/in/therock/',
      title: 'Checking your browser'
    },
    { link: 'https://tiktok.com/@therock', title: 'unavailable' },
    // "filtered" is also what the tool says about a handle that simply does
    // not exist, so YouTube resolved @therock and must NOT be called blocked.
    { link: 'https://youtube.com/c/dwaynejohnson/about', title: 'filtered' }
  ];

  assert.deepEqual(blockedPlatforms(unknown, new Set()), [
    'linkedin',
    'tiktok',
    'youtube'
  ]);
  assert.deepEqual(
    blockedPlatforms(unknown, new Set(['youtube'])),
    ['linkedin', 'tiktok'],
    'a platform with a successful detection is never blocked'
  );
  assert.deepEqual(blockedPlatforms([], new Set()), []);
});

test('the JSON object is found even without a leading newline', () => {
  // The old lastIndexOf('\n{') heuristic failed intermittently on Windows.
  const withNewline =
    '[Setting] Username: x\n[init] Selected: 3\n{"detected":[]}';
  const withoutNewline = '[Setting] Username: x{"detected":[]}';
  const bracesInText =
    '[init] x\n{"detected":[{"title":"a{b}c","text":"{\\"k\\":1}"}]}';

  for (const input of [withNewline, withoutNewline, bracesInText]) {
    const found = extractJsonObject(input);
    assert.ok(found, `no object found in: ${input}`);
    assert.doesNotThrow(() => JSON.parse(found));
  }

  assert.equal(extractJsonObject('no json here at all'), null);
  assert.equal(extractJsonObject('{"unbalanced":'), null);
});

test('handles are extracted from SerpAPI organic results', () => {
  const found = extractHandlesFromSearch([
    {
      title: 'The Rock (@therock) - Instagram',
      link: 'https://www.instagram.com/therock/'
    },
    {
      title: 'Dwayne Johnson',
      link: 'https://en.wikipedia.org/wiki/Dwayne_Johnson'
    },
    { title: 'therock on TikTok', link: 'https://www.tiktok.com/@therock' },
    { title: 'A post', link: 'https://www.instagram.com/p/C123/' }
  ]);

  assert.deepEqual(Object.keys(found).sort(), ['instagram', 'tiktok']);
  assert.equal(found.instagram[0].username, 'therock');
  assert.equal(found.instagram[0].source, 'search');
});

test('name variants cover the common username patterns', () => {
  const variants = nameVariants('Dwayne Johnson');

  assert.ok(variants.includes('dwaynejohnson'));
  assert.ok(variants.includes('dwayne_johnson'));
  assert.ok(variants.includes('dwayne.johnson'));
  assert.ok(variants.includes('dwaynejohnsonofficial'));
});

test('name affinity discounts handles unrelated to the name', () => {
  const strong = nameAffinity(
    'dwaynejohnson',
    'Dwayne Johnson',
    'Dwayne Johnson'
  );
  const weak = nameAffinity('xqz_9911', 'random page', 'Dwayne Johnson');

  assert.equal(strong, 1);
  assert.ok(weak < 0.6, `unrelated handle should score low, got ${weak}`);
});

// ---------------------------------------------------------------------------
// findSocialProfiles
// ---------------------------------------------------------------------------

test('search-extracted handles are found without the CLI installed', async () => {
  // analyzerHome is empty - only the search fallback runs.
  const result = await findSocialProfiles('Dwayne Johnson', [
    {
      title: 'The Rock (@therock) - Instagram',
      link: 'https://www.instagram.com/therock/'
    }
  ]);

  assert.equal(result.available, true);
  assert.equal(result.analyzerUsed, false);
  assert.ok(result.profiles.instagram);
  assert.equal(result.profiles.instagram.username, 'therock');
  assert.equal(result.profiles.instagram.source, 'search');
  assert.ok(
    result.profiles.instagram.confidence >= config.social.minConfidence,
    `confidence ${result.profiles.instagram.confidence} should clear the threshold`
  );
});

test('a search handle can be filtered out by raising the confidence threshold', async () => {
  // Search hits carry flat 0.65 confidence: the URL ranked for the person's
  // name, which says nothing about spelling. An operator who wants stricter
  // matching raises SOCIAL_MIN_CONFIDENCE above that.
  config.social.minConfidence = 0.7;

  const result = await findSocialProfiles('Dwayne Johnson', [
    { title: 'some fan page', link: 'https://www.instagram.com/xqz9911/' }
  ]);

  assert.equal(result.available, true);
  assert.deepEqual(result.profiles, {}, '0.65 confidence stays below 0.7');
});

test('the CLI bridge output is parsed and scored', async () => {
  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async (usernames, sites) => {
    assert.ok(usernames.includes('dwaynejohnson'));
    assert.ok(usernames.includes('dwayne_johnson'));
    assert.ok(usernames.length <= config.social.maxCandidates);
    assert.equal(sites, config.social.analyzerSites);

    return {
      ok: true,
      detected: [
        {
          link: 'https://www.instagram.com/dwaynejohnson/',
          rate: '%100.0',
          status: 'good',
          title: 'Dwayne Johnson (@dwaynejohnson)'
        },
        {
          link: 'https://www.tiktok.com/@xqz_nothing',
          rate: '%80.0',
          status: 'maybe',
          title: 'unrelated account'
        }
      ]
    };
  });

  const result = await findSocialProfiles('Dwayne Johnson', []);

  assert.equal(result.available, true);
  assert.equal(result.analyzerUsed, true);
  assert.equal(result.profiles.instagram.username, 'dwaynejohnson');
  assert.equal(result.profiles.instagram.source, 'analyzer');
  assert.equal(result.profiles.instagram.confidence, 1);
  assert.ok(!result.profiles.tiktok, 'the unrelated detection is filtered out');
});

test('login-wall detections are dropped, real ones are kept', async () => {
  // The bug this guards: Instagram returns the same wall page for every
  // username, so the tool reports it as a detection at a flat 33.33%.
  // Fixing the URL parser without this filter would have started reporting
  // every Instagram wall page as a real profile.
  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async () => ({
    ok: true,
    detected: [
      {
        link: 'https://instagram.com/therock',
        rate: '%33.33',
        status: 'bad',
        title: 'Instagram'
      },
      {
        link: 'https://mobile.twitter.com/dwayne-johnson',
        rate: '%50.00',
        status: 'maybe',
        title: 'unavailable'
      },
      {
        link: 'https://mobile.twitter.com/therock',
        rate: '%50.00',
        status: 'maybe',
        title: 'Dwayne Johnson (@TheRock) / X'
      },
      {
        link: 'https://youtube.com/c/therock/about',
        rate: '%100.00',
        status: 'good',
        title: 'The Rock - YouTube'
      }
    ],
    unknown: [
      {
        link: 'https://linkedin.com/in/therock/',
        title: 'Checking your browser - reCAPTCHA'
      }
    ],
    failed: []
  }));

  const result = await findSocialProfiles('Dwayne Johnson', []);

  assert.equal(result.profiles.twitter.username, 'therock');
  assert.equal(result.profiles.youtube.username, 'therock');
  assert.ok(
    !result.profiles.instagram,
    'the Instagram login wall must not become a profile'
  );

  assert.equal(result.diagnostics.wallPagesRejected, 2);
  assert.deepEqual(
    result.diagnostics.blockedPlatforms,
    ['linkedin'],
    'LinkedIn blocked, YouTube and X resolved so they are not blocked'
  );
});

test('a failed CLI run degrades to the search fallback', async () => {
  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async () => ({ ok: false, error: 'exited with code 1' }));

  const result = await findSocialProfiles('Dwayne Johnson', [
    {
      title: 'The Rock (@therock) - Instagram',
      link: 'https://www.instagram.com/therock/'
    }
  ]);

  assert.equal(result.available, true);
  assert.equal(result.analyzerUsed, false);
  assert.equal(result.profiles.instagram.username, 'therock');
});

test('multiple candidates for one platform use Ollama when available', async () => {
  // Ollama is disabled in the test env; re-enable and mock the endpoint.
  const originalOllama = config.ollama.enabled;
  config.ollama.enabled = true;

  nock(OLLAMA).post('/api/generate').reply(200, {
    response: '{"username": "dwaynejohnson"}'
  });

  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async () => ({
    ok: true,
    detected: [
      {
        link: 'https://www.instagram.com/dwaynejohnson/',
        rate: '%90.0',
        title: 'Dwayne Johnson (@dwaynejohnson)'
      },
      {
        link: 'https://www.instagram.com/dwayne.johnson.fan/',
        rate: '%90.0',
        title: 'Dwayne Johnson Fan (@dwayne.johnson.fan)'
      }
    ]
  }));

  const result = await findSocialProfiles('Dwayne Johnson', []);

  config.ollama.enabled = originalOllama;

  assert.equal(result.profiles.instagram.username, 'dwaynejohnson');
});

test('multiple candidates fall back to highest confidence without Ollama', async () => {
  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async () => ({
    ok: true,
    detected: [
      {
        link: 'https://www.instagram.com/dwaynejohnson/',
        rate: '%95.0',
        title: 'Dwayne Johnson (@dwaynejohnson)'
      },
      {
        link: 'https://www.instagram.com/xqz9911/',
        rate: '%40.0',
        title: 'unrelated'
      }
    ]
  }));

  const result = await findSocialProfiles('Dwayne Johnson', []);

  assert.equal(result.profiles.instagram.username, 'dwaynejohnson');
});

test('no search handles and no CLI means the signal is unavailable', async () => {
  const result = await findSocialProfiles('Dwayne Johnson', []);

  // No candidates at all - nothing was measured.
  assert.equal(result.available, false);
});

test('a disabled social signal reports unavailable immediately', async () => {
  config.social.enabled = false;

  const result = await findSocialProfiles('Dwayne Johnson', []);

  assert.equal(result.available, false);
  assert.match(result.error, /disabled/);
});

// ---------------------------------------------------------------------------
// Wikidata source
// ---------------------------------------------------------------------------

test('a Wikidata claim becomes a profile at assertion confidence', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ instagram: ['barackobama'] }));

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  assert.equal(result.available, true);
  assert.equal(result.profiles.instagram.username, 'barackobama');
  assert.equal(result.profiles.instagram.source, 'wikidata');
  assert.ok(
    result.profiles.instagram.confidence > 0.9,
    `a sourced assertion should score high, got ${result.profiles.instagram.confidence}`
  );
});

test('Wikidata reaches the platforms the CLI cannot', async () => {
  // Instagram, TikTok and LinkedIn all answer Social Analyzer with an
  // anti-bot page, so before this source existed they were unreachable.
  config.social.analyzerHome = 'D:\\social-analyzer';

  __setRunner(async () => ({
    ok: true,
    detected: [
      {
        link: 'https://youtube.com/c/barackobama/about',
        rate: '%100.0',
        status: 'good',
        title: 'Barack Obama - YouTube'
      }
    ]
  }));

  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      wikidataBody({
        instagram: ['barackobama'],
        tiktok: ['barackobama'],
        linkedin: ['barackobama']
      })
    );

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  assert.equal(result.profiles.youtube.source, 'analyzer');
  assert.equal(result.profiles.instagram.source, 'wikidata');
  assert.equal(result.profiles.tiktok.username, 'barackobama');
  assert.equal(result.profiles.linkedin.username, 'barackobama');
});

test('a search hit that contradicts Wikidata is dropped', async () => {
  // The search result ranks for the name but names a different account.
  // An assertion beats a ranking.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ instagram: ['barackobama'] }));

  const result = await findSocialProfiles(
    'Barack Obama',
    [{ title: 'A fan page', link: 'https://www.instagram.com/obamafan44/' }],
    { wikidataId: 'Q76' }
  );

  assert.equal(result.profiles.instagram.username, 'barackobama');
  assert.deepEqual(
    result.profiles.instagram.sources,
    ['wikidata'],
    'the contradicting search hit must not be recorded as a source'
  );
});

test('a search hit that confirms Wikidata raises the confidence', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ twitter: ['BarackObama'] }));

  const result = await findSocialProfiles(
    'Barack Obama',
    [{ title: 'Barack Obama', link: 'https://x.com/BarackObama' }],
    { wikidataId: 'Q76' }
  );

  assert.equal(result.profiles.twitter.username, 'BarackObama');
  assert.deepEqual(result.profiles.twitter.sources, ['wikidata', 'search']);
  assert.equal(result.profiles.twitter.confidence, 1);
});

test('a Wikidata YouTube claim keeps the channel ID and no handle', async () => {
  // P2397 stores "UCdn86UYrf54lXfVli9CB6Aw", not @barackobama. Reporting it
  // as a username would make the channel unmeasurable.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ youtube: ['UCdn86UYrf54lXfVli9CB6Aw'] }));

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  assert.equal(result.profiles.youtube.channelId, 'UCdn86UYrf54lXfVli9CB6Aw');
  assert.equal(result.profiles.youtube.username, null);
});

test('Wikidata evidence alone is enough to report the signal', async () => {
  // analyzerHome is empty and there are no search results, so this is the
  // only source - and it is a real one.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ instagram: ['alberteinstein'] }, 'Q937'));

  const result = await findSocialProfiles('Albert Einstein', [], {
    wikidataId: 'Q937'
  });

  assert.equal(result.available, true);
  assert.equal(result.analyzerUsed, false);
  assert.equal(result.profiles.instagram.username, 'alberteinstein');
});

test('several Wikidata values for one platform are disambiguated', async () => {
  // Q76 really does carry both of these. Without Ollama the fallback takes
  // the first, which is the order Wikidata ranked them in.
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ twitter: ['BarackObama', 'POTUS44'] }));

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  assert.equal(result.profiles.twitter.username, 'BarackObama');
});

test('the Wikidata source can be switched off', async () => {
  config.social.wikidataEnabled = false;

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  // No interceptor was queued, so a Wikidata call would have failed the
  // test with ERR_NOCK_NO_MATCH.
  assert.equal(result.available, false);
  assert.equal(result.diagnostics.wikidata.requested, false);
});

test('an operator can require more confidence than Wikidata provides', async () => {
  config.social.minConfidence = 0.99;

  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(200, wikidataBody({ instagram: ['barackobama'] }));

  const result = await findSocialProfiles('Barack Obama', [], {
    wikidataId: 'Q76'
  });

  assert.deepEqual(
    result.profiles,
    {},
    '0.95 stays below 0.99 - the threshold is the operator lever'
  );
});

test('diagnostics report what Wikidata did and did not say', async () => {
  nock(WIKIDATA)
    .get(API_PATH)
    .query(true)
    .reply(
      200,
      wikidataBody(
        { instagram: ['alberteinstein'], P570: ['+1955-04-18T00:00:00Z'] },
        'Q937'
      )
    );

  const result = await findSocialProfiles('Albert Einstein', [], {
    wikidataId: 'Q937'
  });

  assert.deepEqual(result.diagnostics.wikidata, {
    id: 'Q937',
    requested: true,
    platforms: ['instagram'],
    // Surfaced for the operator: an account found for someone who died in
    // 1955 is a tribute page, not theirs.
    deceased: true
  });
});

test('successful discovery is cached', async () => {
  await findSocialProfiles('Dwayne Johnson', [
    {
      title: 'The Rock (@therock) - Instagram',
      link: 'https://www.instagram.com/therock/'
    }
  ]);

  const second = await findSocialProfiles('Dwayne Johnson', [
    {
      title: 'The Rock (@therock) - Instagram',
      link: 'https://www.instagram.com/therock/'
    }
  ]);

  assert.equal(second.available, true);
  assert.ok(
    cache.stats().size >= 1,
    'the second call should have hit the cache'
  );
});
