const { getJSON } = require('../utils/http');
const { nameKey } = require('../utils/normalize');
const log = require('../utils/logger');
const config = require('../src/config');
const cache = require('./cache');

function daysAgoIso(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().split('T')[0];
}

/**
 * News coverage via NewsAPI.
 *
 * Two fixes over the original:
 *  - the query is quoted. Unquoted, `q=Cristiano Ronaldo` matches articles
 *    containing either word, wildly inflating counts for common names.
 *  - failures degrade to `available: false` instead of throwing, so an
 *    expired key cannot blank out 25 points of everyone's score.
 */
async function searchNews(name) {
  const key = `newsapi:${nameKey(name)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  if (!process.env.NEWS_API_KEY) {
    log.warn('NEWS_API_KEY is not set - news signal disabled.');
    return unavailable('NEWS_API_KEY is not configured');
  }

  const result = await getJSON('https://newsapi.org/v2/everything', {
    params: {
      q: `"${name}"`,
      language: 'en',
      sortBy: 'publishedAt',
      pageSize: 100,
      from: daysAgoIso(config.newsDaysBack),
      apiKey: process.env.NEWS_API_KEY
    },
    label: `NewsAPI "${name}"`
  });

  let output;

  if (!result.ok) {
    output = unavailable(result.error?.message || 'request failed');
  } else {
    const articles = result.data?.articles || [];

    output = {
      available: true,
      totalArticles: result.data?.totalResults || 0,
      // The free plan caps totalResults at 100; remember so scoring can say so.
      capped: (result.data?.totalResults || 0) >= 100,
      windowDays: config.newsDaysBack,
      articles: articles.slice(0, 100).map((article) => ({
        title: article.title,
        source: article.source?.name || null,
        publishedAt: article.publishedAt,
        url: article.url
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
    totalArticles: 0,
    capped: false,
    windowDays: config.newsDaysBack,
    articles: [],
    error
  };
}

module.exports = { searchNews };
