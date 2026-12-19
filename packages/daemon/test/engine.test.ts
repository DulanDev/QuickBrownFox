import { afterEach, describe, expect, it, vi } from "vitest";
import { ExtensionMethods, type RpcPeer } from "@quickbrownfox/protocol";
import { createRegistry, type CommandSpec } from "../src/commands.ts";
import { Session } from "../src/session.ts";
import { BROWSER_TOOL, callTool, MAX_CALL_IMAGES, MAX_OUTPUT_CHARS, type EngineOptions } from "../src/engine.ts";

/** Commands that record what ran, so tests can check order and stopping. */
function fixture() {
  const ran: string[] = [];
  const specs: CommandSpec[] = [
    {
      name: "echo",
      summary: "Print the words.",
      args: [{ name: "words", rest: true }],
      async run(_, { args }) {
        ran.push(`echo ${args.join(" ")}`);
        return args.join(" ");
      },
    },
    {
      name: "noop",
      summary: "Do nothing.",
      async run() {
        ran.push("noop");
      },
    },
    {
      name: "boom",
      summary: "Fail.",
      async run() {
        ran.push("boom");
        throw new Error("it went boom; try again");
      },
    },
    {
      name: "fill",
      summary: "Fill a field.",
      details: "Sets the field's value the way a user's typing would.",
      args: [{ name: "target", required: true }, { name: "text", required: true, secret: true }],
      flags: [
        { name: "submit", summary: "Submit the form afterwards." },
        { name: "delay", short: "d", value: "<ms>", summary: "Wait between keys." },
        { name: "note", value: "<text>", secret: true, summary: "Also type this." },
      ],
      async run() {
        ran.push("fill");
      },
    },
    {
      name: "big",
      summary: "Print a lot.",
      args: [{ name: "lines", required: true }],
      async run(_, { args: [lines] }) {
        ran.push("big");
        return Array.from({ length: Number(lines) }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
      },
    },
  ];
  const session = new Session("Test App");
  specs.push(
    {
      name: "slow",
      summary: "Take this long, on the system clock.",
      args: [{ name: "ms", required: true }],
      async run(_, { args: [ms] }) {
        ran.push(`slow ${ms}`);
        vi.setSystemTime(Date.now() + Number(ms));
      },
    },
    {
      name: "picture",
      summary: "Show a picture.",
      args: [{ name: "name", required: true }],
      async run(_, { args: [name] }) {
        ran.push(`picture ${name}`);
        return { text: `a picture of ${name}`, image: { data: `${name}-data`, mimeType: "image/png" } };
      },
    },
    {
      name: "leave",
      summary: "The App disconnects while this step runs.",
      async run() {
        ran.push("leave");
        session.ended = true;
      },
    },
  );
  const commands = createRegistry(specs);
  const engine = { extension: () => undefined, extensionPort: 1234, session };
  const browser = async (text: string, options: EngineOptions = {}) => {
    const reply = await callTool(engine, BROWSER_TOOL.name, { commands: text }, { commands, ...options });
    return { text: reply.content.map((c) => c.text).join(""), isError: reply.isError === true };
  };
  /** The reply as the App gets it, images and all. */
  const call = (text: string) => callTool(engine, BROWSER_TOOL.name, { commands: text }, { commands });
  return { ran, browser, call };
}

describe("images", () => {
  it("sends a step's image after the text, its line among the others", async () => {
    const { call } = fixture();
    const reply = await call("echo hi\npicture cat\nnoop");
    expect(reply.content).toEqual([
      { type: "text", text: "✓ echo hi\nhi\n✓ picture cat\na picture of cat\n✓ noop" },
      { type: "image", data: "cat-data", mimeType: "image/png" },
    ]);
  });

  it("keeps the images of the steps that ran before a failure", async () => {
    const { call } = fixture();
    const reply = await call("picture cat\nboom\npicture dog");
    expect(reply.isError).toBe(true);
    expect(reply.content.filter((c) => c.type === "image")).toEqual([{ type: "image", data: "cat-data", mimeType: "image/png" }]);
  });

  it("attaches at most a few images to one call, and says which were left out", async () => {
    const { call } = fixture();
    const lines = Array.from({ length: MAX_CALL_IMAGES + 1 }, (_, i) => `picture p${i}`);
    const reply = await call(lines.join("\n"));
    expect(reply.isError).toBeUndefined();
    expect(reply.content.filter((c) => c.type === "image")).toHaveLength(MAX_CALL_IMAGES);
    expect(reply.content[0].text).toContain(`a picture of p${MAX_CALL_IMAGES}\n[image not sent: one call sends at most ${MAX_CALL_IMAGES} images]`);
  });
});

describe("the step runner", () => {
  it("runs several lines in order and reports each finished step", async () => {
    const { ran, browser } = fixture();

    const reply = await browser("echo one\n\n  noop  \r\necho two words");

    expect(ran).toEqual(["echo one", "noop", "echo two words"]);
    expect(reply).toEqual({
      isError: false,
      text: "✓ echo one\none\n✓ noop\n✓ echo two words\ntwo words",
    });
  });

  it("stops at the first error and names the failed step", async () => {
    const { ran, browser } = fixture();

    const reply = await browser("echo a\nboom\necho b\nnoop");

    expect(ran).toEqual(["echo a", "boom"]);
    expect(reply.isError).toBe(true);
    expect(reply.text).toBe(
      "✓ echo a\na\n✗ step 2 of 4 failed: boom\nit went boom; try again\n2 later steps did not run.",
    );
  });

  it("reports a failing single step without step numbers", async () => {
    const { browser } = fixture();
    expect(await browser("boom")).toEqual({ isError: true, text: "✗ boom\nit went boom; try again" });
  });

  it("runs nothing when any line is malformed, and points at help", async () => {
    const { ran, browser } = fixture();

    const reply = await browser('echo a\nfill e1\necho "b');

    expect(ran).toEqual([]);
    expect(reply.isError).toBe(true);
    expect(reply.text).toBe(
      "✗ line 2 of 3 is malformed: fill\nfill: missing <text>. Run `help fill` for usage.\nNo steps ran.",
    );
  });

  it("suggests help for an unknown command", async () => {
    const { browser } = fixture();
    const reply = await browser("teleport home");
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/unknown command "teleport"\. Run `help` for the list of commands\./);
  });

  it("asks for a command when none is given", async () => {
    const { browser } = fixture();
    expect(await browser("  \n ")).toMatchObject({ isError: true, text: expect.stringMatching(/no command given/) });
  });

  it("never echoes secret arguments, even on a malformed line", async () => {
    const { browser } = fixture();

    const ok = await browser('fill e5 "hunter two" --submit -d 5 --note "pass word"');
    const tooMany = await browser("fill e5 hunter two");
    const dashed = await browser("fill e5 -hunter2");

    expect(ok.text).toBe("✓ fill e5 --submit --delay 5 --note");
    expect(tooMany.text).not.toMatch(/hunter|two/);
    expect(dashed.text).not.toMatch(/hunter/);
    expect(dashed.text).toMatch(/fill: unknown flag\. Quote an argument that starts with "-"/);
  });

  it("quotes arguments with spaces in the step line", async () => {
    const { browser } = fixture();
    expect((await browser('echo "a b"')).text.split("\n")[0]).toBe('✓ echo "a b"');
  });
});

describe("help", () => {
  it("lists every command with its summary", async () => {
    const { browser } = fixture();

    const reply = await browser("help");

    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/^✓ help\n/);
    expect(reply.text).toMatch(/stops at the first error/);
    for (const name of ["echo", "noop", "boom", "fill", "big", "help"]) {
      expect(reply.text).toMatch(new RegExp(`^  ${name} +\\S`, "m"));
    }
  });

  it("gives one command's usage, details and flags", async () => {
    const { browser } = fixture();

    const reply = await browser("help fill");

    expect(reply.text).toBe(
      [
        "✓ help fill",
        "Usage: fill <target> <text> [--submit] [--delay <ms>] [--note <text>]",
        "",
        "Fill a field.",
        "",
        "Sets the field's value the way a user's typing would.",
        "",
        "Flags:",
        "  --submit  Submit the form afterwards.",
        "  -d, --delay <ms>  Wait between keys.",
        "  --note <text>  Also type this.",
      ].join("\n"),
    );
  });

  it("rejects an unknown command before any step runs", async () => {
    const { ran, browser } = fixture();
    const reply = await browser("noop\nhelp teleport");
    expect(ran).toEqual([]);
    expect(reply).toEqual({
      isError: true,
      text:
        '✗ line 2 of 2 is malformed: help\nunknown command "teleport". Run `help` for the list of commands.\n' +
        "No steps ran.",
    });
  });

  it("knows the real commands", async () => {
    const reply = await callTool({ extension: () => undefined, extensionPort: 1, session: new Session("Test App") }, "browser", {
      commands: "help\nhelp status",
    });
    const text = reply.content[0]!.text;
    expect(text).toMatch(/^  status +Check/m);
    expect(text).toMatch(/Usage: status$/m);
  });
});

describe("time limits", () => {
  afterEach(() => vi.useRealTimers());

  it("starts no step after the call's limit, and says what did not run", async () => {
    vi.useFakeTimers();
    const { ran, browser } = fixture();

    const reply = await browser("slow 40\nslow 59\necho late\nnoop", { maxCallMs: 100 });

    expect(ran).toEqual(["slow 40", "slow 59", "echo late", "noop"]);
    expect(reply.isError).toBe(false);

    ran.length = 0;
    const capped = await browser("slow 60\nslow 40\necho late\nnoop", { maxCallMs: 100 });

    expect(ran).toEqual(["slow 60", "slow 40"]);
    expect(capped.isError).toBe(true);
    expect(capped.text).toBe(
      "✓ slow 60\n✓ slow 40\n✗ the call ran for its limit of 0.1 s. 2 steps did not run.\n" +
        "Send the rest in another call.",
    );
  });

  it("lets a call run for two minutes by default", async () => {
    vi.useFakeTimers();
    const { ran, browser } = fixture();

    const reply = await browser("slow 119000\nnoop\nslow 1000\nnoop");

    expect(ran).toEqual(["slow 119000", "noop", "slow 1000"]);
    expect(reply.text).toMatch(/limit of 120 s\. 1 step did not run\./);
  });

  it("starts no more steps once the App has disconnected", async () => {
    const { ran, browser } = fixture();

    const reply = await browser("echo a\nleave\necho b\nnoop");

    expect(ran).toEqual(["echo a", "leave"]);
    expect(reply.text).toMatch(/✗ the App disconnected\. 2 steps did not run\.$/);
  });
});

describe("output caps", () => {
  it("leaves output under the cap alone", async () => {
    const { browser } = fixture();
    const reply = await browser("big 10");
    expect(reply.text).not.toMatch(/output cut/);
  });

  it("cuts output over the cap at a line break and says so", async () => {
    const { browser } = fixture();

    const reply = await browser("big 100", { maxOutputChars: 1000 });

    expect(reply.isError).toBe(false);
    expect(reply.text.length).toBeLessThanOrEqual(1000);
    expect(reply.text).toMatch(/^✓ big 100\nline 0 /);
    expect(reply.text).toMatch(/\nline \d+ x+\n\[output cut at 1,000 characters: [\d,]+ more not shown\]$/);
  });

  it("keeps the failure visible when earlier steps fill the cap", async () => {
    const { browser } = fixture();

    const reply = await browser("big 100\nboom\nnoop", { maxOutputChars: 1000 });

    expect(reply.isError).toBe(true);
    expect(reply.text.length).toBeLessThanOrEqual(1000);
    expect(reply.text).toMatch(/\[output cut at 1,000 characters/);
    expect(reply.text).toMatch(/✗ step 2 of 3 failed: boom\nit went boom; try again\n1 later step did not run\.$/);
  });

  it("caps by default", async () => {
    const { browser } = fixture();
    const reply = await browser("big 2000");
    expect(reply.text.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS);
    expect(reply.text).toMatch(/output cut at 25,000 characters/);
  });
});

describe("waiting for the user's consent", () => {
  it("tells the extension how long the call can still wait, so that all its steps' waits share one limit", async () => {
    vi.useFakeTimers();
    try {
      const calls: { method: string; waitMs: unknown }[] = [];
      const extension = {
        call: async (method: string, params: { consentWaitMs?: number }) => {
          calls.push({ method, waitMs: params.consentWaitMs });
          // The first step waits 20 s, the second for longer than is left.
          vi.setSystemTime(Date.now() + (calls.length === 1 ? 20_000 : 30_000));
          return { text: "", cut: 0, url: "https://qbf.test/", title: "", tabId: 7 };
        },
      } as unknown as RpcPeer;
      const session = new Session("Test App");
      session.currentTab = 7;
      const engine = { extension: () => extension, extensionPort: 1234, session, consentDeadline: Date.now() + 45_000 };

      await callTool(engine, BROWSER_TOOL.name, { commands: "get text\nget text\nget text\ngoto https://qbf.test/" });

      expect(calls).toEqual([
        { method: ExtensionMethods.text, waitMs: 45_000 },
        { method: ExtensionMethods.text, waitMs: 25_000 },
        { method: ExtensionMethods.text, waitMs: 0 },
        { method: ExtensionMethods.navigate, waitMs: undefined },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
