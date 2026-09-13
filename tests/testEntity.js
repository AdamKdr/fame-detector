/**
 * Manual smoke test for identity resolution against the LIVE Wikidata API.
 *
 *   npm run check:entity -- "The Rock"
 *
 * The old version of this file called resolvePerson() with the wrong
 * arguments (2 instead of 4, and Wikipedia-shaped data in the Wikidata
 * slot), so it always printed "not_found" no matter what.
 */
require('dotenv').config();

const { searchWikidataPeople } = require('../services/wikidata');
const { searchWikipedia } = require('../services/wikipedia');
const { searchPerson } = require('../services/search');
const { resolvePerson } = require('../services/entityResolver');

async function main() {
  const name = process.argv.slice(2).join(' ') || 'The Rock';

  console.log(`\nResolving: ${name}\n`);

  const [wikidata, wikipedia, search] = await Promise.all([
    searchWikidataPeople(name),
    searchWikipedia(name),
    searchPerson(name)
  ]);

  console.log(
    `Wikidata: ${wikidata.results.length} hits, ` +
      `${wikidata.people.length} human`
  );

  for (const person of wikidata.people.slice(0, 5)) {
    console.log(
      `  - ${person.label} (${person.id}) ` +
        `[${person.sitelinksCount} editions] ${person.description}` +
        `${person.professions.length ? ` :: ${person.professions.join(', ')}` : ''}`
    );
  }

  const identity = await resolvePerson(name, wikidata, wikipedia, search);

  console.log('\nIdentity:\n');
  console.log(JSON.stringify(identity, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
