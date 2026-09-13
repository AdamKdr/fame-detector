/**
 * Shared test bootstrap, loaded via `--require` in the npm test script.
 *
 * Two things have to happen before any module under test is required:
 *
 * 1. Proxy env vars must be removed. Axios honours HTTP_PROXY/HTTPS_PROXY,
 *    so on a corporate network (or a sandboxed CI runner) every "mocked"
 *    request would be dialled out to a real proxy host and nock would never
 *    see it. Tests must talk to nock, never to the internet.
 *
 * 2. Timing and noise defaults. Retries are configured at module load time,
 *    so they have to be set before `src/config` is first required. Tests
 *    should wait ~0ms between retries, not the 400ms production default.
 */
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.HTTP_RETRY_BASE_MS = process.env.HTTP_RETRY_BASE_MS || '1';
process.env.OLLAMA_ENABLED = 'false';
// The social signal is opt-in for the tests that cover it; the rest of the
// suite exercises the legacy pipeline so its assertions stay meaningful.
process.env.SOCIAL_ENABLED = 'false';

const PROXY_VARS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
];

for (const name of PROXY_VARS) {
  delete process.env[name];
}
