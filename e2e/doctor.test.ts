/**
 * `doctor` as a user runs it: the built CLI, its output and its exit code, in a
 * temporary home. Nothing of the real home, Daemon or ports is in reach.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { allowSharingAgain, freePort, isProcessAlive, pairingCode, startHarness, type Harness } from "./harness.ts";

const CLI = fileURLToPath(new URL("../packages/daemon/dist/cli.js", import.meta.url));
const hasLsof = spawnSync("lsof", ["-v"]).error === undefined;

let harness: Harness;
/** The user's home folder. QuickBrownFox's is `.quickbrownfox` in it. */
let home: string;
beforeEach(async () => {
  harness = await startHarness();
  home = await harness.tempDir("qbf-doctor-home-");
});
afterEach(async () => {
  // A Daemon that a failed test left behind.
  const left = await readFile(join(home, ".quickbrownfox/daemon.json"), "utf8").catch(() => undefined);
  if (left) process.kill((JSON.parse(left) as { pid: number }).pid, "SIGTERM");
  await harness.close();
});

/** Run `doctor` with only these settings, and nothing else of the real environment but PATH. `leave` presses Ctrl-C. */
async function doctor(settings: Record<string, string> = {}, leave?: AbortSignal): Promise<{ code: number | null; text: string }> {
  const env = { HOME: home, PATH: process.env.PATH, QUICKBROWNFOX_PORT: String(harness.extensionPort), ...settings };
  const child = spawn(process.execPath, [CLI, "doctor"], { env, stdio: ["ignore", "pipe", "pipe"] });
  leave?.addEventListener("abort", () => child.kill("SIGINT"));
  let text = "";
  child.stdout.on("data", (chunk) => (text += chunk));
  child.stderr.on("data", (chunk) => (text += chunk));
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, text };
}

describe("the home folder", () => {
  it("is named, under ~, when a file is in its place", async () => {
    await writeFile(join(home, ".quickbrownfox"), "");

    const { code, text } = await doctor();

    expect(code).toBe(1);
    expect(text).toMatch(/^✓ Node\.js \d+\./m);
    expect(text).toMatch(/^✗ ~\/\.quickbrownfox is not a folder/m);
    expect(text).not.toContain(home);
  });

  it("is named when it can't be written, and so is a file in it that can't be", async () => {
    const folder = join(home, ".quickbrownfox");
    await mkdir(folder);
    await writeFile(join(folder, "pairing.json"), "{}", { mode: 0o000 });

    expect((await doctor()).text).toMatch(/^✗ This user account can't read and write ~\/\.quickbrownfox\/pairing\.json\./m);

    await chmod(folder, 0o500);
    const { code, text } = await doctor();
    await chmod(folder, 0o700);

    expect(code).toBe(1);
    expect(text).toMatch(/^✗ This user account can't read and write ~\/\.quickbrownfox\.$/m);
  });

  it("is named without its full path when a folder is in the log's place", async () => {
    await mkdir(join(home, ".quickbrownfox/daemon.log"), { recursive: true });

    const { code, text } = await doctor();

    expect(code).toBe(1);
    expect(text).toMatch(/^✗ ~\/\.quickbrownfox\/daemon\.log is not a file\.$/m);
    expect(text).not.toContain(home);
  });

  it("is not shown in full when it is outside the user's home folder", async () => {
    const elsewhere = join(await harness.tempDir("qbf-doctor-client-"), "taken");
    await writeFile(elsewhere, "");

    const { text } = await doctor({ QUICKBROWNFOX_HOME: elsewhere });

    expect(text).toMatch(/^✗ \$QUICKBROWNFOX_HOME is not a folder/m);
    expect(text).not.toMatch(/qbf-doctor-client/);
  });
});

describe("the Daemon", () => {
  /** Listen on a port, as another program does. It takes connections, and counts them. */
  async function program(port: number): Promise<{ visits(): number }> {
    let visits = 0;
    const server = createServer(() => void visits++).listen(port, "127.0.0.1");
    await once(server, "listening");
    programs.push(server);
    return { visits: () => visits };
  }
  const programs: Server[] = [];
  afterEach(() => void programs.splice(0).forEach((server) => server.close()));

  it("can't start while other programs hold every port: each is named, and none is visited", async () => {
    const ports = [await freePort(), await freePort()];
    const others = [await program(ports[0]!), await program(ports[1]!)];

    const { code, text } = await doctor({ QUICKBROWNFOX_PORT: ports.join(",") });

    expect(code).toBe(1);
    expect(text).toMatch(/^✓ ~\/\.quickbrownfox can be read and written$/m);
    expect(text).toMatch(/^✗ The Daemon can't start: other programs use every port it may take\.$/m);
    // The tests themselves are that program. A computer without lsof can't tell which one it is.
    const holder = hasLsof ? `node\\S* \\(process ${process.pid}\\)` : "a program that can't be named from here";
    for (const port of ports) expect(text).toMatch(new RegExp(`^ +port ${port}: ${holder}$`, "m"));
    expect(text).toMatch(/Next: .*QUICKBROWNFOX_PORT/);
    expect(others.map((other) => other.visits())).toEqual([0, 0]);
  });

  it("is started for the check when none runs, and stopped again: without Firefox, no add-on is there", async () => {
    const { code, text } = await doctor();

    expect(code).toBe(1);
    expect(text).toMatch(new RegExp(`^✓ The Daemon \\(\\d+\\.\\d+\\.\\d+\\) starts, on port ${harness.extensionPort}$`, "m"));
    expect(text).toMatch(/^✗ No QuickBrownFox add-on is connected to the Daemon\.$/m);
    expect(text).toMatch(new RegExp(`Next: Open Firefox with the QuickBrownFox add-on installed and enabled.*port ${harness.extensionPort}`));
    expect(await readdir(join(home, ".quickbrownfox"))).toEqual(["daemon.log"]);
  });

  it("is left as it is when one runs already", async () => {
    const app = await harness.connectApp("Test App");
    const before = await harness.daemonInfo();

    const { text } = await doctor({ QUICKBROWNFOX_HOME: harness.home });

    expect(text).toMatch(new RegExp(`^✓ The Daemon \\(${before.version}\\) runs on port ${harness.extensionPort}$`, "m"));
    expect(await harness.daemonInfo()).toEqual(before);
    expect((await app.browser("status")).text).toMatch(/extension not connected/);
    // It is no App, so the Daemon gives it no Session.
    expect((await readFile(join(harness.home, "daemon.log"), "utf8")).match(/app connected/g)).toHaveLength(1);
  });

  it("stays when an App has come to use it meanwhile", async () => {
    const checked = doctor({ QUICKBROWNFOX_HOME: harness.home });
    await expect.poll(() => harness.daemonInfo().catch(() => undefined), { timeout: 10_000 }).toBeDefined();
    const { pid } = await harness.daemonInfo();
    const app = await harness.connectApp("Test App");
    await app.browser("help");

    expect((await checked).text).toMatch(/^✓ The Daemon \(\S+\) starts/m);

    expect((await harness.daemonInfo()).pid).toBe(pid);
    expect(isProcessAlive(pid)).toBe(true);
  });

  it("is stopped too when the user leaves with Ctrl-C", async () => {
    const leaving = new AbortController();
    const checked = doctor({ QUICKBROWNFOX_HOME: harness.home }, leaving.signal);
    await expect.poll(() => harness.daemonInfo().catch(() => undefined), { timeout: 10_000 }).toBeDefined();
    const { pid } = await harness.daemonInfo();

    leaving.abort();

    expect((await checked).code).toBe(130);
    await expect.poll(() => isProcessAlive(pid)).toBe(false);
  });

  it("stays when the user leaves with Ctrl-C after an App has come to use it", async () => {
    const leaving = new AbortController();
    const checked = doctor({ QUICKBROWNFOX_HOME: harness.home }, leaving.signal);
    await expect.poll(() => harness.daemonInfo().catch(() => undefined), { timeout: 10_000 }).toBeDefined();
    const { pid } = await harness.daemonInfo();
    await (await harness.connectApp("Test App")).browser("help");
    // doctor hears of the App the next time it asks.
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    leaving.abort();

    expect((await checked).code).toBe(130);
    expect((await harness.daemonInfo()).pid).toBe(pid);
    expect(isProcessAlive(pid)).toBe(true);
  });

  it("is named when it runs but doesn't answer", async () => {
    await harness.connectApp("Test App");
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGSTOP");
    try {
      const { code, text } = await doctor({ QUICKBROWNFOX_HOME: harness.home });

      expect(code).toBe(1);
      expect(text).toContain(`✗ The Daemon doesn't answer (process ${pid}).`);
    } finally {
      process.kill(pid, "SIGCONT");
    }
  });

  it("is named with its version when it is too old to know doctor, and is left running", async () => {
    // Stands in for one of 0.2.0: it takes doctor for an App, and answers that it doesn't know the question.
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (ws) =>
      ws.on("message", (data) => {
        const { id } = JSON.parse(String(data)) as { id: number };
        ws.send(JSON.stringify({ id, error: { code: "UNKNOWN_METHOD", message: "unknown method" } }));
      }),
    );
    await once(server, "listening");
    const record = { port: (server.address() as AddressInfo).port, pid: process.pid, version: "0.2.0", token: "t", extensionPort: 8089 };
    const folder = await harness.tempDir("qbf-old-home-");
    await writeFile(join(folder, "daemon.json"), JSON.stringify(record));
    try {
      const { code, text } = await doctor({ QUICKBROWNFOX_HOME: folder });

      expect(code).toBe(1);
      expect(text).toMatch(/^✗ The Daemon \(0\.2\.0\) is too old for doctor/m);
      expect(JSON.parse(await readFile(join(folder, "daemon.json"), "utf8"))).toEqual(record);
    } finally {
      server.close();
    }
  });

  it("is named when it is stopping", async () => {
    const folder = await harness.tempDir("qbf-stopping-home-");
    // This process stands in for the one that is stopping.
    const record = { port: 1, pid: process.pid, version: "0.3.0", token: "t", extensionPort: 8089, draining: true };
    await writeFile(join(folder, "daemon.json"), JSON.stringify(record));

    const { code, text } = await doctor({ QUICKBROWNFOX_HOME: folder });

    expect(code).toBe(1);
    expect(text).toMatch(/^✗ The Daemon is stopping\./m);
  });

  it("is not called hanging when it goes away during the check, as when an update replaces it", async () => {
    await harness.connectApp("Test App");
    const { pid } = await harness.daemonInfo();
    const checked = doctor({ QUICKBROWNFOX_HOME: harness.home });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    process.kill(pid, "SIGTERM");

    const { code, text } = await checked;

    expect(code).toBe(1);
    expect(text).toMatch(/^✗ The Daemon is stopping\./m);
    expect(text).not.toMatch(/kill/);
  });

  it("is not started with a setting that is no port, which is not shown", async () => {
    const { code, text } = await doctor({ QUICKBROWNFOX_PORT: "my-secret" });

    expect(code).toBe(1);
    expect(text).toMatch(/^✗ QUICKBROWNFOX_PORT is not a port number\.$/m);
    expect(text).not.toMatch(/my-secret/);
  });
});

describe("with Firefox", () => {
  it("names what is missing until the add-on is paired and may share data, and shows no secret and no Site", async () => {
    const firefox = await harness.launchFirefox();
    const app = await harness.connectApp("Test App");
    /** On the harness's own QuickBrownFox home, which is in the user's home folder here. */
    const check = async () => {
      const secrets = await secretsIn(harness.home);
      const result = await doctor({ HOME: dirname(harness.home), QUICKBROWNFOX_HOME: harness.home });
      for (const secret of [...secrets, dirname(harness.home), "qbf.test", "http:"]) expect(result.text).not.toContain(secret);
      return result;
    };

    const code = await pairingCode(app);
    const unpaired = await check();
    expect(unpaired.code).toBe(1);
    expect(unpaired.text).toMatch(/^✓ A QuickBrownFox add-on is connected$/m);
    expect(unpaired.text).toMatch(/^✗ This Firefox is not paired yet\.$/m);
    expect(unpaired.text).not.toContain(code);

    const popup = await firefox.openPopup();
    await popup.fill("Pairing code", code);
    await popup.click("Pair");
    await firefox.answerDataPrompt(false);
    await app.waitForBrowser("status", (r) => !r.isError);
    const notSharing = await check();
    expect(notSharing.code).toBe(1);
    expect(notSharing.text).toMatch(/^✗ It is paired, but may not share data with AI apps\.$/m);

    await allowSharingAgain(firefox);
    await app.browser(`goto ${harness.siteUrl("www.qbf.test", "/")}`);
    expect(await secretsIn(harness.home)).toHaveLength(3);
    const healthy = await check();
    expect(healthy).toMatchObject({ code: 0 });
    expect(healthy.text).toMatch(/^✓ The QuickBrownFox add-on \(\S+\) is connected, in Firefox \d/m);
    expect(healthy.text).toMatch(/^✓ It is paired, and may share data with AI apps$/m);
    expect(healthy.text).toMatch(/^✓ The add-on and the Daemon work together$/m);
    expect(healthy.text).toMatch(/^All is well\./m);

    // Another profile's add-on, which the Daemon turns away while this one holds the link.
    const other = new WebSocket(`ws://127.0.0.1:${harness.extensionPort}`, { origin: "moz-extension://other" });
    await once(other, "open");
    other.send(JSON.stringify({ type: "hello", payload: {}, profileId: "other-profile", nonce: "0".repeat(32), hasKey: false }));
    await once(other, "close");
    const withOther = await check();
    expect(withOther.code).toBe(0);
    expect(withOther.text).toMatch(/^ +The Daemon refused another Firefox profile a moment ago/m);

    // With no Daemon, the one it starts is given the time to be found.
    await app.close();
    await stopDaemon();
    const found = await check();
    expect(found).toMatchObject({ code: 0 });
    expect(found.text).toMatch(/^✓ The Daemon \(\S+\) starts, on port/m);

    const pairing = JSON.parse(await readFile(join(harness.home, "pairing.json"), "utf8")) as object;
    await writeFile(join(harness.home, "pairing.json"), JSON.stringify({ ...pairing, key: "0".repeat(64) }));
    const otherKey = await check();
    expect(otherKey.code).toBe(1);
    expect(otherKey.text).toMatch(/^✗ The QuickBrownFox add-on and the Daemon hold a different Pairing key\.$/m);
  }, 180_000);

  /** The token, the Pairing key and the profile's id, as far as the files in QuickBrownFox's home have them. */
  async function secretsIn(folder: string): Promise<string[]> {
    const read = async (file: string) =>
      JSON.parse(await readFile(join(folder, file), "utf8").catch(() => "{}")) as Record<string, string | undefined>;
    const [daemon, pairing] = [await read("daemon.json"), await read("pairing.json")];
    return [daemon.token, pairing.key, pairing.profileId].filter((secret) => secret !== undefined);
  }

  async function stopDaemon(): Promise<void> {
    const { pid } = await harness.daemonInfo();
    process.kill(pid, "SIGTERM");
    await expect.poll(() => isProcessAlive(pid), { timeout: 10_000 }).toBe(false);
  }
});
