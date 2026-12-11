// Builds the daemon package (one bundled CLI) and the extension (an unpacked MV2 folder).
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = (name) => JSON.parse(readFileSync(`${root}packages/${name}/package.json`));

export async function buildAll() {
  await Promise.all([buildDaemon(), buildExtension()]);
}

async function buildDaemon() {
  const { version } = pkg("daemon");
  await build({
    entryPoints: [`${root}packages/daemon/src/cli.ts`],
    outfile: `${root}packages/daemon/dist/cli.js`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    // Runtime dependencies stay in node_modules; only workspace code is inlined.
    packages: "external",
    alias: { "@quickbrownfox/protocol": `${root}packages/protocol/src/index.ts` },
    banner: { js: "#!/usr/bin/env node" },
    define: { __QBF_VERSION__: JSON.stringify(version) },
    logLevel: "warning",
  });
  // npm shows the package's own README and LICENSE: copy the repo's.
  for (const file of ["README.md", "LICENSE"]) {
    await cp(`${root}${file}`, `${root}packages/daemon/${file}`);
  }
}

async function buildExtension() {
  const src = `${root}packages/extension/src`;
  const out = `${root}packages/extension/dist`;
  const { version } = pkg("extension");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await build({
    entryPoints: [
      `${src}/background.ts`,
      `${src}/popup.ts`,
      // The Snapshot engine, injected into pages by the background page.
      { in: `${src}/snapshot/content.ts`, out: "snapshot" },
    ],
    outdir: out,
    bundle: true,
    format: "iife",
    target: "firefox142",
    logLevel: "warning",
  });
  const manifest = JSON.parse(await readFile(`${src}/manifest.json`, "utf8"));
  manifest.version = version;
  await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
  for (const file of ["config.json", "popup.html", "popup.css", "icon.svg"]) {
    await cp(`${src}/${file}`, `${out}/${file}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildAll();
}
