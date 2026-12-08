/**
 * Reads and compares version numbers, such as '3.14.0' and '3.14.0-beta.118',
 * by the rules of semantic versioning.
 *
 * The release scripts share this file. It uses only what Node ships with, so
 * the job that publishes can run it without installing the workspace's
 * dependencies.
 */

// The pattern of semver.org for a version, without build metadata such as
// '+build.5'. npm drops build metadata, so npm would hold another version
// than the one a release names.
//
// A number has no leading zero: '0' and '17', not '017'.
const NUMBER = '0|[1-9]\\d*';
// One part of a prerelease, such as 'beta' and '118' in 'beta.118'. It is a
// number, or a word that holds a letter or a hyphen. It is never empty.
const PRERELEASE_PART = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const PRERELEASE = `${PRERELEASE_PART}(?:\\.${PRERELEASE_PART})*`;
const SEMVER = new RegExp(`^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${PRERELEASE}))?$`);

function parseVersion(version) {
  const match = SEMVER.exec(version);
  if (!match) {
    return undefined;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** True for text that is a version, such as '3.14.0' or '3.14.0-beta.118'. */
export function isVersion(text) {
  return parseVersion(text) !== undefined;
}

/**
 * Compares two versions by the semver rules: negative when `a` is lower,
 * positive when it is higher, 0 when they are equal.
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    throw new Error(`Cannot compare the versions "${a}" and "${b}".`);
  }
  for (let i = 0; i < 3; i++) {
    if (left.numbers[i] !== right.numbers[i]) {
      return left.numbers[i] - right.numbers[i];
    }
  }
  // A version with a prerelease part is lower than the same version without one.
  const leftIsPrerelease = left.prerelease.length > 0;
  const rightIsPrerelease = right.prerelease.length > 0;
  if (leftIsPrerelease !== rightIsPrerelease) {
    return leftIsPrerelease ? -1 : 1;
  }
  if (!leftIsPrerelease) {
    return 0; // Neither has one, so the versions are equal.
  }
  // Both have one. Compare the parts in turn: '3.14.0-beta.9' against '3.14.0-beta.10'.
  for (let i = 0; i < Math.max(left.prerelease.length, right.prerelease.length); i++) {
    const [l, r] = [left.prerelease[i], right.prerelease[i]];
    if (l === r) {
      continue;
    }
    // One ran out of parts, and the shorter one is lower: '3.14.0-beta.10' is
    // lower than '3.14.0-beta.10.1'.
    if (l === undefined || r === undefined) {
      return l === undefined ? -1 : 1;
    }
    const [lNumeric, rNumeric] = [/^\d+$/.test(l), /^\d+$/.test(r)];
    // Two numbers compare as numbers: '3.14.0-beta.9' is lower than '3.14.0-beta.10'.
    if (lNumeric && rNumeric) {
      return Number(l) - Number(r);
    }
    // A number is lower than a word: '3.14.0-alpha.1' is lower than '3.14.0-alpha.beta'.
    if (lNumeric !== rNumeric) {
      return lNumeric ? -1 : 1;
    }
    // Two words compare alphabetically: '3.14.0-alpha.1' is lower than '3.14.0-beta.1'.
    return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * True for a version with a prerelease part: '3.14.0-beta.118' is one, and
 * '3.14.0' is not.
 */
export function isPrerelease(version) {
  const parsed = parseVersion(version);
  if (!parsed) {
    throw new Error(`"${version}" is not a version.`);
  }
  return parsed.prerelease.length > 0;
}
