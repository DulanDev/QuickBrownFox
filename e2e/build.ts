// vitest globalSetup: build what the e2e tests run, exactly as it ships.
// @ts-expect-error: plain ESM build script without types.
import { buildAll } from "../scripts/build.mjs";

export default async function setup() {
  await buildAll();
}
