/**
 * `setup` as a user runs it: the built CLI, in a temporary home with fake App commands
 * first (and alone) on PATH, so it can't reach the real Apps or their configs.
 */
import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "./harness.ts";

const CLI = fileURLToPath(new URL("../packages/daemon/dist/cli.js", import.meta.url));

let harness: Harness;
let home: string;
let bin: string;
beforeEach(async () => {
  harness = await startHarness();
  home = await harness.tempDir("qbf-setup-home-");
  bin = await harness.tempDir("qbf-setup-bin-");
});
afterEach(() => harness.close());

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Everything the CLI sees. Nothing comes from the real environment, so no real home or PATH can leak in. */
const env = () => ({
  HOME: home,
  PATH: bin,
  QUICKBROWNFOX_HOME: harness.home,
  QUICKBROWNFOX_PORT: String(harness.extensionPort),
  TERM: "dumb",
});

/** Run the CLI with no terminal, as a script or an agent would. */
async function run(...args: string[]): Promise<Result> {
  const child = spawn(process.execPath, [CLI, ...args], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, stdout, stderr };
}

/**
 * Put fake App commands on PATH. Each notes how it was called, then adds an entry to the
 * config in the temporary home the way the real command does.
 */
async function fakeApps(...names: (keyof typeof FAKES)[]): Promise<void> {
  for (const name of names) {
    const { command, script } = FAKES[name];
    const path = join(bin, command);
    await writeFile(path, `#!${process.execPath}\n${FAKE_START}${script}`);
    await chmod(path, 0o755);
  }
}

const FAKE_START = `
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(join(__dirname, "calls.log"), [basename(__filename), ...args].join(" ") + "\\n");
const command = args.slice(args.indexOf("--") + 1);
function add(path, keys, entry) {
  const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  let servers = config;
  for (const key of keys) servers = servers[key] ??= {};
  if (servers.quickbrownfox) { console.error("already exists"); process.exit(1); }
  servers.quickbrownfox = entry;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2));
}
`;

const FAKES = {
  claude: {
    command: "claude",
    script: `
add(join(process.env.HOME, ".claude.json"), ["mcpServers"], { type: "stdio", command: command[0], args: command.slice(1), env: {} });
`,
  },
  opencode: {
    command: "opencode",
    script: `
add(join(process.env.HOME, ".config/opencode/opencode.json"), ["mcp", "servers"], { type: "local", command });
`,
  },
  opencode1: {
    command: "opencode",
    script: `
if (args.includes("--global")) process.exit(1);
add(join(process.env.HOME, ".config/opencode/opencode.json"), ["mcp"], { type: "local", command });
`,
  },
  slowOpencode: { command: "opencode", script: `setTimeout(() => {}, 30_000);` },
  brokenClaude: { command: "claude", script: `console.log("could not parse: s3cret");` },
  copilot: {
    command: "copilot",
    script: `
add(join(process.env.HOME, ".copilot/mcp-config.json"), ["mcpServers"], { type: "local", command: command[0], args: command.slice(1), tools: ["*"] });
`,
  },
};

/** The App commands that were run, in order. */
async function commandsRun(): Promise<string[]> {
  const log = await readFile(join(bin, "calls.log"), "utf8").catch(() => "");
  return log.split("\n").filter(Boolean);
}

describe("the command line", () => {
  it("refuses an unknown command and says which ones there are", async () => {
    const result = await run("setpu");

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/unknown command "setpu"/i);
    expect(result.stderr).toMatch(/\bsetup\b/);
    expect(result.stdout).toBe("");
  });
});

/** A key to press once something has happened, not as the answer to a question. */
interface LaterKey {
  after: () => Promise<void>;
  key: string;
}

async function until(done: () => Promise<boolean>): Promise<void> {
  while (!(await done())) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * Run `setup` in a terminal, giving the next answer to each question. Python's pty module
 * makes the terminal: Node has none of its own.
 */
async function runInTerminal(...input: (string | LaterKey)[]): Promise<Omit<Result, "stderr">> {
  const answers = input.filter((item) => typeof item === "string");
  const later = input.filter((item) => typeof item !== "string");
  // Python itself is found on the real PATH. Only then does the CLI get its own.
  const script =
    "import os, pty, sys\nos.environ['PATH'] = sys.argv[1]\n" +
    "sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[2:])))";
  const child = spawn("python3", ["-c", script, bin, process.execPath, CLI, "setup"], {
    env: { ...env(), PATH: process.env.PATH },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let stdout = "";
  let asked = 0;
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    while (stdout.split("[y/N]").length - 1 > asked) child.stdin.write(answers[asked++] ?? "\x04");
  });
  for (const { after, key } of later) void after().then(() => child.stdin.write(key));
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  expect(asked, stdout).toBe(answers.length);
  return { code, stdout: stdout.replaceAll("\r", "") };
}

/** Where Claude Desktop keeps its config on this computer. */
const desktopConfig = () =>
  process.platform === "darwin"
    ? join(home, "Library/Application Support/Claude/claude_desktop_config.json")
    : join(home, ".config/Claude/claude_desktop_config.json");

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

describe("setup with no terminal to ask in", () => {
  it("prints the config for every App in the README and writes nothing", async () => {
    await write(desktopConfig(), "{}");
    await fakeApps("claude", "opencode", "copilot");

    const { code, stdout } = await run("setup");

    expect(code).toBe(0);
    expect(stdout).toContain("claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox");
    expect(stdout).toContain("opencode mcp add quickbrownfox --global -- npx -y @dulanh/quickbrownfox");
    expect(stdout).toContain("copilot mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox");
    expect(stdout).toContain(desktopConfig());
    expect(stdout).toContain(join(home, ".copilot/mcp-config.json"));
    expect(stdout).toMatch(/"args": \[\s*"-y",\s*"@dulanh\/quickbrownfox"\s*\]/);
    expect(stdout).toMatch(/nothing was changed/i);
    expect(await readFile(desktopConfig(), "utf8")).toBe("{}");
    expect(await commandsRun()).toEqual([]);
  });

  it("says which Apps it found, then gives the add-on's link and the next step, Pairing", async () => {
    await write(desktopConfig(), "{}");
    await fakeApps("opencode");

    const { stdout } = await run("setup");

    expect(stdout).toMatch(/^Found: Claude Desktop, OpenCode\.$/m);
    expect(stdout).toMatch(/^Not found: Claude Code, GitHub Copilot CLI, GitHub Copilot in VS Code\.$/m);
    expect(stdout).toContain("https://addons.mozilla.org/firefox/addon/quickbrownfox-mcp/");
    expect(stdout).toMatch(/pair/i);
  });
});

describe("setup in a terminal", () => {
  const OTHERS = `{
  // Work tools
  "mcpServers": {
    "github": { "command": "gh-mcp", "env": { "TOKEN": "s3cret" } } // rotate in May
  },
  "theme": "dark"
}
`;

  it("adds the entry after a yes, keeping comments, other servers and permissions, and a backup", async () => {
    await write(desktopConfig(), OTHERS);
    await chmod(desktopConfig(), 0o640);

    const { code, stdout } = await runInTerminal("y\n");

    expect(code).toBe(0);
    expect(stdout).toContain(desktopConfig());
    expect(await readFile(desktopConfig(), "utf8")).toBe(`{
  // Work tools
  "mcpServers": {
    "github": { "command": "gh-mcp", "env": { "TOKEN": "s3cret" } }, // rotate in May
    "quickbrownfox": {
      "command": "npx",
      "args": [
        "-y",
        "@dulanh/quickbrownfox"
      ]
    }
  },
  "theme": "dark"
}
`);
    expect((await stat(desktopConfig())).mode & 0o777).toBe(0o640);
    const [backup, ...others] = (await readdir(dirname(desktopConfig()))).filter((name) => name.includes("backup"));
    expect(others).toEqual([]);
    expect(await readFile(join(dirname(desktopConfig()), backup!), "utf8")).toBe(OTHERS);
    expect((await stat(join(dirname(desktopConfig()), backup!))).mode & 0o777).toBe(0o640);
  });

  it("never prints another server's entry", async () => {
    await write(desktopConfig(), OTHERS);

    const { stdout } = await runInTerminal("y\n");

    expect(stdout).toContain("✓ Added");
    expect(stdout).not.toMatch(/s3cret|gh-mcp|github"/);
  });

  it.each(["\n", "n\n", "maybe\n"])("changes nothing on the answer %j", async (answer) => {
    await write(desktopConfig(), OTHERS);
    await fakeApps("claude");

    const { code, stdout } = await runInTerminal(answer, answer);

    expect(code).toBe(0);
    expect(stdout.match(/Skipped/g)).toHaveLength(2);
    expect(await readFile(desktopConfig(), "utf8")).toBe(OTHERS);
    expect(await readdir(dirname(desktopConfig()))).toEqual(["claude_desktop_config.json"]);
    expect(await commandsRun()).toEqual([]);
  });

  it.each([["Ctrl-C", "\x03"], ["Ctrl-D", "\x04"]])("stops on %s, changing nothing more", async (_, key) => {
    await write(desktopConfig(), OTHERS);
    await fakeApps("claude", "opencode");

    const { code, stdout } = await runInTerminal("y\n", key);

    expect(code).toBe(1);
    expect(stdout).toMatch(/stopped/i);
    expect(await commandsRun()).toEqual(["claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox"]);
    expect(await readFile(desktopConfig(), "utf8")).toBe(OTHERS);
  });

  it("stops an App's command that is still running on Ctrl-C, and starts no other", async () => {
    await write(desktopConfig(), "{}");
    await fakeApps("slowOpencode", "copilot");

    // The Ctrl-C comes while the command runs: no question waits for it.
    const { code, stdout } = await runInTerminal("n\n", "y\n", { after: () => until(async () => (await commandsRun()).length > 0), key: "\x03" });

    expect(code).toBe(1);
    expect(stdout).toMatch(/stopped/i);
    expect(stdout).not.toMatch(/\nGitHub Copilot CLI\n/);
    expect(await commandsRun()).toEqual(["opencode mcp add quickbrownfox --global -- npx -y @dulanh/quickbrownfox"]);
  }, 20_000);

  it("uses each App's own command, and changes nothing the second time", async () => {
    await write(desktopConfig(), "{}");
    await mkdir(join(dirname(dirname(desktopConfig())), "Code"));
    await fakeApps("claude", "opencode", "copilot");

    // VS Code isn't asked about: it reads the file the Copilot CLI's command has just changed.
    const first = await runInTerminal("y\n", "y\n", "y\n", "yes\n");

    expect(first.code).toBe(0);
    expect(first.stdout).toMatch(/GitHub Copilot in VS Code\n  ✓ Already set up/);
    const calls = [
      "claude mcp add --scope user quickbrownfox -- npx -y @dulanh/quickbrownfox",
      "opencode mcp add quickbrownfox --global -- npx -y @dulanh/quickbrownfox",
      "copilot mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox",
    ];
    expect(await commandsRun()).toEqual(calls);

    const files = await readdir(dirname(desktopConfig()));
    const second = await runInTerminal();

    expect(second.code).toBe(0);
    expect(second.stdout.match(/✓ Already set up/g)).toHaveLength(5);
    expect(await commandsRun()).toEqual(calls);
    expect(await readdir(dirname(desktopConfig()))).toEqual(files);
  });

  it("adds to the Copilot config for VS Code alone, creating it", async () => {
    await mkdir(join(dirname(dirname(desktopConfig())), "Code"), { recursive: true });

    await runInTerminal("y\n");

    expect(JSON.parse(await readFile(join(home, ".copilot/mcp-config.json"), "utf8"))).toEqual({
      mcpServers: {
        quickbrownfox: { type: "stdio", command: "npx", args: ["-y", "@dulanh/quickbrownfox"], tools: ["*"] },
      },
    });
  });

  it("falls back to the older command on OpenCode 1.x, which has no --global", async () => {
    await fakeApps("opencode1");

    const { code, stdout } = await runInTerminal("y\n");

    expect(code).toBe(0);
    expect(stdout).toContain("✓ Added");
    expect(JSON.parse(await readFile(join(home, ".config/opencode/opencode.json"), "utf8"))).toEqual({
      mcp: { quickbrownfox: { type: "local", command: ["npx", "-y", "@dulanh/quickbrownfox"] } },
    });
  });

  it("says so when an App's command adds nothing, even if it reports success", async () => {
    await fakeApps("brokenClaude");

    const { code, stdout } = await runInTerminal("y\n");

    expect(code).toBe(1);
    expect(stdout).toMatch(/didn't add it/);
    expect(stdout).toMatch(/"mcpServers"/);
    expect(stdout).not.toContain("s3cret");
  });

  it("leaves a broken config alone and gives the text to paste", async () => {
    await write(desktopConfig(), '{ "mcpServers": { "github": ');
    await write(join(home, ".claude.json"), "{{");
    await fakeApps("claude");

    const { code, stdout } = await runInTerminal();

    expect(code).toBe(1);
    expect(stdout.match(/Left alone/g)).toHaveLength(2);
    expect(stdout.match(/"quickbrownfox": \{/g)!.length).toBeGreaterThanOrEqual(2);
    expect(await readFile(desktopConfig(), "utf8")).toBe('{ "mcpServers": { "github": ');
    expect(await readFile(join(home, ".claude.json"), "utf8")).toBe("{{");
    expect(await readdir(dirname(desktopConfig()))).toEqual(["claude_desktop_config.json"]);
    expect(await commandsRun()).toEqual([]);
  });

  it("accepts an entry with a version or settings of the user's own as already right", async () => {
    const config = JSON.stringify({
      mcpServers: { quickbrownfox: { command: "npx", args: ["@dulanh/quickbrownfox@0.2.0"], env: { QUICKBROWNFOX_PORT: "8123" } } },
    });
    await write(desktopConfig(), config);

    const { stdout } = await runInTerminal();

    expect(stdout).toContain("✓ Already set up");
    expect(await readFile(desktopConfig(), "utf8")).toBe(config);
  });

  it("says when the entry is there but turned off, and leaves it off", async () => {
    const config = JSON.stringify({
      mcp: { quickbrownfox: { type: "local", command: ["npx", "-y", "@dulanh/quickbrownfox"], enabled: false } },
    });
    await write(join(home, ".config/opencode/opencode.json"), config);
    await fakeApps("opencode");

    const { stdout } = await runInTerminal();

    expect(stdout).toMatch(/turned off/);
    expect(stdout).not.toContain("✓");
    expect(await commandsRun()).toEqual([]);
  });

  it.each([
    ["a build of the user's own", { command: "node", args: ["/src/cli.js"] }],
    ["the Daemon instead of the MCP server", { command: "npx", args: ["-y", "@dulanh/quickbrownfox", "daemon"] }],
  ])("leaves alone a quickbrownfox entry that runs %s", async (_, entry) => {
    const config = JSON.stringify({ mcpServers: { quickbrownfox: entry } });
    await write(desktopConfig(), config);

    const { stdout } = await runInTerminal();

    expect(stdout).toMatch(/Left alone.*runs something else/);
    expect(stdout).not.toContain("/src/cli.js");
    expect(await readFile(desktopConfig(), "utf8")).toBe(config);
  });

  it("changes the file a symlink points to, and keeps the link", async () => {
    const real = join(home, "dotfiles/claude.json");
    await write(real, OTHERS);
    await mkdir(dirname(desktopConfig()), { recursive: true });
    await symlink(real, desktopConfig());

    await runInTerminal("y\n");

    expect((await lstat(desktopConfig())).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toContain("@dulanh/quickbrownfox");
  });

  it("leaves a read-only file and a link to nothing alone", async () => {
    await write(desktopConfig(), OTHERS);
    await chmod(desktopConfig(), 0o400);
    await mkdir(join(dirname(dirname(desktopConfig())), "Code"));
    await mkdir(join(home, ".copilot"));
    await symlink(join(home, "gone.json"), join(home, ".copilot/mcp-config.json"));

    const { code, stdout } = await runInTerminal("y\n");

    expect(code).toBe(1);
    expect(stdout).toMatch(/couldn't change the file/i);
    expect(stdout).toMatch(/mcp-config\.json can't be read/);
    expect(await readFile(desktopConfig(), "utf8")).toBe(OTHERS);
    expect(await readdir(dirname(desktopConfig()))).toEqual(["claude_desktop_config.json"]);
    expect((await lstat(join(home, ".copilot/mcp-config.json"))).isSymbolicLink()).toBe(true);
  });
});
