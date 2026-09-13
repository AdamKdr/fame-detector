/**
 * Manual smoke test for the local Ollama model.
 *
 *   npm run check:ollama
 */
const {
  askOllama,
  isOllamaAvailable,
  extractJSON
} = require('../services/ollama');
const config = require('../src/config');

async function main() {
  console.log(`Ollama: ${config.ollama.url} (${config.ollama.model})`);

  const available = await isOllamaAvailable();

  if (!available) {
    console.error(
      `Ollama is not reachable at ${config.ollama.url}.\n` +
        'Start it with `ollama serve`, or set OLLAMA_ENABLED=false to skip it.'
    );
    return;
  }

  console.log('Ollama is reachable.\n');

  const result = await askOllama(`
You are a helpful assistant.

Return JSON describing this person:
- name
- profession
- famous (boolean)

Analyze: Cristiano Ronaldo
`);

  console.log(JSON.stringify(result, null, 2));

  // Prove the extractor works even when the model adds chatter.
  const parsed = extractJSON(
    `Here is the answer:\n${JSON.stringify(result)}\nDone.`
  );

  console.log('\nRe-parsed through extractJSON:', parsed);
}

main().catch((error) => {
  console.error(error.response?.data || error.message);
  process.exitCode = 1;
});
