/**
 * Compares two semver versions; prereleases sort before their release, and
 * build metadata (`+build.5`) is ignored, as semver says.
 */
export function compareVersions(a: string, b: string): number {
  const [coreA, preA] = splitVersion(a);
  const [coreB, preB] = splitVersion(b);
  const partsA = coreA.split('.').map(Number);
  const partsB = coreB.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA.localeCompare(preB, undefined, { numeric: true });
}

/** `1.2.3-rc-1+build` → `['1.2.3', 'rc-1']`. */
function splitVersion(version: string): [string, string | undefined] {
  const withoutBuild = version.replace(/^v/, '').split('+', 1)[0] ?? '';
  const dash = withoutBuild.indexOf('-');
  return dash === -1 ? [withoutBuild, undefined] : [withoutBuild.slice(0, dash), withoutBuild.slice(dash + 1)];
}
