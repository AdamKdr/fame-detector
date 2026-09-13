const { getJSON } = require('../utils/http');
const { nameKey, namesMatch } = require('../utils/normalize');
const log = require('../utils/logger');
const config = require('../src/config');
const cache = require('./cache');

const API = 'https://en.wikipedia.org/w/api.php';

function pad(value) {
  return String(value).padStart(2, '0');
}

function toApiDate(date) {
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}00`
  );
}

/**
 * A window of N *complete* months ending with last month.
 *
 * The original code hardcoded /2026010100/2026082800/, which silently
 * returns zero views once the date moves out of range.
 */
function monthlyWindow(months = config.pageviewMonths) {
  const end = new Date();
  end.setUTCDate(1); // first day of the current month -> excludes partial month

  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - months);

  return { start: toApiDate(start), end: toApiDate(end) };
}

/**
 * The pageviews API does not follow redirects, so "The Rock" must first be
 * resolved to "Dwayne Johnson" or it returns a 404 and we score 0 views.
 */
async function resolveTitle(title) {
  const result = await getJSON(API, {
    params: {
      action: 'query',
      format: 'json',
      redirects: 1,
      prop: 'info',
      titles: title
    },
    label: `Wikipedia resolve "${title}"`
  });

  const pages = result.data?.query?.pages || {};
  const first = Object.values(pages)[0];

  return first?.title || title;
}

/**
 * Full-text search across English Wikipedia.
 */
async function searchWikipedia(name) {
  const key = `wikipedia:search:${nameKey(name)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const result = await getJSON(API, {
    params: {
      action: 'query',
      list: 'search',
      srsearch: name,
      format: 'json',
      origin: '*',
      srlimit: 5
    },
    label: `Wikipedia search "${name}"`
  });

  let output;

  if (!result.ok || !result.data?.query?.search) {
    output = {
      available: false,
      exists: false,
      results: [],
      error: result.error?.message || 'no results'
    };
  } else {
    const results = result.data.query.search;

    // "Wikipedia answered" is not "Wikipedia has an article about this
    // person". A full-text search for any name returns pages that merely
    // mention it, so `results.length > 0` handed every private individual
    // the presence points and the traffic of an unrelated page.
    const matched = results.find((item) => namesMatch(item.title, name));

    output = {
      available: true,
      exists: Boolean(matched),
      matchedTitle: matched?.title || null,
      results: results.map((item) => ({
        title: item.title,
        snippet: item.snippet,
        wordcount: item.wordcount
      })),
      error: null
    };
  }

  // Never cache a failure, otherwise one blip poisons every later request.
  if (output.available) cache.set(key, output);

  return output;
}

/**
 * Monthly pageviews for an article, summed over the configured window.
 */
async function getWikipediaPageViews(title) {
  const key = `wikipedia:views:${nameKey(title)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  let output;

  try {
    const resolved = await resolveTitle(title);
    if (resolved !== title) {
      log.debug(`Wikipedia redirect: "${title}" -> "${resolved}"`);
    }

    const { start, end } = monthlyWindow();

    const url =
      'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/' +
      `en.wikipedia/all-access/user/${encodeURIComponent(
        resolved.replace(/ /g, '_')
      )}/monthly/${start}/${end}`;

    const result = await getJSON(url, {
      label: `Wikipedia pageviews "${resolved}"`
    });

    const items = result.ok ? result.data?.items || [] : [];

    output = {
      available: result.ok,
      title: resolved,
      window: { start, end, months: config.pageviewMonths },
      totalViews: items.reduce((sum, item) => sum + (item.views || 0), 0),
      monthlyData: items,
      error: result.error?.message || null
    };
  } catch (error) {
    output = {
      available: false,
      title,
      window: null,
      totalViews: 0,
      monthlyData: [],
      error: error.message
    };
  }

  if (output.available) cache.set(key, output);

  return output;
}

module.exports = {
  searchWikipedia,
  getWikipediaPageViews,
  resolveTitle,
  monthlyWindow
};
