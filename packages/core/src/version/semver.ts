const PLAIN_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
  readonly build: readonly string[];
  readonly value: string;
}

export function parsePlainSemVer(value: unknown): SemVer {
  if (typeof value !== "string") throw new TypeError("Version must be a string");
  const match = PLAIN_SEMVER.exec(value);
  if (match === null) throw new TypeError("Version must be plain SemVer without a leading v");
  const prerelease = match[4] === undefined ? [] : match[4].split(".");
  const build = match[5] === undefined ? [] : match[5].split(".");
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build,
    value,
  };
}

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareSemVer(left: SemVer, right: SemVer): number {
  for (const [leftPart, rightPart] of [
    [left.major, right.major],
    [left.minor, right.minor],
    [left.patch, right.patch],
  ] as const) {
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length > 0) return 1;
  if (left.prerelease.length > 0 && right.prerelease.length === 0) return -1;
  for (
    let index = 0;
    index < Math.max(left.prerelease.length, right.prerelease.length);
    index += 1
  ) {
    const leftIdentifier = left.prerelease[index];
    const rightIdentifier = right.prerelease[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;
    const compared = compareIdentifiers(leftIdentifier, rightIdentifier);
    if (compared !== 0) return compared < 0 ? -1 : 1;
  }
  return 0;
}

export function isSemVerAtLeast(candidate: string, current: string): boolean {
  return compareSemVer(parsePlainSemVer(candidate), parsePlainSemVer(current)) >= 0;
}
