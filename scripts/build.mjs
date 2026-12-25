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

export async function buildDaemon() {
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
  await writeFile(`${root}packages/daemon/README.md`, linksToGitHub(await readFile(`${root}README.md`, "utf8")));
  await cp(`${root}LICENSE`, `${root}packages/daemon/LICENSE`);
}

/**
 * npm reads the README's relative links from packages/daemon, where docs/ and the pictures
 * are not: point them at the repo on GitHub instead, pictures at their raw files.
 */
function linksToGitHub(markdown) {
  const repo = "DulanDev/QuickBrownFox";
  const relative = (path) => !/^([a-z]+:|#|\/)/i.test(path);
  const page = (path) => (relative(path) ? `https://github.com/${repo}/blob/main/${path}` : path);
  const picture = (path) => (relative(path) ? `https://raw.githubusercontent.com/${repo}/main/${path}` : path);
  return markdown
    .replace(/(<(?:img|source)\b[^>]*?\s(?:src|srcset)=")([^"]+)"/g, (_, before, path) => `${before}${picture(path)}"`)
    .replace(/(<a\b[^>]*?\shref=")([^"]+)"/g, (_, before, path) => `${before}${page(path)}"`)
    .replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (_, bang, text, path) => `${bang}[${text}](${bang ? picture(path) : page(path)})`);
}

export async function buildExtension() {
  // Checked before the old build is removed, so a bad value leaves it as it was.
  const ports = daemonPorts();
  await rm(extensionOut, { recursive: true, force: true });
  await mkdir(extensionOut, { recursive: true });
  await build(extensionScripts);
  await writeExtensionFiles(ports);
  if (ports) console.log(`extension built for the Daemon on port ${ports.join(" or ")} (QUICKBROWNFOX_PORT)`);
}

export const extensionSrc = `${root}packages/extension/src`;
export const extensionOut = `${root}packages/extension/dist`;

/** The esbuild options for the extension's scripts. */
export const extensionScripts = {
  entryPoints: [
    `${extensionSrc}/background.ts`,
    // The popup and the welcome page, in React.
    { in: `${extensionSrc}/popup/main.tsx`, out: "popup" },
    // The Snapshot engine, injected into pages by the background page.
    { in: `${extensionSrc}/snapshot/content.ts`, out: "snapshot" },
    // The page hooks (dialogs, console, popups), registered by the background page to run before a page's own scripts.
    { in: `${extensionSrc}/page-hooks/content.ts`, out: "page-hooks" },
  ],
  outdir: extensionOut,
  bundle: true,
  format: "iife",
  target: "firefox142",
  jsx: "automatic",
  // React's production build. Not minified: AMO reviewers read the bundle.
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
};

/** The files the extension ships as they are, copied from its source folder. */
export const extensionStaticFiles = ["popup.html", "popup.css", "welcome.html", "welcome.css", "icon.svg"];

/** Writes the manifest, config and static files next to the built scripts. */
export async function writeExtensionFiles(ports = daemonPorts()) {
  const { version } = pkg("extension");
  const manifest = JSON.parse(await readFile(`${extensionSrc}/manifest.json`, "utf8"));
  manifest.version = version;
  await writeFile(`${extensionOut}/manifest.json`, JSON.stringify(manifest, null, 2));
  for (const file of extensionStaticFiles) {
    await cp(`${extensionSrc}/${file}`, `${extensionOut}/${file}`);
  }
  const config = JSON.parse(await readFile(`${extensionSrc}/config.json`, "utf8"));
  if (ports) config.daemonPorts = ports;
  await writeFile(`${extensionOut}/config.json`, JSON.stringify(config));
}

/**
 * The Daemon ports to build the extension for: `QUICKBROWNFOX_PORT`, the same
 * setting the Daemon reads (one port, or several separated by commas), so a
 * rebuild keeps the extension pointed at it. Unset, the extension looks on the
 * default ports.
 */
export function daemonPorts() {
  const raw = process.env.QUICKBROWNFOX_PORT;
  if (!raw) return undefined;
  const ports = raw.split(",").map(Number);
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`QUICKBROWNFOX_PORT must be a port number, not "${raw}"`);
  }
  return ports;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildAll();
}
