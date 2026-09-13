/**
 * End-to-end smoke test that bypasses HTTP and exercises the analysis
 * pipeline directly. Useful in environments where localhost is proxied.
 *
 *   npm run smoke
 *   npm run smoke -- "Ada Lovelace" "The Rock"
 */
const { analyzePerson } = require('../api/server');

const DEFAULTS = [
  'Cristiano Ronaldo',
  'The Rock',
  'Taylor Swift',
  'Saad Lamjarred',
  'Adam Koudri'
];

function toParts(fullName) {
  const parts = fullName.trim().split(/\s+/);
  return [parts[0], parts.slice(1).join(' ')];
}

async function main() {
  const names = [...DEFAULTS, ...process.argv.slice(2)];
  const rows = [];

  for (const fullName of names) {
    const [first, last] = toParts(fullName);

    // Be polite to the Wikimedia APIs between people.
    if (rows.length > 0) await new Promise((r) => setTimeout(r, 1500));

    if (!last) {
      console.warn(`Skipping "${fullName}" - needs a first and last name.`);
      continue;
    }

    try {
      const r = await analyzePerson(first, last);

      rows.push({
        input: r.input.fullName,
        status: r.status,
        resolved: r.person ? r.person.canonicalName : '-',
        conf: r.person ? r.person.confidence : '-',
        score: r.fame ? r.fame.score : null,
        class: r.fame ? r.fame.classification : '-',
        coverage: r.fame ? r.fame.coverage : null,
        degraded: r.fame ? r.fame.degradedSources.join(',') || '-' : '-',
        verdict: r.decision ? r.decision.action : '-',
        via: r.meta ? r.meta.resolution : '-',
        ms: r.meta ? r.meta.durationMs : 0
      });

      if (r.person && r.person.profession.length > 0) {
        console.log(
          `  ${r.person.canonicalName}: ${r.person.profession.join(', ')}`
        );
      }
    } catch (error) {
      rows.push({ input: fullName, status: `CRASH: ${error.message}` });
    }
  }

  console.log('\nSMOKE RESULTS\n');
  console.table(rows);

  const crashes = rows.filter((r) => r.status.startsWith('CRASH'));
  if (crashes.length > 0) process.exitCode = 1;
}

main();
