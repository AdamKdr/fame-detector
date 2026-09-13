#!/usr/bin/env node
/**
 * Secret scanner.
 *
 * Scans git-tracked files for credentials that must never reach version
 * control. Run it with no arguments to check the whole repo, or pass paths
 * (as lint-staged does) to check only what is about to be committed.
 *
 *   npm run check:secrets
 *   node scripts/check-secrets.js services/news.js api/server.js
 *
 * Exit code 0 = clean, 1 = a secret was found. This is deliberately wired
 * into the pre-commit hook so a leaked key cannot be committed by accident.
 *
 * Suppress a false positive on a single line with:
 *   const demo = "AKIAIOSFODNN7EXAMPLE"; // pragma: allow-secret
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ALLOW_PRAGMA = /pragma:\s*allow-secret/i;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'coverage',
  'dist',
  'build'
]);

// Files whose whole purpose is to hold non-secret text.
const SKIP_FILES = new Set([
  'package-lock.json',
  'result.json',
  'scripts/check-secrets.js', // self: holds patterns, not credentials
  '.env' // handled separately as an advisory, see main()
]);

const BINARY_EXT =
  /\.(png|jpe?g|gif|ico|webp|pdf|zip|gz|tgz|woff2?|ttf|otf|eot|exe|dll|so|dylib|map|mp4|webm|db|sqlite)$/i;

const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Values that are obviously documentation placeholders rather than keys.
 * Without this, every README example trips the generic rule.
 */
const PLACEHOLDER =
  /^(?:your|my|the|some|xxx+|change[_-]?me|placeholder|example|sample|dummy|test|todo|replace|foo|bar|<|redacted|insert)/i;

const RULES = [
  {
    id: 'aws-access-key',
    description: 'AWS access key id',
    pattern: /\b((?:A3T[A-Z0-9]|AKIA|ABIA|ACCA|ASIA)[A-Z0-9]{16})\b/g
  },
  {
    id: 'openai-key',
    description: 'OpenAI API key',
    pattern: /\b(sk-[A-Za-z0-9_-]{20,})\b/g
  },
  {
    id: 'github-token',
    description: 'GitHub token',
    pattern: /\b(gh[pousr]_[A-Za-z0-9]{36,})\b/g
  },
  {
    id: 'slack-token',
    description: 'Slack token',
    pattern: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g
  },
  {
    id: 'google-api-key',
    description: 'Google API key',
    pattern: /\b(AIza[0-9A-Za-z_-]{35})\b/g
  },
  {
    id: 'private-key',
    description: 'PEM private key block',
    pattern: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)/g
  },
  {
    id: 'jwt',
    description: 'JSON Web Token',
    pattern:
      /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g
  },
  {
    id: 'long-hex-secret',
    description: '32/40/64-char hex string next to a key-ish name',
    pattern:
      /(?:api[_-]?key|apikey|secret|token|password|passwd|pwd|auth)\s*[:=]\s*["']?([a-f0-9]{32,64})["']?/gi
  },
  {
    id: 'assigned-secret',
    description: 'A long credential-looking literal assigned to a key-ish name',
    // Case-insensitive on purpose: apiKey, API_KEY and api_key are all common
    // and a rule that only catches one spelling is a rule that gets bypassed.
    pattern:
      /(?:api[_-]?key|apikey|api[_-]?secret|secret[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd)\s*[:=]\s*["']([A-Za-z0-9_-]{20,})["']/gi
  }
];

/**
 * Never print the secret. Show just enough for the author to recognise which
 * line it is on: a short prefix plus the length.
 */
function mask(value) {
  const trimmed = String(value);
  if (trimmed.length <= 8) return '*'.repeat(trimmed.length);
  return `${trimmed.slice(0, 4)}${'*'.repeat(10)} (${trimmed.length} chars)`;
}

function isPlaceholder(value) {
  if (PLACEHOLDER.test(value)) return true;
  // "your_key_here" - lowercase words with no digits is not a credential.
  return /^[a-z_]+$/.test(value);
}

function looksBinary(buffer) {
  const probe = buffer.subarray(0, 8000);
  for (const byte of probe) {
    if (byte === 0) return true;
  }
  return false;
}

function scanFile(file) {
  const findings = [];

  let buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return findings;
  }

  if (buffer.length === 0 || buffer.length > MAX_BYTES) return findings;
  if (looksBinary(buffer)) return findings;

  const text = buffer.toString('utf8');
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    if (ALLOW_PRAGMA.test(line)) return;

    for (const rule of RULES) {
      // Reset lastIndex: these regexes are module-level and stateful with /g.
      rule.pattern.lastIndex = 0;

      let match;
      while ((match = rule.pattern.exec(line)) !== null) {
        const value = match[1] || match[0];

        if (!isPlaceholder(value)) {
          findings.push({
            file,
            line: index + 1,
            rule: rule.id,
            description: rule.description,
            masked: mask(value)
          });
        }

        // Guard against a zero-length match spinning forever.
        if (match.index === rule.pattern.lastIndex) rule.pattern.lastIndex += 1;
      }
    }
  });

  return findings;
}

function shouldSkip(relativePath) {
  if (SKIP_FILES.has(relativePath)) return true;
  if (BINARY_EXT.test(relativePath)) return true;

  const parts = relativePath.split(/[/\\]/);
  return parts.some((part) => SKIP_DIRS.has(part));
}

/** Every file git knows about - so ignored files are out of scope by design. */
function trackedFiles() {
  try {
    const output = execFileSync('git', ['ls-files', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });

    return output.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** Fallback for when this is not a git checkout (CI tarballs, etc). */
function walkFiles(root, collected = []) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;

    const full = path.join(root, entry.name);

    if (entry.isDirectory()) {
      walkFiles(full, collected);
    } else if (entry.isFile()) {
      collected.push(path.relative(process.cwd(), full));
    }
  }

  return collected;
}

/**
 * A `.env` that git is tracking is the single most likely way a real key
 * escapes, so it gets its own explicit check rather than relying on the
 * file scan (whose value may be a placeholder).
 */
function checkEnvIsIgnored() {
  try {
    const listed = execFileSync(
      'git',
      ['ls-files', '--error-unmatch', '.env'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }
    );

    if (listed.trim() !== '') {
      return [
        {
          file: '.env',
          line: 0,
          rule: 'env-tracked',
          description:
            '.env is tracked by git. Untrack it (git rm --cached .env) and rotate every key in it.',
          masked: ''
        }
      ];
    }
  } catch {
    // --error-unmatch exits non-zero when the file is not tracked. Correct.
  }

  return [];
}

/**
 * Advisory only - deliberately does NOT fail the build.
 *
 * A git-ignored .env cannot leak through a commit, so blocking on it would
 * make this check permanently red and train everyone to ignore it. But real
 * keys sitting in a working copy (especially a cloud-synced folder) are
 * still worth saying out loud, once, at the end of a full-repo scan.
 */
function warnAboutLocalEnv() {
  if (!fs.existsSync('.env')) return;

  const found = scanFile('.env');
  if (found.length === 0) return;

  console.error(
    `\n  note: .env contains ${found.length} credential-looking value(s).`
  );
  console.error(
    '  It is git-ignored so it will not be committed, but treat any key in'
  );
  console.error(
    '  it as compromised if the folder was ever synced or shared.\n'
  );
}

function main() {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
  const targets = args.length > 0 ? args : trackedFiles() || walkFiles('.');

  const files = targets
    .map((target) => target.replace(/\\/g, '/'))
    .filter((relative) => !shouldSkip(relative))
    .filter((relative) => {
      try {
        return fs.statSync(relative).isFile();
      } catch {
        return false;
      }
    });

  const findings = [];
  for (const file of files) {
    findings.push(...scanFile(file));
  }

  if (args.length === 0) {
    findings.push(...checkEnvIsIgnored());
    warnAboutLocalEnv();
  }

  if (findings.length > 0) {
    console.error(`\n  ${findings.length} potential secret(s) found:\n`);

    for (const finding of findings) {
      const where =
        finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;

      console.error(`  ${where}`);
      console.error(`    [${finding.rule}] ${finding.description}`);
      if (finding.masked) console.error(`    value: ${finding.masked}`);
      console.error('');
    }

    console.error(
      '  If this is a false positive, append  // pragma: allow-secret\n'
    );

    process.exitCode = 1;
    return;
  }

  console.log(`  no secrets detected (${files.length} files scanned)`);
}

if (require.main === module) {
  main();
}

module.exports = { scanFile, mask, isPlaceholder, RULES };
