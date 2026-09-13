# Social account discovery — diagnosis

**Date:** 2026-08-31 · **Status: P0 + P2 fixed, Wikidata source added 2026-09-01**
(see "What was fixed" below)
**Scope:** why `findSocialProfiles()` returns almost nothing, and what to do about it.
**Method:** live CLI runs against `D:\social-analyzer` (v2.0.32), direct HTTP probes to
Instagram / TikTok / LinkedIn / YouTube, a read of `data/sites.json`, and offline replay
of the confidence maths against real tool output.

---

## What was fixed (2026-09-01)

| Cause                              | Status            | Change                                                                                                                                                           |
| ---------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — parser rejects the tool's URLs | ✅ Fixed          | `parseProfileUrl()` resolves the platform from the host, then the handle from the path. Strips `www.` / `mobile.` / `m.`, allows YouTube `/about` + channel tabs |
| 2 — IG / TikTok / LinkedIn walls   | ✅ Fixed          | `isWallPage()` rejects detections by page title before scoring; `SOCIAL_ANALYZER_SITES` narrowed to `youtube twitter`                                            |
| 3 — stale detection signatures     | ➖ Mitigated      | Not patching a third-party tool's rules; the three affected platforms are no longer probed                                                                       |
| 4 — confidence maths               | ✅ Fixed          | Rate is a **gate** (`good`→1.0, `maybe`≥50%→0.8, `bad`→drop) not a multiplier; `nameAffinity`'s unreachable `return 1` branch fixed                              |
| 5 — blind to failures              | ✅ Fixed          | `--profiles all --filter all`; `unknown`/`failed` parsed; `socialDiagnostics` exposed on the response                                                            |
| 6 — ineffective candidates         | ✅ Fixed          | Bare first-name/surname variants dropped, `maxCandidates` 8→3, **Wikidata added as an exact candidate source**                                                   |
| 7 — search too narrow / mis-wired  | ✅ Fixed (wiring) | `server.js` now merges `canonicalSearch.results` when the resolver renamed the person. SerpAPI `num` / social-restricted query still open                        |
| 8 — `--websites` substring bug     | ➖ Mitigated      | Documented; `twittercommunity.com` is rejected by the parser. 3 sites selected instead of 6                                                                      |
| 9 — throughput / n8n timeout       | ✅ Fixed          | 48 probes → 9; timeout 180s→45s; worst case 1620s→405s; n8n node timeout 600s→900s                                                                               |
| 10 — privacy settings              | n/a               | Not a factor                                                                                                                                                     |

**Measured before → after** (live, end-to-end through `POST /analyze`):

|                  | Before                             | After                                                                                        |
| ---------------- | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Dwayne Johnson   | 62/100, social 4/35, 1 platform    | **79/100, social 21/35**, 3 platforms (YouTube, Instagram 381.6M verified, X 16.0M verified) |
| Albert Einstein  | 53/100, social 0/35, nothing found | **92/100**, social component excluded (handle found, not measurable)                         |
| CLI contribution | 0 platforms                        | 2 platforms                                                                                  |

Also fixed along the way: the `lastIndexOf('\n{')` JSON extraction was
**intermittently** returning garbage on Windows whenever the tool's JSON was
not preceded by a newline. Replaced with brace matching (`extractJsonObject`).

---

## Wikidata source (added 2026-09-01)

`services/wikidata.js` grew `fetchSocialHandles(qids)`, reading five curated
properties: `P2002` X, `P2003` Instagram, `P7085` TikTok, `P6634` LinkedIn,
`P2397` YouTube. `findSocialProfiles()` takes a third argument
(`{ wikidataId }`) and `api/server.js` passes the Q-id identity resolution
already produced — so the source costs one cached request per person and
nothing when no Q-id was resolved.

**Evidence strength.** A Wikidata social claim is an assertion someone sourced
and defended, so it scores 0.95 and outranks a search hit (0.65) and a CLI
detection (quality × affinity). Another source may _corroborate_ the same
handle (+0.1, recorded in `sources`) but is dropped when it contradicts one.
Deprecated claims are discarded: they record accounts the person no longer
uses and look entirely plausible — Obama's deprecated X value is `@POTUS`,
the office rather than the man, while his current one is `@BarackObama`.

**Coverage.** Measured on 16 well-known entities: 11 carried at least one
property, 28 claims in total. Living celebrities are well covered (Dwayne
Johnson `Q10738` has all four platforms) while historical figures carry none
(Ada Lovelace, Douglas Adams, Carl Linnaeus, Plato). It is an addition, never
a replacement — and it is the only source that reaches Instagram, TikTok and
LinkedIn at all, since Social Analyzer cannot get past their anti-bot pages.

**Two SocialCrawl endpoint bugs found while wiring this up**, both of which
made Wikidata's output unusable:

| Endpoint      | Was                   | Problem                                       | Now                       |
| ------------- | --------------------- | --------------------------------------------- | ------------------------- |
| YouTube       | `/v1/youtube/profile` | Does not exist — 404 "Unknown endpoint"       | `/v1/youtube/channel`     |
| YouTube param | `handle` only         | `P2397` is a channel ID (`UC…`), not a handle | `channelId` when present  |
| LinkedIn      | `handle=…`            | 400 "Unknown query parameter 'handle'"        | `url=` (built from P6634) |

Every YouTube channel discovered before this was unmeasurable and scored 0
while looking like "not found".

**Measured before → after** (live, end-to-end through `POST /analyze`):

|                 | After the P0/P1 fixes | With the Wikidata source                                                                                                    |
| --------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Dwayne Johnson  | 79/100, social 21/35  | **92/100, social 34/35** — TikTok 79.8M and YouTube 7.13M added; Wikidata asserted all four platforms                       |
| Albert Einstein | 92/100, social n/a    | **73/100, social 13/35** — Instagram `alberteinstein` 2.26M verified from Wikidata; the score is now measured, not excluded |
| Barack Obama    | —                     | **78/100, social 19/35** — X 119.0M, Instagram 42.7M, YouTube 878k; four of five platforms came from Wikidata               |

### Still open

- **Known false positive, still present**: `Albert Einstein` resolves a YouTube
  channel `alberteinstein` at confidence 1.0. Wikidata has no `P2397` for
  `Q937`, so there is nothing to contradict it. `socialDiagnostics.wikidata.
deceased` is now `true` for him, which is the signal an operator needs — but
  nothing acts on it. Quantified cost: ~3 of his 13 social points come from a
  3,650-subscriber tribute channel. The clean fix is to discount
  (not delete) accounts found for someone with a `P570` death date; that is a
  product decision, not a bug fix, so it has not been made unilaterally.
- **Scoring asymmetry**: a handle that is discovered but that SocialCrawl
  cannot measure leaves `socialScore: null`, which _excludes_ the 35-point
  component and renormalises over 65 — so it raises the score. That is the
  same "instrument did not answer" rule the other signals use, but it is worth
  a conscious decision.
- SerpAPI `num: 10` and the free-tier 100 searches/month still cap recall: a
  social link must rank in the top 10 to be seen.
- LinkedIn metrics returned `503 linkedin is momentarily rate-limited
upstream` during testing. The request shape is now correct (no credits
  charged on a 503), but the platform is flaky upstream.

---

## Executive summary

Discovery is not failing because the accounts do not exist. It is failing because the
pipeline **throws away 100% of what Social Analyzer actually finds**, and because three
of the five configured platforms are **structurally un-scrapeable** from a server.

Two defects account for essentially all of the observed loss:

| #   | Defect                                                                                                                       | Effect                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1   | `parseProfileUrl()` rejects the exact URL shapes Social Analyzer emits (`mobile.twitter.com/<u>`, `youtube.com/c/<u>/about`) | Every real detection is discarded before scoring                    |
| 2   | Instagram / TikTok / LinkedIn serve login walls or bot-block pages to anonymous server-side requests                         | Those three platforms can never yield a detection, for any username |

Measured on the reference case (`Dwayne Johnson`): the CLI **did** find a real YouTube
account (rate 100 %, title "The Rock - YouTube") and a real X account (rate 50 %, title
"Dwayne Johnson (@TheRock) / X"). Both were dropped by the parser. Net contribution of
the CLI to the final answer: **zero**.

The only platform that has ever been discovered end-to-end (`twitter: @TheRock`) came
from the _other_ source — handle extraction from SerpAPI organic results — not from
Social Analyzer at all.

---

## Evidence base

Everything below is reproducible.

```
# 1. What the CLI really returns, with all buckets exposed
cd D:/social-analyzer
node app.js --username therock \
  --websites "instagram tiktok youtube twitter linkedin" \
  --output json --profiles all --filter all

# 2. Realistic production call (8 username variants), timed
node app.js --username "dwaynejohnson,dwayne_johnson,dwayne.johnson,dwayne-johnson,dwaynejohnsonofficial,dwayne,johnson,therock" \
  --websites "instagram tiktok youtube twitter linkedin" \
  --output json --profiles all --filter all
# ELAPSED = 10s

# 3. Direct platform probes
curl -A "<desktop Chrome UA>" -L https://www.instagram.com/therock/   # 200, 621 760 B, <title>Instagram
curl -A "<desktop Chrome UA>" -L https://www.tiktok.com/@therock      # 200,    1 462 B (stub)
curl -A "<desktop Chrome UA>" -L https://www.linkedin.com/in/therock/ # 999  (LinkedIn block code)
curl -A "<desktop Chrome UA>" -L https://www.youtube.com/@therock     # 200, 2 261 115 B (usable)
```

Result of run #2 — **48 probes, 10 seconds**:

```
detected: 16   (nearly all Instagram wall pages at 33.33 %, plus X "maybe" at 50 %)
unknown : 30   (LinkedIn reCAPTCHA, TikTok unavailable, twittercommunity "filtered")
failed  :  2
```

Of those 48 probes, exactly **two** carried real information, and both were discarded
by the parser.

---

## Cause 1 — URL parser rejects every URL the tool emits (PRIMARY)

### Reasoning

Social Analyzer builds probe URLs from `data/sites.json`. The canonical entries for the
two platforms that still work are:

| Platform | URL template in `sites.json`             |
| -------- | ---------------------------------------- |
| twitter  | `https://mobile.twitter.com/{username}`  |
| youtube  | `https://youtube.com/c/{username}/about` |

Our `PLATFORM_HOSTS` regexes in `services/socialAnalyzer.js` accept:

```
twitter: /^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([A-Za-z0-9_]{1,20})\/?$/
youtube: /^https?:\/\/(?:www\.)?youtube\.com\/(?:@(...)|c\/(...)|user\/(...))\/?$/
```

`(?:www\.)?` does not cover the `mobile.` subdomain, and `\/?$` does not cover the
trailing `/about`. So the tool's own output is unparseable by our own parser.

### Verification (already done)

`parseProfileUrl()` against the real emitted links:

```
DROP    https://youtube.com/c/therock/about    <- YouTube, rate 100 %, REAL
DROP    https://mobile.twitter.com/therock     <- X, rate 50 %, REAL
ACCEPT  https://instagram.com/therock          <- Instagram wall page, 33 %, junk
DROP    https://twittercommunity.com/u/therock <- correctly rejected
```

The one link it accepts is the one that carries no information.

### Fix

Normalise before matching, and allow the tool's known suffixes:

```js
// 1. strip www. / mobile. / m. from the hostname first, then match
// 2. allow optional trailing segments on YouTube: /(about|videos|featured|streams|community|playlists|shorts)
```

Resolve the **platform from the hostname first**, then extract the handle from the path.
(Get this backwards and `mobile.twitter.com/therock` yields the username `"twitter"` —
an easy trap when patching the regex in place.)

**Expected impact:** recovers YouTube and X detections. On the reference case this alone
turns a 0-platform CLI into a 2-platform CLI.

---

## Cause 2 — Platform bot-blocking: Instagram, TikTok, LinkedIn are dead ends

### Reasoning

These three serve an interstitial to any anonymous server-side request, so the scraper
never sees the profile. The evidence is that the response is **identical for every
username** — it carries no information about whether the account exists.

From run #2, all 8 usernames produced exactly:

```
{"link":"https://instagram.com/<u>","rate":"%33.33","status":"bad","title":"Instagram"}
```

A constant. Same for TikTok (`"unavailable"`) and LinkedIn
(`"Checking your browser - reCAPTCHA"`).

Direct probes confirm it is the platform, not the tool:

| Platform  | HTTP    | Bytes     | Body                                    |
| --------- | ------- | --------- | --------------------------------------- |
| Instagram | 200     | 621 760   | `<title>Instagram` — generic login wall |
| TikTok    | 200     | 1 462     | stub, no profile payload                |
| LinkedIn  | **999** | 1 530     | LinkedIn's own block status code        |
| YouTube   | 200     | 2 261 115 | usable                                  |

Note the trap: Dwayne Johnson's Instagram **does** exist (`@therock`), and the tool
returns `status:"bad"` for it. Blocked ≠ absent, but the two are indistinguishable here.

### Verification

Run the CLI for a handle you know exists and one you know does not. If both return
`33.33% / "Instagram"`, the platform is returning a constant and the signal is dead.
Alternatively: `curl` the profile URL and check for `<title>Instagram`, HTTP 999, or a
sub-2 KB body.

### Fix

1. **Stop scraping for these three.** Treat Instagram / TikTok / LinkedIn as
   discovery-by-search-only (Cause 6).
2. Add a **wall-page denylist**: reject any detection whose `title` is in
   `{"Instagram", "unavailable", "filtered"}` or starts with `"Checking your browser"`.
   This is cheap and removes an entire false-positive class.
3. Get follower data for these platforms from an API that can read them — SocialCrawl
   already works (`charlidamelio` on TikTok returned 159 317 667 followers). **Discovery**
   is the bottleneck, not measurement.

---

## Cause 3 — Stale detection signatures (platform changes)

### Reasoning

The checkout is **8 months old** (last commit 2026-01-12, v2.0.32). The detection rules
in `data/sites.json` encode page markup that the platforms have since changed:

| Platform  | Positive-detection rule                                   | Why it is now broken                                        |
| --------- | --------------------------------------------------------- | ----------------------------------------------------------- |
| Instagram | `og:title` present, `full_name":"` present                | The login wall contains `og:title` → matches every username |
| TikTok    | `"serverCode":200`, `sign-sg.tiktokcdn.com`               | TikTok now serves a 1.4 KB stub with neither                |
| LinkedIn  | _no positive rule at all_ — only two `return:false` rules | Structurally cannot confirm a profile even when reachable   |
| X         | `"Tweets & replies"` present                              | Works when not blocked                                      |
| YouTube   | `c/{username}`, `og:title`                                | Works (100 %)                                               |

Instagram's `og:title` rule is the clearest case: it was written when only real profiles
emitted that tag. Instagram now emits it on the login wall, so the rule inverted.

### Verification

Compare `data/sites.json` rules against what the platform actually returns today:

```
curl -s -A "<desktop UA>" https://www.instagram.com/<known-handle>/  | grep -o 'og:title[^>]*'
curl -s -A "<desktop UA>" https://www.tiktok.com/@<known-handle>     | grep -c 'sign-sg.tiktokcdn.com'
curl -s -A "<desktop UA>" https://www.instagram.com/<nonsense-handle>/ | grep -o 'og:title[^>]*'
```

If the known handle and the nonsense handle produce the same markers, the rule is dead.

### Fix

- Do not rely on Social Analyzer for Instagram / TikTok / LinkedIn (see Cause 2).
- If you want to keep it: patch `data/sites.json` in the local clone with signatures that
  still discriminate. This is a maintenance treadmill — only worth it for YouTube and X,
  which are the two that still work.
- Pin the clone to a commit and re-verify quarterly rather than trusting it silently.

---

## Cause 4 — Confidence is computed from a corrupted `rate`

### Reasoning

Two compounding problems in `findSocialProfiles()`:

```js
const confidence = clamp01(
  (rate / 100) * nameAffinity(username, title, fullName)
);
```

**(a) `rate` is polluted by login walls.** X returns `rate: 50 %, status: "maybe"` both
for a real profile and for a blocked/unavailable page. The discriminator is the **title**
(`"unavailable"`, `"filtered"`), which we ignore. Instagram returns a flat `33.33 %` for
everything.

**(b) The product makes real detections unreachable.** Measured on real output:

```
FAIL  twitter   @dwayne-johnson         rate= 50%  affinity=0.9  conf=0.45  <- FAKE (X wall)
FAIL  twitter   @therock                rate= 50%  affinity=0.9  conf=0.45  <- REAL account
FAIL  twitter   @dwaynejohnsonofficial  rate= 50%  affinity=0.9  conf=0.45  <- FAKE (X blocked)
PASS  youtube   @therock                rate=100%  affinity=0.5  conf=0.50  <- REAL account
FAIL  instagram @therock                rate=33%   affinity=0.5  conf=0.17  <- IG wall
FAIL  twitter   @johnson                rate= 50%  affinity=0.7  conf=0.35  <- FAKE surname
```

With `minConfidence = 0.5`, nothing below a 100 % rate combined with a name-matching
handle can ever clear the bar. The real X account and the fake `dwayne-johnson` wall
page score **identically** (0.45) — the score cannot tell them apart.

**(c) Dead code.** `nameAffinity()` opens with:

```js
if (handle === key.replace(/\s/g, '')) return 1;
```

`handle` comes from `nameKey()`, which **preserves single spaces**. For any two-token
name, `handle` is `"dwayne johnson"` and `key.replace(/\s/g,'')` is `"dwaynejohnson"` —
never equal. The `return 1` branch is unreachable, so every real-name-shaped handle is
silently scored 0.9 instead of 1.0.

### Verification

Replay `nameAffinity()` against saved tool output (the table above is that replay).
A quick smell test: if a known-good detection and a known-junk detection produce the
same confidence, the metric is not discriminating.

### Fix

1. **Reject wall pages before scoring** (Cause 2, fix 2). This removes the polluted rows
   entirely and is worth more than any reweighting.
2. **Don't multiply by `rate`.** Use `rate` as a _gate_, not a multiplier:
   `confidence = nameAffinity(...)` gated on `status === 'good' || rate >= 0.5`.
   Multiplying a name-similarity score by a platform-health metric conflates
   "how much does this look like the person" with "how well did this scrape go".
3. **Fix the dead branch**: compare `handle.replace(/\s/g,'') === key.replace(/\s/g,'')`.
4. Consider raising `minConfidence` once (1) and (2) are in — the current 0.5 is only
   "working" because almost everything is being dropped upstream.

---

## Cause 5 — We are blind to failures (observability)

### Reasoning

`defaultRunner()` invokes:

```
--output json --filter good,maybe
```

Two defaults then hide everything else:

- `--filter` defaults to `good`; we pass `good,maybe`. Anything else is dropped.
- **`--profiles` defaults to `detected`** — and we never pass it. So the `unknown` and
  `failed` arrays that `app.js:715-744` builds are **deleted before output**.

Compare the same run with and without the flag:

```
--filter good,maybe                      -> detected: 2,   no unknown, no failed
--profiles all --filter all              -> detected: 3, unknown: 3, failed: 0
```

This is why the failure was hard to see: an Instagram wall page, a TikTok block, a
LinkedIn reCAPTCHA and an account that genuinely does not exist are all reported
identically — as _absence_.

### Verification

Add `--profiles all --filter all` to any run and inspect `unknown` / `failed`. If
`unknown` is full of `reCAPTCHA` / `unavailable` / `filtered`, you are being blocked, not
finding nothing.

### Fix

Pass `--profiles all --filter all` and parse all three buckets. Then:

- `failed` → log and count as **instrument failure** (contributes to the degraded list,
  does not mean "no social presence").
- `unknown` with a block title → count as **platform blocked**, not "not found".
- Surface the counts in the API response (`social.diagnostics`) so the difference between
  "we looked and there is nothing" and "we could not look" is visible to the caller.
- **Do not** relax `--filter` to include `bad` without the wall-page denylist from
  Cause 2 — that would admit every Instagram login wall as a profile.

---

## Cause 6 — Ineffective candidate generation

### Reasoning

`nameVariants("Dwayne Johnson")` produces:

```
dwaynejohnson, dwayne_johnson, dwayne.johnson, dwayne-johnson, dwaynejohnsonofficial, dwayne, johnson
```

None of these is the real handle (`therock`). In run #2, all 7 variants produced **zero
usable detections** — only Instagram wall pages and X login walls. The 8th candidate,
`therock`, produced 100 % of the real signal, and it only existed because it had already
been extracted from the search results.

Two structural problems:

1. **Handles rarely spell the name.** Social Analyzer searches by _username_, so it can
   only ever confirm candidates we already suspect. It cannot discover `@therock` from
   "Dwayne Johnson" — that is a name-to-handle problem, not a username-verification one.
2. **`dwayne` and `johnson` are actively harmful.** Common first names and surnames
   generate high-collision probes. Every one costs requests and can only produce a
   false positive.

Worse, `nameAffinity()` **rewards** the useless candidates: a variant that literally
spells the name scores 0.9, while the real handle scores 0.5. The ranking is inverted
relative to truth.

### Verification

Run the CLI with only `nameVariants()` output, then again with only the search-extracted
handles. Compare usable detections per probe. In the reference case the split is 0 vs 2.

### Fix

1. **Demote the CLI to a verifier, not a discoverer.** Only feed it handles that already
   have independent evidence (search results, Wikidata, Wikipedia externals). Drop the
   blind name-variant fan-out, or cap it at 2–3 variants.
2. **Get candidates from name→handle sources instead:**
   - Wikidata `P2002` (X), `P2003` (Instagram), `P7085` (TikTok), `P2013` (Facebook),
     `P6634` (LinkedIn), `P2397` (YouTube channel). The project already queries
     Wikidata — this is nearly free and is exact rather than guessed.
   - Wikipedia article external links.
   - Widen the SerpAPI scan (Cause 7).
3. Drop bare first-name and bare-surname variants.
4. Lower `maxCandidates` from 8 to ~3 (see Cause 9 — this is also the throughput fix).

---

## Cause 7 — Search source is too narrow, and mis-wired

### Reasoning

The one source that actually works is `extractHandlesFromSearch()`, but it is
constrained:

- `services/search.js` requests `num: 10` and slices to 10 organic results. A social
  link must rank in the **top 10** for the person's exact-phrase name to be seen.
- SerpAPI's free tier is **100 searches/month**, so widening this is not free.
- `findSocialProfiles` extracts only from `item.link` bare-profile URLs; a link to
  `instagram.com/p/<id>` or a Google-hosted redirect yields nothing.

There is also a **wiring bug** at `api/server.js:89`:

```js
findSocialProfiles(canonicalName, search.results || []);
```

Everything else in that `Promise.all` uses `canonicalName`, but the search results passed
in are the **round-1 results for the input name**. When the resolved canonical name
differs (input `"The Rock"` → canonical `"Dwayne Johnson"`), we affinity-score handles
harvested from one query against a different person's name. And `canonicalSearch` — a
full `searchPerson(canonicalName)` that _does_ exist and _does_ carry the right
results — is computed in the same `Promise.all` and then not used for social at all.

`Albert Einstein` returning `social: null` is this class of failure: nothing social ranked
in his top 10, and the CLI could not find `alberteinstein` either, so both sources came
back empty.

### Verification

Log `extractHandlesFromSearch()` output per request and count how many organic results
contain a social link. For a name that returns `social: null`, check whether a manual
Google search does surface a social profile outside the top 10.

### Fix

1. After `Promise.all`, if `!sameName`, re-run `extractHandlesFromSearch(canonicalSearch.results)`
   and merge. **Costs no extra SerpAPI call** — the data is already in hand.
2. Switch SerpAPI to a **social-site-restricted query** when the budget allows, e.g.
   `"Dwayne Johnson" site:instagram.com OR site:tiktok.com`. One targeted search beats
   hoping a profile ranks organically.
3. If you keep the general query, raise `num` to 20 and parse `knowledge_graph` social
   profiles too — the KG often lists `sameAs` social URLs and is already fetched.
4. Add Wikidata social properties as a third source (Cause 6, fix 2). This is the
   highest-yield, lowest-cost addition available.

---

## Cause 8 — `--websites` is a substring match (site-selection bug)

### Reasoning

`app.js:683` selects sites with:

```js
if (helper.websites_entries[i].url.toLowerCase().includes(item.toLowerCase()))
```

So `--websites "... twitter ..."` matches **both** `mobile.twitter.com` _and_
`twittercommunity.com`. That is why a 5-token list reports:

```
[init] Selected websites: 6 for username: therock
```

`twittercommunity.com/u/<username>` then returns `"filtered"` for every username — 8
wasted probes in run #2 (one per candidate), plus a false-positive surface if the parser
is ever loosened.

### Verification

Run with `--websites "twitter"` alone and count `[init] Selected websites`. More than 1
confirms the substring behaviour.

### Fix

- Prefer `--top N` or explicit selection over `--websites` tokens.
- Or keep the tokens but filter the parsed output to the five hosts we actually care
  about (`parseProfileUrl` already rejects `twittercommunity.com` — keep it that way).
- Once Instagram/TikTok/LinkedIn are dropped (Cause 2), the list becomes
  `youtube twitter` and this shrinks from 6 probes per username to 2.

---

## Cause 9 — Rate limiting / throttling: not the cause today, but a real scaling risk

### Reasoning — the negative result matters

At current volume there is **no evidence of rate limiting**:

- 48 probes in 10 s, exit code 0, no HTTP 429 anywhere.
- Results were consistent across repeated runs.
- The failures track **platform** (IG/TikTok/LinkedIn always, YouTube/X never), not
  **volume**. Throttling would degrade over a run; this does not.

So throttling is **ruled out** as the explanation for the current discovery failure.

### But there is a latent throughput bug

`SOCIAL_ANALYZER_TIMEOUT_MS=180000` (180 s per person) × `BATCH_MAX_ITEMS=25` /
`BATCH_CONCURRENCY=3`:

```
ceil(25/3) x 180s = 1620s worst case
```

The n8n `Analyze Batch` node sets `"timeout": 600000` (600 s) **and**
`"retryOnFail": true, "maxTries": 2`.

So a throttled or slow batch does not fail gracefully — it **times out at 600 s and then
replays the entire batch from scratch**, re-spending every SerpAPI call and every
SocialCrawl credit. 1620 s ≫ 600 s is not a marginal risk.

### Verification

Time a full 25-traveler batch through `POST /analyze/batch`. Watch for the n8n node
hitting 600 s. Check whether a second identical SerpAPI spend appears on retry.

### Fix

1. Raise `SOCIAL_ANALYZER_TIMEOUT_MS` **down**, not up: 30 s is plenty (the measured run
   took 10 s with twice the candidate count we need after Cause 6). Lower it to 45 s.
2. Reduce the work per person: `maxCandidates` 8 → 3, drop 3 of 5 sites. Roughly a 8×
   reduction in probes.
3. Set the n8n node timeout **above** the worst case, or reduce `batchMaxItems`.
4. Disable `retryOnFail` for a non-idempotent batch, or make `/analyze/batch`
   idempotent (it is cache-backed per person, so a retry is mostly cheap — but SerpAPI
   quota is not refunded).

---

## Cause 10 — Target privacy settings: not a factor here

### Reasoning

Private accounts, age gates and "friends only" profiles do suppress discovery, but they
do not explain what we observe:

- The failures are **uniform across platforms and usernames**, including nonsense
  usernames. Privacy settings vary per account; a constant response means the block is
  at the platform/edge layer, not the account layer.
- The test subjects are public figures with large public accounts. Dwayne Johnson's
  `@therock` is public on Instagram — and still returns `status:"bad"`.
- The evidence (HTTP 999 from LinkedIn, 621 KB login wall from Instagram, 1.4 KB stub
  from TikTok) is server-side anti-bot, not per-account privacy.

### Verification

Probe a private account and a public account on the same platform. If both return the
same wall page, the block is platform-level.

### Fix

No action needed. Worth noting only so it is not chased again — and worth recording that
**a private account and a blocked scrape look identical**, so "not found" must never be
reported as "no social presence" while a platform is blocked (see Cause 5).

---

## Prioritised fix plan

| Priority | Fix                                                                                                | Cause | Effort  | Expected impact                                                                       |
| -------- | -------------------------------------------------------------------------------------------------- | ----- | ------- | ------------------------------------------------------------------------------------- |
| **P0**   | Normalise hostname (`www.`/`mobile.`) + allow YouTube `/about` suffix in `parseProfileUrl`         | 1     | ~15 min | Recovers YouTube + X detections. CLI goes from 0 to 2 platforms on the reference case |
| **P0**   | Denylist wall-page titles (`Instagram`, `unavailable`, `filtered`, `Checking your browser`)        | 2, 4  | ~15 min | Kills the dominant false-positive class                                               |
| **P0**   | Pass `--profiles all --filter all`; parse `unknown` + `failed`; report blocked vs empty            | 5     | ~30 min | Makes the failure visible; stops "blocked" being scored as "no presence"              |
| **P1**   | Stop scraping Instagram/TikTok/LinkedIn; discovery for those via search + Wikidata                 | 2, 3  | ~1 h    | Removes 60 % of probes, all of them useless                                           |
| **P1**   | Replace `rate × affinity` with affinity gated on `rate`/`status`; fix the dead `return 1` branch   | 4     | ~30 min | Score starts discriminating real from junk                                            |
| **P1**   | Add Wikidata social properties (`P2002`, `P2003`, `P7085`, `P6634`, `P2397`) as a candidate source | 6     | ~1 h    | Exact handle lookup, near-zero marginal cost                                          |
| **P2**   | Merge `canonicalSearch.results` into discovery when `!sameName`                                    | 7     | ~15 min | Fixes the name mismatch; free                                                         |
| **P2**   | Drop 3 sites + `maxCandidates` 8→3; `analyzerTimeoutMs` 180 s→45 s                                 | 9     | ~10 min | ~8× fewer probes; batch no longer overruns n8n                                        |
| **P2**   | Fix n8n timeout/retry interaction (600 s node timeout vs 1620 s worst case + `maxTries: 2`)        | 9     | ~10 min | Prevents full-batch replay and double quota spend                                     |
| **P3**   | Social-restricted SerpAPI query; raise `num` to 20; parse KG `sameAs` links                        | 7     | ~1 h    | Better recall, costs quota                                                            |

### Sequencing note

Do **P0-1** and **P0-2** together. Fixing the parser without the wall-page denylist will
start admitting Instagram login walls as real profiles — today's parser bug is
accidentally acting as a false-positive filter.

---

## Expected outcome

After P0 + P1, on the reference case:

- `youtube: @therock` discovered at 100 % rate (currently dropped by the parser)
- `twitter: @TheRock` confirmed by the CLI at 50 % with a real title (currently dropped),
  corroborating the existing search-sourced hit — `source` becomes `search+analyzer`,
  confidence 0.75
- Instagram / TikTok / LinkedIn reported as **platform-blocked**, not "absent"
- Probes per person: 48 → ~6
- `social.diagnostics` distinguishes _empty_ from _blocked_ from _failed_

That is the difference between "this person has no social media" (wrong, and currently
what the score implies) and "this person's Instagram could not be checked, X and YouTube
were" (correct, and actionable).
