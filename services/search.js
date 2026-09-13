const { getJSON } = require('../utils/http');
const { nameKey } = require('../utils/normalize');
const log = require('../utils/logger');
const cache = require('./cache');

/**
 * Google results + Knowledge Graph via SerpAPI.
 *
 * SerpAPI free tier is 100 searches/month, so results are cached and the
 * caller avoids issuing a second identical query when it can.
 */
async function searchPerson(name) {
  const key = `serpapi:${nameKey(name)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  if (!process.env.SERPAPI_KEY) {
    log.warn('SERPAPI_KEY is not set - search signal disabled.');
    return unavailable('SERPAPI_KEY is not configured');
  }

  const result = await getJSON('https://serpapi.com/search.json', {
    params: {
      engine: 'google',
      q: `"${name}"`,
      api_key: process.env.SERPAPI_KEY,
      num: 10
    },
    label: `SerpAPI search "${name}"`
  });

  let output;

  if (!result.ok) {
    const quotaHint = [401, 403, 429].includes(result.error?.status)
      ? ' (check your SerpAPI key or monthly quota)'
      : '';

    output = unavailable(
      `${result.error?.message || 'request failed'}${quotaHint}`
    );
  } else {
    const data = result.data || {};

    output = {
      available: true,
      knowledgeGraph: data.knowledge_graph || null,
      hasKnowledgeGraph: Boolean(data.knowledge_graph),
      totalResults: data.search_information?.total_results || 0,
      results: (data.organic_results || []).slice(0, 10).map((item) => ({
        title: item.title,
        link: item.link,
        snippet: item.snippet
      })),
      error: null
    };
  }

  if (output.available) cache.set(key, output);

  return output;
}

function unavailable(error) {
  return {
    available: false,
    knowledgeGraph: null,
    hasKnowledgeGraph: false,
    totalResults: 0,
    results: [],
    error
  };
}

module.exports = { searchPerson };
