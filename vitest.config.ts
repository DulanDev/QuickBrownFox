import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "e2e",
          include: ["e2e/**/*.test.ts"],
          globalSetup: ["e2e/build.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // Each test launches its own Firefox; keep them one at a time.
          fileParallelism: false,
        },
      },
    ],
  },
});
