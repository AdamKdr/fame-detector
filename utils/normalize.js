/**
 * Name handling helpers shared by the whole project.
 */

/** Trim + collapse internal whitespace. Safe for display. */
function normalizeName(name) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('A non-empty person name is required.');
  }

  return name.trim().replace(/\s+/g, ' ');
}

/**
 * Aggressive comparison key:
 * lowercase, accent-free, punctuation-free, single-spaced.
 * "José  Álvarez!" and "jose alvarez" produce the same key.
 */
function nameKey(name) {
  if (!name) return '';

  return String(name)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameTokens(name) {
  const key = nameKey(name);
  return key === '' ? [] : key.split(' ');
}

/** "Elon Reeve Musk" -> { firstName: "Elon", lastName: "Reeve Musk" } */
function splitFullName(fullName) {
  const parts = normalizeName(fullName).split(' ');

  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }

  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' ')
  };
}

/** Exact match on the comparison key. */
function namesMatch(a, b) {
  const ka = nameKey(a);
  const kb = nameKey(b);

  return ka !== '' && ka === kb;
}

/**
 * True when any of `variants` matches `target`.
 * Used to compare an input name against a label + alias list.
 */
function matchesAny(target, variants) {
  const key = nameKey(target);
  if (!key || !Array.isArray(variants)) return false;

  return variants.some((variant) => nameKey(variant) === key);
}

module.exports = {
  normalizeName,
  nameKey,
  nameTokens,
  splitFullName,
  namesMatch,
  matchesAny
};
