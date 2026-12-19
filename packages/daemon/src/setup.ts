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
import { ENTRY_NAME, findApps, isTurnedOff, runsQuickBrownFox, type AppCommand, type SetupApp } from "./setup-apps.ts";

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
      if (prompt.left.aborted) return false;
      say(`\n${app.name}`);
      const { text, failed } = await setUp(app, prompt);
      say(indent(text));
      if (failed) process.exitCode = 1;
    }
    return !prompt.left.aborted;
  } catch (error) {
    if (error instanceof UserLeft) return false;
    throw error;
  } finally {
    prompt.close();
  }
}

/** What came of one App. `failed`: a change the user wanted, or may want, could not be made. */
interface Outcome {
  text: string;
  failed?: boolean;
}

/** Ask about one App and make the change. */
async function setUp(app: SetupApp, { confirm, left }: Prompt): Promise<Outcome> {
  const state = await inspect(app);
  const paste = pasteText(app, state.file);
  const failed = (reason: string): Outcome => ({ text: `${reason}\n${paste}`, failed: true });
  switch (state.kind) {
    case "ready":
      return {
        text: state.turnedOff
          ? `Already there, but turned off in ${state.file}. Nothing was changed: turn it on there to use it.`
          : "✓ Already set up. Nothing to change.",
      };
    case "unreadable":
      return failed(`Left alone: ${state.file} can't be read as JSON.`);
    case "taken":
      return {
        text:
          `Left alone: ${state.file} already has a "${ENTRY_NAME}" server that runs something else.\n` +
          `To use the published package instead, replace that entry. ${paste}`,
      };
  }
  if (app.printOnly) return { text: byHand(app) };

  if (app.command?.path) {
    say(indent(`Runs:\n${indent(app.command.words.join(" "))}`));
    if (app.command.older) say(indent(`If that adds nothing, as in an older version, runs:\n${indent(app.command.older.join(" "))}`));
    say(indent(`This changes ${state.file}.`));
    if (!(await confirm("  Run it? [y/N] "))) return { text: "Skipped." };
    return (await runAppCommand(app, app.command, left))
      ? { text: "✓ Added." }
      : failed("That command didn't add it. Run it yourself to see why, or add this by hand.");
  }

  const edited = withOurEntry(app, state.text ?? "");
  if (edited === undefined) return failed(`Left alone: ${state.file} has an unexpected structure.`);
  say(indent(`${state.text === undefined ? "Creates" : "Adds to"} ${state.file}:\n${indent(snippet(app))}`));
  if (state.text !== undefined) say(indent("Everything else in the file stays, and a backup is made beside it."));
  if (app.note) say(indent(app.note));
  if (!(await confirm("  Add it? [y/N] "))) return { text: "Skipped." };
  try {
    // The App may have saved its settings while the question was open.
    if ((await readConfigFile(state.file)) !== state.text) {
      return failed("Left alone: the file changed in the meantime. Run setup again, or do it by hand.");
    }
    const backup = await writeConfigFile(state.file, edited);
    return { text: `✓ Added.${backup ? ` The old file is at ${backup}.` : ""}` };
  } catch (error) {
    return failed(`Couldn't change the file (${(error as Error).message}).`);
  }
}

type AppState =
  /** QuickBrownFox is already there. */
  | { kind: "ready"; file: string; turnedOff: boolean }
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
  for (const { file, servers } of files) {
    const ours = Object.values(servers).filter(runsQuickBrownFox);
    if (ours.length > 0) return { kind: "ready", file, turnedOff: ours.every(isTurnedOff) };
  }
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

/**
 * Run the App's own command, and check in its config that it did the job: not every App
 * reports a failure. Stops if the user leaves.
 */
async function runAppCommand(app: SetupApp, command: AppCommand, left: AbortSignal): Promise<boolean> {
  for (const words of [command.words, command.older]) {
    if (!words) continue;
    await runQuietly(command.path!, words.slice(1), left);
    if ((await inspect(app)).kind === "ready") return true;
    if (left.aborted) throw new UserLeft();
  }
  return false;
}

function runQuietly(path: string, args: string[], signal: AbortSignal): Promise<void> {
  // Windows runs .cmd files only through its shell. The arguments are our own and need no quoting.
  const shell = /\.(cmd|bat)$/i.test(path);
  return new Promise((resolve) => {
    const child = spawn(shell ? `"${path}"` : path, args, {
      // Not the folder setup runs in, where a project may have its own config.
      cwd: homedir(),
      stdio: "ignore",
      timeout: COMMAND_TIMEOUT_MS,
      signal,
      shell,
    });
    // An error comes alone if the command can't start, and before the exit if it is stopped.
    child.once("error", () => child.pid === undefined && resolve());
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
const snippet = (app: SetupApp) => withOurEntry(app, "")!.trimEnd();

/** An App's config with our entry added, or undefined if it can't be added safely. */
const withOurEntry = (app: SetupApp, config: string) =>
  addEntry(config, [...app.serversAt[0]!, ENTRY_NAME], app.entry);

/** The user left with Ctrl-C or Ctrl-D instead of answering. */
class UserLeft extends Error {}

/** Asks yes-or-no questions on the terminal. */
interface Prompt {
  confirm(question: string): Promise<boolean>;
  /** Aborted once the user leaves. */
  left: AbortSignal;
  close(): void;
}

function openPrompt(): Prompt {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const leaving = new AbortController();
  terminal.once("close", () => leaving.abort());
  return {
    left: leaving.signal,
    close: () => terminal.close(),
    confirm: (question) =>
      new Promise((resolve, reject) => {
        const leave = () => reject(new UserLeft());
        if (leaving.signal.aborted) return leave();
        leaving.signal.addEventListener("abort", leave, { once: true });
        terminal.question(question, (text) => resolve(/^y(es)?$/i.test(text.trim())));
      }),
  };
}
