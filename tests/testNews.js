/**
 * Manual smoke test for the NewsAPI source.
 *
 *   npm run check:news -- "Taylor Swift"
 */
require('dotenv').config();

const { searchNews } = require('../services/news');

async function main() {
  const name = process.argv.slice(2).join(' ') || 'Taylor Swift';

  const result = await searchNews(name);

  if (!result.available) {
    console.error(`NewsAPI unavailable: ${result.error}`);
    console.error(
      'If this is a 401/426, your key is invalid or your plan blocks /everything.'
    );
    return;
  }

  console.log(`Query: "${name}"`);
  console.log(`Window: last ${result.windowDays} days`);
  console.log(
    `Total articles: ${result.totalArticles}${
      result.capped ? ' (capped by the free plan)' : ''
    }`
  );

  console.log(`\nFirst 10:\n`);

  for (const article of result.articles.slice(0, 10)) {
    console.log(`  - [${article.source}] ${article.title}`);
  }
}

main().catch((error) => {
  console.error(error.response?.data || error.message);
  process.exitCode = 1;
});
