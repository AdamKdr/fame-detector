/**
 * Tests for scripts/check-secrets.js.
 *
 * Fixture credentials are assembled from fragments so that this file never
 * contains a credential-shaped literal. Otherwise the scanner would flag its
 * own test suite the first time the pre-commit hook handed it a staged file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scanFile, mask, isPlaceholder } = require('../scripts/check-secrets');

const AWS_KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';
const OPENAI_KEY = 'sk-' + 'abcdefghijklmnopqrstuvwxyz012345';
const JWT = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
  'dQw4w9WgXcQ7Kx9vfJA'
].join('.');
const PEM = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');

/** Write `content` to a throwaway file, scan it, then clean up. */
function scanContent(content, name = 'fixture.txt') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-'));
  const file = path.join(dir, name);

  fs.writeFileSync(file, content);

  try {
    return scanFile(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('detects an AWS access key id', () => {
  const found = scanContent(`aws_key = "${AWS_KEY}"`);

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'aws-access-key');
  assert.equal(found[0].line, 1);
});

test('detects an OpenAI-style key', () => {
  const found = scanContent(`openai: "${OPENAI_KEY}"`);

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'openai-key');
});

test('detects a PEM private key block', () => {
  const found = scanContent(PEM);

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'private-key');
});

test('detects a JSON Web Token', () => {
  const found = scanContent(`Authorization: Bearer ${JWT}`);

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'jwt');
});

test('detects a long literal assigned to a key-ish name', () => {
  // The literal below is the fixture under test, not a real credential.
  const found = scanContent(
    `const config = { apiKey: "abcdef1234567890ABCD" };` // pragma: allow-secret
  );

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'assigned-secret');
});

test('documentation placeholders are not reported', () => {
  const found = scanContent(`
SERPAPI_KEY=your_key_here
apiKey = "your_secret_key_here"
token = "replace_me_with_a_real_token_please"
`);

  assert.deepEqual(
    found,
    [],
    `placeholders should not be flagged: ${JSON.stringify(found)}`
  );
});

test('a documented false positive can be silenced on its own line', () => {
  const found = scanContent(`aws_key = "${AWS_KEY}"; // pragma: allow-secret`);

  assert.deepEqual(found, [], 'the allow pragma should suppress the finding');
});

test('the suppressed line does not silence the rest of the file', () => {
  const found = scanContent(
    [
      `aws_key = "${AWS_KEY}"; // pragma: allow-secret`,
      `openai: "${OPENAI_KEY}"`
    ].join('\n')
  );

  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'openai-key');
  assert.equal(found[0].line, 2, 'the line number must point at the real hit');
});

test('mask never reveals the secret', () => {
  const masked = mask(OPENAI_KEY);

  assert.ok(masked.length < OPENAI_KEY.length);
  assert.ok(
    !masked.includes('abcdefghijklmnopqrstuvwxyz'),
    'the masked value must not contain the secret body'
  );
  assert.match(masked, /\*/);
});

test('isPlaceholder recognises documentation values', () => {
  assert.equal(isPlaceholder('your_key_here'), true);
  assert.equal(isPlaceholder('CHANGE_ME'), true);
  assert.equal(isPlaceholder('abcdef1234567890ABCD'), false);
});

test('binary files are skipped instead of scanned', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-'));
  const file = path.join(dir, 'logo.png');

  // A NUL byte is what marks a file as binary to this scanner.
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, AWS_KEY]));

  try {
    assert.deepEqual(scanFile(file), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean file produces no findings', () => {
  const found = scanContent(`
const config = require("../src/config");
const key = process.env.SERPAPI_KEY;
module.exports = { config, key };
`);

  assert.deepEqual(found, []);
});

test('the scanner does not flag its own source', () => {
  // Its rules contain fragments like "sk-" and "AKIA" as regex source; if
  // those were ever arranged so the scanner matched itself, every run would
  // report a false positive on the tool that is supposed to prevent them.
  const found = scanFile(
    path.join(__dirname, '..', 'scripts', 'check-secrets.js')
  );

  assert.deepEqual(
    found,
    [],
    `the scanner matched itself: ${JSON.stringify(found)}`
  );
});

test('an unreadable path yields no findings rather than throwing', () => {
  assert.deepEqual(
    scanFile(path.join(os.tmpdir(), 'definitely-not-here.js')),
    []
  );
});
