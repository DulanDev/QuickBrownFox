/**
 * `npx @dulanh/quickbrownfox setup`: adds QuickBrownFox to the user's Apps. It shows each
 * change and makes it only after a yes. It never prints an entry that isn't ours: other
 * servers' entries can hold secrets. So an App command's own output isn't shown either.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { readConfigFile, writeConfigFile } from "./config-file.ts";
import { addEntry, isObject, parseConfig, type JsonObject } from "./config-json.ts";
import { ENTRY_NAME, findApps, runsQuickBrownFox, type AppCommand, type SetupApp } from "./setup-apps.ts";

const ADD_ON_URL = "https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/";
const COMMAND_TIMEOUT_MS = 60_000;

const say = (text = "") => console.log(text);
const indent = (text: string) => text.replace(/^(?=.)/gm, "  ");

export async function runSetup(): Promise<void> {
  const apps = findApps();
  const found = apps.filter((app) => app.installed);
  const missing = apps.filter((app) => !app.installed);

  say("This adds QuickBrownFox to your AI apps.\n");
  if (found.length > 0) say(`Found: ${names(found)}.`);
  if (missing.length > 0) say(`Not found: ${names(missing)}.`);

  if (process.stdin.isTTY && process.stdout.isTTY) {
    if (!(await askAboutEach(found))) {
      process.exitCode = 1;
      return say("\n\nStopped. Nothing more was changed.");
    }
    if (missing.length > 0) say("\nFor an app that wasn't found, add it yourself:");
    for (const app of missing) say(`\n${app.name}\n${indent(byHand(app))}`);
  } else {
    for (const app of apps) say(`\n${app.name}\n${indent(byHand(app))}`);
    say("\nThere is no terminal to ask in, so nothing was changed. Run setup in a terminal to have it make these changes.");
  }

  say(`
Next:
  1. Install the add-on in Firefox: ${ADD_ON_URL}
  2. Restart the apps you added QuickBrownFox to.
  3. Pair: the first time an agent uses the browser, it gives you a short code. Click the
     QuickBrownFox button in the Firefox toolbar and type the code into the popup.`);
}

const names = (apps: SetupApp[]) => apps.map((app) => app.name).join(", ");

/** Returns false if the user left before the end. */
async function askAboutEach(apps: SetupApp[]): Promise<boolean> {
  const prompt = openPrompt();
  try {
    for (const app of apps) {
      say(`\n${app.name}`);
      say(indent(await setUp(app, prompt.confirm)));
    }
    return true;
  } catch (error) {
    if (error instanceof UserLeft) return false;
    throw error;
  } finally {
    prompt.close();
  }
}

/** Ask about one App and make the change. Returns what came of it. */
async function setUp(app: SetupApp, confirm: (question: string) => Promise<boolean>): Promise<string> {
  const state = await inspect(app);
  switch (state.kind) {
    case "ready":
      return "✓ Already set up. Nothing to change.";
    case "unreadable":
      return failed(`Left alone: ${state.file} can't be read as JSON.`, pasteText(app, state.file));
    case "taken":
      return (
        `Left alone: ${state.file} already has a "${ENTRY_NAME}" server that runs something else.\n` +
        `To use the published package instead, replace that entry:\n${pasteText(app, state.file)}`
      );
  }
  if (app.printOnly) return byHand(app);

  if (app.command?.path) {
    say(indent(`Runs:\n${indent(app.command.words.join(" "))}`));
    if (app.command.older) say(indent(`If that adds nothing, as in an older version, runs:\n${indent(app.command.older.join(" "))}`));
    say(indent(`This changes ${state.file}.`));
    if (!(await confirm("  Run it? [y/N] "))) return "Skipped.";
    return (await runAppCommand(app, app.command))
      ? "✓ Added."
      : failed("That command didn't add it. Run it yourself to see why, or add this by hand.", pasteText(app, state.file));
  }

  const edited = addEntry(state.text ?? "", [...app.serversAt[0]!, ENTRY_NAME], app.entry);
  if (edited === undefined) return failed(`Left alone: ${state.file} has an unexpected structure.`, pasteText(app, state.file));
  say(indent(`${state.text === undefined ? "Creates" : "Adds to"} ${state.file}:\n${indent(snippet(app))}`));
  if (state.text !== undefined) say(indent("Everything else in the file stays, and a backup is made beside it."));
  if (app.note) say(indent(app.note));
  if (!(await confirm("  Add it? [y/N] "))) return "Skipped.";
  try {
    // The App may have saved its settings while the question was open.
    if ((await readConfigFile(state.file)) !== state.text) {
      return failed("Left alone: the file changed in the meantime. Run setup again.");
    }
    const backup = await writeConfigFile(state.file, edited);
    return `✓ Added.${backup ? ` The old file is at ${backup}.` : ""}`;
  } catch (error) {
    return failed(`Couldn't change the file (${(error as Error).message}).`, pasteText(app, state.file));
  }
}

/** A change the user wanted, or may have, did not happen: the exit code says so too. */
function failed(...lines: string[]): string {
  process.exitCode = 1;
  return lines.join("\n");
}

type AppState =
  /** QuickBrownFox is already there. */
  | { kind: "ready" }
  /** A config file is there, but broken or not readable. */
  | { kind: "unreadable"; file: string }
  /** Our name is in use for something else, such as a build of the user's own. */
  | { kind: "taken"; file: string }
  /** It can be added to this file. `text` is undefined if the file isn't there yet. */
  | { kind: "absent"; file: string; text: string | undefined };

async function inspect(app: SetupApp): Promise<AppState> {
  const files: { file: string; text: string | undefined; servers: JsonObject }[] = [];
  for (const file of app.files) {
    const text = await readConfigFile(file).catch(() => null);
    const config = text === null ? undefined : parseConfig(text ?? "");
    if (text === null || !config) return { kind: "unreadable", file };
    files.push({ file, text, servers: Object.assign({}, ...app.serversAt.map((keys) => objectAt(config, keys))) });
  }
  if (files.some(({ servers }) => Object.values(servers).some(runsQuickBrownFox))) return { kind: "ready" };
  const taken = files.find(({ servers }) => Object.hasOwn(servers, ENTRY_NAME));
  if (taken) return { kind: "taken", file: taken.file };
  const { file, text } = files.find((candidate) => candidate.text !== undefined) ?? files[0]!;
  return { kind: "absent", file, text };
}

function objectAt(config: JsonObject, keys: string[]): JsonObject {
  let value: unknown = config;
  for (const key of keys) value = isObject(value) ? value[key] : undefined;
  return isObject(value) ? value : {};
}

/** Run the App's own command, and check in its config that it did the job: not every App reports a failure. */
async function runAppCommand(app: SetupApp, command: AppCommand): Promise<boolean> {
  for (const words of [command.words, command.older]) {
    if (!words) continue;
    await runQuietly(command.path!, words.slice(1));
    if ((await inspect(app)).kind === "ready") return true;
  }
  return false;
}

function runQuietly(path: string, args: string[]): Promise<void> {
  // Windows runs .cmd files only through its shell. The arguments are our own and need no quoting.
  const shell = /\.(cmd|bat)$/i.test(path);
  return new Promise((resolve) => {
    const child = spawn(shell ? `"${path}"` : path, args, {
      // Not the folder setup runs in, where a project may have its own config.
      cwd: homedir(),
      stdio: "ignore",
      timeout: COMMAND_TIMEOUT_MS,
      shell,
    });
    child.once("error", () => resolve());
    child.once("exit", () => resolve());
  });
}

/** How the user can add it to the App without setup. */
function byHand(app: SetupApp): string {
  if (!app.command) return [app.printOnly, pasteText(app, app.files[0]!), app.note].filter(Boolean).join("\n");
  const { words, older } = app.command;
  const run = `Run:\n${indent(words.join(" "))}`;
  return older ? `${run}\nOr, in an older version that refuses that:\n${indent(older.join(" "))}` : run;
}

const pasteText = (app: SetupApp, file: string) => `Add this to ${file}:\n${indent(snippet(app))}`;

/** The entry inside the keys it belongs under, as a whole config. */
const snippet = (app: SetupApp) => addEntry("", [...app.serversAt[0]!, ENTRY_NAME], app.entry)!.trimEnd();

/** The user left with Ctrl-C or Ctrl-D instead of answering. */
class UserLeft extends Error {}

/** Asks yes-or-no questions on the terminal. */
function openPrompt() {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const left = new Promise<never>((_, reject) => terminal.once("close", () => reject(new UserLeft())));
  // Closing it after the last question is no error.
  left.catch(() => {});
  return {
    close: () => terminal.close(),
    confirm(question: string): Promise<boolean> {
      const answer = new Promise<string>((resolve) => terminal.question(question, resolve));
      return Promise.race([left, answer.then((text) => /^y(es)?$/i.test(text.trim()))]);
    },
  };
}
