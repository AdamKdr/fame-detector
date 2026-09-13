const { postJSON, getJSON } = require('../utils/http');
const log = require('../utils/logger');
const config = require('../src/config');

/**
 * Pull the first JSON object out of a model response.
 *
 * Even with `format: "json"`, small models like to wrap the object in a
 * sentence. JSON.parse on the raw string is therefore too fragile.
 */
function extractJSON(text) {
  if (typeof text !== 'string') {
    throw new Error('Ollama returned no text.');
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');

  if (start === -1 || end <= start) {
    throw new Error('Ollama response contained no JSON object.');
  }

  return JSON.parse(text.slice(start, end + 1));
}

/**
 * Cap how many generate calls may be in flight at once.
 *
 * Ollama answers generation requests serially: measured on 2026-09-09, eight
 * concurrent calls took 56.8s and eight sequential calls took 53.0s for the
 * same work. So concurrency buys no throughput here - it only deepens the
 * queue, and a deep enough queue pushes requests past the timeout, where the
 * retry logic made it worse by re-queueing them behind the same backlog.
 *
 * `limitOf` is read per call rather than captured once, so a test can change
 * `config.ollama.maxConcurrency` and have it take effect.
 */
function createLimiter(limitOf) {
  let active = 0;
  const queue = [];

  /** Free a slot and wake the longest-waiting caller, if any. */
  function done() {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  }

  return function run(task) {
    if (active >= limitOf()) {
      return new Promise((resolve) => {
        queue.push(resolve);
      }).then(() => run(task));
    }

    active += 1;
    return Promise.resolve().then(task).finally(done);
  };
}

const withSlot = createLimiter(() =>
  Math.max(1, config.ollama.maxConcurrency || 1)
);

async function isOllamaAvailable() {
  if (!config.ollama.enabled) return false;

  const base = config.ollama.url.replace(/\/api\/generate$/, '');
  const result = await getJSON(`${base}/api/tags`, {
    timeout: 3000,
    label: 'Ollama health check'
  });

  return result.ok;
}

/**
 * Ask the local model for a JSON verdict.
 * Throws on failure - callers decide how to fall back.
 */
async function askOllama(prompt) {
  if (!config.ollama.enabled) {
    throw new Error('Ollama is disabled (OLLAMA_ENABLED=false).');
  }

  const result = await withSlot(() =>
    postJSON(config.ollama.url, {
      data: {
        model: config.ollama.model,
        prompt,
        stream: false,
        format: 'json',
        options: {
          temperature: 0,
          num_predict: 300
        }
      },
      timeout: config.ollama.timeoutMs,
      // No retries: a timed-out generation would only be queued again behind
      // the backlog that timed it out. Both callers fall back
      // deterministically, so there is no verdict lost by giving up.
      retries: config.ollama.maxRetries,
      label: `Ollama ${config.ollama.model}`
    })
  );

  if (!result.ok) {
    throw new Error(
      `Ollama request failed: ${result.error?.message || 'unknown error'}`
    );
  }

  return extractJSON(result.data?.response);
}

/**
 * Non-throwing variant used in the hot path: if the model is unreachable we
 * keep going with the deterministic signals instead of failing the request.
 */
async function safeAskOllama(prompt) {
  try {
    const parsed = await askOllama(prompt);
    return { ok: true, data: parsed, error: null };
  } catch (error) {
    log.warn(`Ollama unavailable: ${error.message}`);
    return { ok: false, data: null, error: error.message };
  }
}

module.exports = {
  askOllama,
  safeAskOllama,
  isOllamaAvailable,
  extractJSON
};
