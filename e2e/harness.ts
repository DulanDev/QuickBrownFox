/**
 * End-to-end harness: runs QuickBrownFox the way a user does.
 *
 * - Apps connect by starting the thin forwarder over stdio, as an MCP client would.
 * - Every harness has its own temporary QuickBrownFox home and random ports,
 *   so tests never touch the user's own Daemon, port 8089 or profile.
 * - Firefox runs with a temporary profile and the built extension, through web-ext.
 * - Fixture pages are served from a local HTTP server.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import webExt from "web-ext";

const root = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(root, "packages/daemon/dist/cli.js");
const EXTENSION_DIST = join(root, "packages/extension/dist");
const FIXTURES = join(root, "e2e/fixtures");

export interface BrowserReply {
  text: string;
  isError: boolean;
}

export interface App {
  /** Call the `browser` tool with one or more command lines. */
  browser(commands: string): Promise<BrowserReply>;
  /** Call the `browser` tool until `done` accepts the reply, or fail after `timeoutMs`. */
  waitForBrowser(
    commands: string,
    done: (reply: BrowserReply) => boolean,
    timeoutMs?: number,
  ): Promise<BrowserReply>;
  close(): Promise<void>;
}

export interface DaemonInfo {
  port: number;
  pid: number;
  version: string;
  token: string;
  extensionPort: number;
}

export interface Harness {
  home: string;
  extensionPort: number;
  fixtureUrl(path?: string): string;
  connectApp(name: string): Promise<App>;
  launchFirefox(): Promise<void>;
  daemonInfo(): Promise<DaemonInfo>;
  close(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), "qbf-home-"));
  const extensionPort = await freePort();
  const fixtures = await serveFixtures();
  const apps: App[] = [];
  const firefoxes: { exit(): Promise<void> }[] = [];
  const tempDirs = [home];

  const env = {
    ...process.env,
    QUICKBROWNFOX_HOME: home,
    QUICKBROWNFOX_PORT: String(extensionPort),
  } as Record<string, string>;

  const harness: Harness = {
    home,
    extensionPort,

    fixtureUrl: (path = "/") => new URL(path, fixtures.url).href,

    async connectApp(name) {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI],
        env,
        stderr: "pipe",
      });
      const client = new Client({ name, version: "1.0.0" });
      await client.connect(transport);
      const app = mcpApp(client);
      apps.push(app);
      return app;
    },

    async launchFirefox() {
      // The built extension, with its default Daemon port pointed at this harness.
      const sourceDir = await mkdtemp(join(tmpdir(), "qbf-ext-"));
      tempDirs.push(sourceDir);
      await cp(EXTENSION_DIST, sourceDir, { recursive: true });
      await writeFile(join(sourceDir, "config.json"), JSON.stringify({ daemonPort: extensionPort }));
      const runner = await webExt.cmd.run(
        {
          sourceDir,
          firefox: process.env.QBF_FIREFOX ?? "firefox",
          args: process.env.QBF_HEADFUL ? [] : ["-headless"],
          noReload: true,
          noInput: true,
        },
        { shouldExitProgram: false },
      );
      firefoxes.push(runner);
    },

    async daemonInfo() {
      return JSON.parse(await readFile(join(home, "daemon.json"), "utf8")) as DaemonInfo;
    },

    async close() {
      await Promise.allSettled(apps.map((a) => a.close()));
      await Promise.allSettled(firefoxes.map((f) => f.exit()));
      await fixtures.close();
      try {
        const { pid } = await harness.daemonInfo();
        process.kill(pid, "SIGTERM");
      } catch {
        // No Daemon was started, or it has already gone.
      }
      await Promise.allSettled(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
    },
  };
  return harness;
}

function mcpApp(client: Client): App {
  const browser = async (commands: string): Promise<BrowserReply> => {
    const result = await client.callTool({ name: "browser", arguments: { commands } });
    const content = result.content as { type: string; text?: string }[];
    return {
      text: content.map((c) => c.text ?? "").join("\n"),
      isError: result.isError === true,
    };
  };
  return {
    browser,
    async waitForBrowser(commands, done, timeoutMs = 20_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const reply = await browser(commands);
        if (done(reply)) return reply;
        if (Date.now() > deadline) {
          throw new Error(`gave up waiting on "${commands}"; last reply: ${reply.text}`);
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    close: () => client.close(),
  };
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
};

async function serveFixtures(): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const file = normalize(join(FIXTURES, path.endsWith("/") ? `${path}index.html` : path));
    if (!file.startsWith(FIXTURES)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
