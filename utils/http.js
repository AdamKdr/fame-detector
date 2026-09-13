const axios = require('axios');

const config = require('../src/config');
const log = require('./logger');

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EAI_AGAIN'
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryable(error, attempt, retries = config.httpMaxRetries) {
  if (attempt >= retries) return false;

  if (error.code && RETRYABLE_CODES.has(error.code)) return true;

  return RETRYABLE_STATUS.has(error.response?.status);
}

/**
 * Every outbound call goes through here so that:
 *  - a timeout is always set (axios has none by default),
 *  - transient failures (Wikimedia 429s are common when analysing in bulk)
 *    are retried with exponential backoff,
 *  - a permanent failure is logged and returned as { ok: false } instead of
 *    throwing, so one dead API cannot abort the whole analysis.
 */
async function request(method, url, options = {}) {
  const {
    params,
    data,
    headers = {},
    timeout = config.httpTimeoutMs,
    label = url,
    fallback = null,
    // Per-call override. Ollama passes 0: retrying a timeout only re-queues
    // the same request behind the same backlog, and its callers already have
    // a deterministic fallback.
    retries = config.httpMaxRetries
  } = options;

  let attempt = 0;
  let lastError = null;

  while (true) {
    attempt += 1;

    try {
      const response = await axios.request({
        method,
        url,
        params,
        data,
        timeout,
        headers: {
          'User-Agent': config.userAgent,
          Accept: 'application/json',
          ...headers
        }
      });

      if (attempt > 1) {
        log.debug(`${label} succeeded on attempt ${attempt}`);
      }

      return { ok: true, data: response.data, error: null };
    } catch (error) {
      lastError = error;

      if (!isRetryable(error, attempt, retries)) break;

      const delay =
        config.httpRetryBaseMs * 2 ** (attempt - 1) +
        Math.floor(Math.random() * 150);

      log.debug(
        `${label} attempt ${attempt} failed with ${error.response?.status || error.code}; ` +
          `retrying in ${delay}ms`
      );

      await sleep(delay);
    }
  }

  const status = lastError.response?.status;
  const detail =
    lastError.response?.data?.error?.message ||
    lastError.response?.data?.message ||
    lastError.response?.data?.error ||
    lastError.code ||
    lastError.message;

  log.warn(
    `${label} failed after ${attempt} attempt(s)` +
      `${status ? ` [${status}]` : ''}: ${detail}`
  );

  return {
    ok: false,
    data: fallback,
    error: { status: status || null, message: String(detail) }
  };
}

function getJSON(url, options) {
  return request('get', url, options);
}

function postJSON(url, options) {
  return request('post', url, options);
}

module.exports = { getJSON, postJSON, request };
