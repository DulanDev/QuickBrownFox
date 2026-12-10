import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { startHarness } from "./harness.ts";

/** How many folders in the temp folder start with each prefix. */
async function countTempDirs() {
  const names = await readdir(tmpdir());
  return {
    firefoxProfile: names.filter((n) => n.startsWith("firefox-profile")).length,
    qbf: names.filter((n) => n.startsWith("qbf-")).length,
  };
}

describe("the harness cleans up", () => {
  it("leaves no temporary folders behind, including Firefox's profile", async () => {
    const before = await countTempDirs();

    const harness = await startHarness();
    try {
      const firefox = await harness.launchFirefox();
      await firefox.openTab(harness.fixtureUrl("/"));
    } finally {
      await harness.close();
    }

    expect(await countTempDirs()).toEqual(before);
  });
});
