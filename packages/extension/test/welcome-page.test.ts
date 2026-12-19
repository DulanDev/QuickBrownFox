import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WelcomePage, type WelcomeState } from "../src/welcome-page.ts";

const PAGE = "moz-extension://abc/welcome.html";

type Listener = (argument: unknown) => void;
let installed: Listener;
let connect: Listener;
let opened: unknown[];

beforeEach(() => {
  opened = [];
  (globalThis as { browser?: unknown }).browser = {
    runtime: {
      id: "quickbrownfox",
      getURL: (path: string) => `moz-extension://abc/${path}`,
      onInstalled: { addListener: (listener: Listener) => (installed = listener) },
      onConnect: { addListener: (listener: Listener) => (connect = listener) },
    },
    tabs: { create: async (tab: unknown) => void opened.push(tab) },
  };
});

const WAITING: WelcomeState = { connection: "connecting", paired: false, dataConsent: false, stopped: false };

describe("opening the welcome page", () => {
  beforeEach(() => new WelcomePage(async () => WAITING).start());

  it("opens it after a first install", () => {
    installed({ reason: "install", temporary: false });
    expect(opened).toEqual([{ url: PAGE }]);
  });

  it.each([
    { reason: "update", previousVersion: "0.2.0", temporary: false },
    { reason: "browser_update", temporary: false },
    // What web-ext run and about:debugging load, the first time and at each reload.
    { reason: "install", temporary: true },
    { reason: "update", previousVersion: "0.3.0", temporary: true },
  ])("does not open it for $reason, temporary: $temporary", (details) => {
    installed(details);
    expect(opened).toEqual([]);
  });
});

it("stays out of web pages' reach: they can open and frame only web-accessible resources", () => {
  const manifest = JSON.parse(readFileSync(new URL("../src/manifest.json", import.meta.url), "utf8"));
  expect(manifest).not.toHaveProperty("web_accessible_resources");
});

describe("what the welcome page is told", () => {
  /** A page that connects to the background page, with what it was sent. */
  const page = (sender: { id?: string; url?: string }) => {
    const sent: unknown[] = [];
    let close = () => {};
    connect({ sender, postMessage: (state: unknown) => sent.push(state), onDisconnect: { addListener: (listener: () => void) => (close = listener) } });
    return { sent, close: () => close() };
  };

  it("gets the state when it opens and at each change, until it closes", async () => {
    let state = WAITING;
    const welcome = new WelcomePage(async () => state);
    welcome.start();
    const open = page({ id: "quickbrownfox", url: PAGE });
    await vi.waitFor(() => expect(open.sent).toEqual([WAITING]));

    state = { connection: "connected", paired: true, dataConsent: true, stopped: false };
    welcome.changed();
    await vi.waitFor(() => expect(open.sent).toEqual([WAITING, state]));

    open.close();
    welcome.changed();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(open.sent).toHaveLength(2);
  });

  it.each([
    { why: "a web page's content script", id: "quickbrownfox", url: "https://example.com/welcome.html" },
    { why: "another add-on", id: "other", url: PAGE },
    { why: "a sender without a URL", id: "quickbrownfox", url: undefined },
  ])("tells $why nothing", async ({ id, url }) => {
    const welcome = new WelcomePage(async () => WAITING);
    welcome.start();
    const other = page({ id, url });
    welcome.changed();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(other.sent).toEqual([]);
  });
});
