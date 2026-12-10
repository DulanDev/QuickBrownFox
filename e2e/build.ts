// vitest globalSetup: build what the e2e tests run, exactly as it ships.
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error: plain ESM build script without types.
import { buildAll } from "../scripts/build.mjs";

/** Older than this, a qbf- folder belongs to a run that was killed, not one still going. */
const STALE_AFTER_MS = 60 * 60 * 1000;

export default async function setup() {
  await removeStaleTempDirs();
  await buildAll();
}

/**
 * A killed run (Ctrl-C, a timeout, a crashed worker) never reaches
 * harness.close(), so its temporary folders stay behind. Remove them here.
 */
async function removeStaleTempDirs() {
  const dir = tmpdir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_AFTER_MS;
  await Promise.allSettled(
    names
      .filter((name) => name.startsWith("qbf-"))
      .map(async (name) => {
        const path = join(dir, name);
        const info = await stat(path);
        if (info.isDirectory() && info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
      }),
  );
}
