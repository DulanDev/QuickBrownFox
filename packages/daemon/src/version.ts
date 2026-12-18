declare const __QBF_VERSION__: string;

/** The package version, set at build time. */
export const VERSION: string = typeof __QBF_VERSION__ === "string" ? __QBF_VERSION__ : "0.0.0-dev";

/**
 * Whether version `a` is newer than `b`. Only then does a forwarder replace a
 * running Daemon: one of the same version, a newer one, or one whose version
 * can't be read stays. A prerelease is older than its release; two
 * prereleases of one release count as the same.
 */
export function isNewer(a: string, b: string): boolean {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i]! > right[i]!;
  }
  return false;
}

/** Major, minor, patch, then 1 for a release or 0 for a prerelease. */
function parseVersion(version: unknown): number[] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(String(version));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1] : undefined;
}
