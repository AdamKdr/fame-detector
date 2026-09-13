/**
 * Runs a fixed set of people through the API and prints a comparison table.
 *
 *   npm start          # in one terminal
 *   npm run benchmark  # in another
 *
 * Pass extra names to extend the list:
 *   npm run benchmark -- "Ada Lovelace" "The Rock"
 */
const axios = require('axios');

const API_URL = process.env.API_URL || 'http://localhost:3000/analyze';

const DEFAULT_PEOPLE = [
  'Cristiano Ronaldo',
  'Dwayne Johnson',
  'The Rock',
  'Taylor Swift',
  'Elon Musk',
  'Hassan El Fad',
  'Achraf Hakimi',
  'Saad Lamjarred',
  'Adam Koudri'
];

async function analyze(fullName) {
  const start = Date.now();

  try {
    const response = await axios.post(
      API_URL,
      { name: fullName },
      { timeout: 180000 }
    );

    const data = response.data;

    return {
      name: fullName,
      status: data.status,
      resolvedAs: data.person?.canonicalName ?? '-',
      score: data.fame?.score ?? null,
      classification: data.fame?.classification ?? '-',
      // The old benchmark read data.person.name, which never existed.
      verdict: data.decision?.isFamous ? 'FAMOUS' : 'not famous',
      coverage: data.fame?.coverage ?? null,
      degraded: (data.evidence?.degradedSources || []).join(',') || '-',
      duration: `${Date.now() - start}ms`
    };
  } catch (error) {
    return {
      name: fullName,
      status: 'ERROR',
      resolvedAs: '-',
      score: null,
      classification: '-',
      verdict: '-',
      coverage: null,
      degraded: '-',
      duration: `${Date.now() - start}ms`,
      error: error.response?.data?.error || error.message
    };
  }
}

async function main() {
  const people = [...DEFAULT_PEOPLE, ...process.argv.slice(2)];

  console.log('\nFAME DETECTOR BENCHMARK');
  console.log('='.repeat(70));

  const results = [];

  for (const fullName of people) {
    process.stdout.write(`Analyzing ${fullName}... `);

    const result = await analyze(fullName);
    results.push(result);

    console.log(
      `${result.status} (${result.score ?? '-'}, ${result.duration})`
    );
  }

  console.log('\nRESULTS\n');
  console.table(results);

  const errors = results.filter((r) => r.status === 'ERROR');
  if (errors.length > 0) {
    console.log(`\n${errors.length} request(s) failed:\n`);
    for (const error of errors) {
      console.log(`  ${error.name}: ${error.error}`);
    }
  }
}

main();
