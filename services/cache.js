const config = require('../src/config');
const log = require('../utils/logger');

const store = new Map();

/**
 * Tiny in-process TTL cache.
 *
 * The point is API-quota protection: SerpAPI's free tier is 100 calls/month,
 * and one analysis can otherwise burn 2-3 of them.
 */
function get(key) {
  if (!config.cacheEnabled) return undefined;

  const hit = store.get(key);
  if (!hit) return undefined;

  if (Date.now() > hit.expiresAt) {
    store.delete(key);
    return undefined;
  }

  log.debug(`cache hit ${key}`);
  return hit.value;
}

function set(key, value, ttl = config.cacheTtlMs) {
  if (!config.cacheEnabled) return value;

  store.set(key, {
    value,
    expiresAt: Date.now() + ttl
  });

  return value;
}

function stats() {
  return { size: store.size, enabled: config.cacheEnabled };
}

function clear() {
  store.clear();
}

module.exports = { get, set, stats, clear };
