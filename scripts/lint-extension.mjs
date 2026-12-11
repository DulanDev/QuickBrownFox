// Lints the built extension as addons.mozilla.org does, and fails on any error
// or warning except the known ones below.
//
// Known: react-dom assigns innerHTML to support `dangerouslySetInnerHTML`, which
// the popup never uses. AMO forbids modified copies of libraries and React 19
// ships no standalone react-dom file, so these warnings stay in the bundle.
// Mention them in the reviewer notes of each AMO submission.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = `${root}packages/extension/dist`;

const KNOWN = [
  {
    code: "UNSAFE_VAR_ASSIGNMENT",
    file: "popup.js",
    // react-dom's dangerouslySetInnerHTML branch.
    source: "domElement.innerHTML = key",
    max: 2,
  },
];

const run = spawnSync(`${root}node_modules/.bin/web-ext`, ["lint", "--source-dir", dist, "--output=json", "--no-config-discovery"], {
  encoding: "utf8",
});
const json = run.stdout.slice(run.stdout.indexOf("{"));
let report;
try {
  report = JSON.parse(json);
} catch {
  console.error(run.stdout, run.stderr);
  throw new Error("web-ext lint gave no JSON report");
}

const lines = new Map();
const sourceLine = (file, line) => {
  if (!lines.has(file)) lines.set(file, readFileSync(`${dist}/${file}`, "utf8").split("\n"));
  return lines.get(file)[line - 1] ?? "";
};

const used = new Map();
const unexpected = report.warnings.filter((warning) => {
  const known = KNOWN.find(
    (k) => k.code === warning.code && k.file === warning.file && sourceLine(warning.file, warning.line).includes(k.source),
  );
  if (!known) return true;
  used.set(known, (used.get(known) ?? 0) + 1);
  return used.get(known) > known.max;
});

const describe = (m) => `  ${m.code} ${m.file ?? ""}${m.line ? `:${m.line}` : ""} ${m.message}`;
if (report.errors.length > 0 || unexpected.length > 0) {
  console.error("web-ext lint found problems:");
  for (const m of [...report.errors, ...unexpected]) console.error(describe(m));
  process.exit(1);
}
const allowed = report.warnings.length;
console.log(`web-ext lint: no errors, no new warnings${allowed ? ` (${allowed} known react-dom warnings allowed)` : ""}.`);
