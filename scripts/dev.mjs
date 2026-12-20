// `pnpm dev`: for working on the extension. It runs a Firefox with its own
// profile, the extension, and a Daemon with its own home folder and port, so
// it never touches your own Firefox profile or Daemon. Every change to the
// extension's source rebuilds it, and Firefox reloads the extension.
//
// The profile and home live in `.dev/` (git-ignored), so the dev Firefox stays
// paired between runs. Delete `.dev/` to start over.
import { context } from "esbuild";
import webExt from "web-ext";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  buildDaemon,
  daemonPorts,
  extensionOut,
  extensionScripts,
  extensionSrc,
  extensionStaticFiles,
  writeExtensionFiles,
} from "./build.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const devDir = `${root}.dev`;
const profileDir = `${devDir}/profile`;
const cli = `${root}packages/daemon/dist/cli.js`;

// Not a default port, so a Daemon of your own keeps its port.
process.env.QUICKBROWNFOX_PORT ||= "8099";
process.env.QUICKBROWNFOX_HOME ||= `${devDir}/home`;
const ports = daemonPorts();
const home = process.env.QUICKBROWNFOX_HOME;

await mkdir(profileDir, { recursive: true });
await mkdir(home, { recursive: true, mode: 0o700 });
await buildDaemon();

// The extension: esbuild rebuilds the scripts, and the other files are copied
// again when they change.
await rm(extensionOut, { recursive: true, force: true });
await mkdir(extensionOut, { recursive: true });
// One save can fire several events: copy one at a time, so two copies never race.
let writing = Promise.resolve();
const writeFiles = () =>
  (writing = writing.then(() => writeExtensionFiles(ports)).catch((error) => console.error(error)));
const scripts = await context({
  ...extensionScripts,
  plugins: [
    {
      name: "extension-files",
      setup(build) {
        build.onEnd(async (result) => {
          if (result.errors.length === 0) await writeFiles();
        });
      },
    },
  ],
});
await scripts.rebuild();
await scripts.watch();
const copied = new Set([...extensionStaticFiles, "manifest.json", "config.json"]);
const sourceWatcher = watch(extensionSrc, (_event, file) => {
  if (file && copied.has(file)) writeFiles();
});

const daemon = startDaemon();

const runner = await webExt.cmd.run(
  {
    sourceDir: extensionOut,
    firefox: process.env.QBF_FIREFOX ?? "firefox",
    firefoxProfile: profileDir,
    keepProfileChanges: true,
    pref: {
      // web-ext installs a temporary add-on, which Firefox removes on exit. Keep its
      // storage and its moz-extension:// address, so the next run stays paired and
      // a popup.html tab you bookmarked still opens.
      "extensions.webextensions.keepStorageOnUninstall": true,
      "extensions.webextensions.keepUuidOnUninstall": true,
    },
    startUrl: ["about:debugging#/runtime/this-firefox"],
  },
  { shouldExitProgram: false },
);

console.log(`
QuickBrownFox dev
  Extension: ${extensionOut} (rebuilt and reloaded on every change)
  Daemon:    home ${home}, extension port ${ports.join(" or ")}${daemon ? "" : " (already running)"}
  Profile:   ${profileDir}

To connect an AI app to this dev Daemon, give it this MCP server:
  command: ${process.execPath}
  args:    ["${cli}"]
  env:     {"QUICKBROWNFOX_HOME": "${home}", "QUICKBROWNFOX_PORT": "${ports.join()}"}

Press Ctrl+C or close Firefox to stop.
`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  sourceWatcher.close();
  await scripts.dispose();
  daemon?.kill();
  await runner.exit().catch(() => {});
  process.exit(0);
}
runner.registerCleanup(stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

/**
 * Starts the dev Daemon, unless one is already up for this home folder (an App
 * started it). Its log goes to `daemon.log` in the home folder, as usual.
 */
function startDaemon() {
  const infoPath = `${home}/daemon.json`;
  if (existsSync(infoPath)) {
    const { pid } = JSON.parse(readFileSync(infoPath, "utf8"));
    try {
      process.kill(pid, 0);
      return undefined;
    } catch {
      // Not running: a stale file.
    }
  }
  const child = spawn(process.execPath, [cli, "daemon"], { env: process.env, stdio: "inherit" });
  child.on("exit", (code) => {
    if (!stopping && code !== 0) console.error(`the dev Daemon exited (code ${code}); see the output above`);
  });
  return child;
}
