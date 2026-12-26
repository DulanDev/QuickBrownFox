// Renders the README pictures with headless Firefox.
//
// Each docs/assets/src/<name>.html becomes docs/assets/<name>.png and docs/assets/<name>-dark.png,
// 1760 px wide: 880 CSS px at zoom 2. Run `node scripts/readme-images.mjs [name...]`.
// A card in `transparent` has no background: it is also drawn on black, for cut-out.mjs.
// Set QBF_FIREFOX to choose the Firefox binary.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cutOut } from "./cut-out.mjs";

// Not spawnSync: this process serves the page Firefox loads.
const run = promisify(execFile);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sources = join(root, "docs/assets/src");
const out = join(root, "docs/assets");

const firefox =
  process.env.QBF_FIREFOX ??
  ["/Applications/Firefox.app/Contents/MacOS/firefox", "/usr/bin/firefox"].find((path) => existsSync(path)) ??
  "firefox";

const transparent = ["hero"];

const wanted = process.argv.slice(2);
const cards = readdirSync(sources)
  .filter((file) => file.endsWith(".html"))
  .map((file) => file.slice(0, -".html".length))
  .filter((name) => wanted.length === 0 || wanted.includes(name));

// Serve only the card sources and the fonts, on loopback. Each card reports its height to /size.
let reported;
const allowed = ["/docs/assets/src/", "/node_modules/@fontsource/"];
const types = { ".html": "text/html", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  const path = normalize(decodeURIComponent(url.pathname));
  if (path === "/size") {
    reported = Object.fromEntries(url.searchParams);
    response.writeHead(204).end();
    return;
  }
  if (!allowed.some((prefix) => path.startsWith(prefix))) {
    response.writeHead(404).end();
    return;
  }
  try {
    const body = readFileSync(join(root, path));
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address();

/** One headless Firefox run: a screenshot of the card, at this window size. */
async function screenshot(url, file, width, height) {
  const profile = mkdtempSync(join(tmpdir(), "qbf-readme-"));
  try {
    writeFileSync(
      join(profile, "user.js"),
      ['user_pref("browser.shell.checkDefaultBrowser", false);', 'user_pref("datareporting.policy.dataSubmissionEnabled", false);'].join("\n"),
    );
    await run(firefox, ["--headless", "-no-remote", "-profile", profile, "--screenshot", file, `--window-size=${width},${height}`, url], {
      timeout: 60_000,
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

const width = 1760;
try {
  for (const name of cards) {
    for (const theme of ["light", "dark"]) {
      const shown = `${name}${theme === "dark" ? "-dark" : ""}.png`;
      const file = join(out, shown);
      const url = `http://127.0.0.1:${port}/docs/assets/src/${name}.html${theme === "dark" ? "?theme=dark" : ""}`;
      try {
        // First to learn the card's height, then at that height.
        reported = undefined;
        await screenshot(url, file, width, 800);
        if (!reported) throw new Error("the page reported no height");
        const height = Number(reported.h);
        await screenshot(url, file, width, height);
        if (transparent.includes(name)) {
          const onWhite = readFileSync(file);
          await screenshot(`${url}${theme === "dark" ? "&" : "?"}backdrop=black`, file, width, height);
          writeFileSync(file, cutOut(onWhite, readFileSync(file)));
        }
      } catch (error) {
        throw new Error(`Firefox could not render ${name} (${theme}): ${error.stderr || error.message}`);
      }
      console.log(`docs/assets/${shown}`);
    }
  }
} finally {
  server.close();
}
