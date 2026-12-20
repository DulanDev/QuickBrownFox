/** What `doctor` says about the facts it found: the first step that fails, and what to do about it. */
import { describe, expect, it } from "vitest";
import { diagnose, type Facts } from "../src/diagnosis.ts";

/** Everything in order. */
const HEALTHY: Facts = {
  node: "22.3.0",
  platform: "darwin",
  home: { path: "~/.quickbrownfox" },
  daemon: { version: "0.3.0", port: 8089, startedHere: false },
  extension: { state: "paired", otherRefused: false, extensionVersion: "0.3.0", browserVersion: "151.0", dataConsent: true },
};

const diagnosed = (facts: Partial<Facts>) => diagnose({ ...HEALTHY, ...facts });

it("says that all is well when every step is in order", () => {
  expect(diagnosed({})).toEqual({
    healthy: true,
    text: [
      "✓ Node.js 22.3.0 on darwin",
      "✓ ~/.quickbrownfox can be read and written",
      "✓ The Daemon (0.3.0) runs on port 8089",
      "✓ The QuickBrownFox add-on (0.3.0) is connected, in Firefox 151.0",
      "✓ It is paired, and may share data with AI apps",
      "✓ The add-on and the Daemon work together",
      "",
      "All is well. If an agent still can't use the browser, restart its AI app. To add QuickBrownFox to one, run: npx @dulanh/quickbrownfox setup",
    ].join("\n"),
  });
});

describe("Node.js", () => {
  it("is named when it is older than 20, and nothing after it is explained", () => {
    const { healthy, text } = diagnosed({ node: "18.19.1", home: { path: "~/.quickbrownfox", problem: "no-access" } });

    expect(healthy).toBe(false);
    expect(text).toMatch(/^✗ Node\.js 18\.19\.1 is too old/m);
    expect(text).toMatch(/Install Node\.js 20 or later/);
    expect(text).not.toMatch(/quickbrownfox/);
  });
});

describe("the Daemon", () => {
  it.each([
    ["stopping", { problem: "stopping" }, /^✗ The Daemon is stopping\./m, /Wait half a minute/],
    ["too old to answer", { problem: "older", version: "0.2.0" }, /^✗ The Daemon \(0\.2\.0\) is too old for doctor/m, /Restart your AI app/],
    ["hanging", { problem: "silent", pid: 123 }, /^✗ The Daemon doesn't answer/m, /Check that process 123 is QuickBrownFox.*kill -9 123\b.*restart your AI app.*delete daemon\.json/s],
    ["failing to start", { problem: "cannot-start", log: "~/.quickbrownfox/daemon.log" }, /^✗ The Daemon can't start\.$/m, /end of ~\/\.quickbrownfox\/daemon\.log/],
    ["given a port that is none", { problem: "bad-port-setting" }, /^✗ QUICKBROWNFOX_PORT is not a port number\.$/m, /from 1024 to 65535/],
  ] as const)("is named when it is %s", (_, daemon, problem, next) => {
    const { healthy, text } = diagnosed({ daemon, extension: undefined });

    expect(healthy).toBe(false);
    expect(text).toMatch(problem);
    expect(text.split("Next: ")[1]).toMatch(next);
  });

  it("says how to find a program that this computer can't name, for its system", () => {
    const daemon = { problem: "ports-in-use", ports: [{ port: 8089, program: "node (process 1)" }, { port: 14089 }] } as const;

    expect(diagnosed({ daemon: { ...daemon, ports: [...daemon.ports] } }).text).toMatch(/sudo lsof -nP -iTCP:14089 -sTCP:LISTEN/);
    expect(diagnosed({ daemon: { ...daemon, ports: [...daemon.ports] }, platform: "win32" }).text).toMatch(/netstat -ano \| findstr :14089/);
  });
});

describe("the add-on", () => {
  const paired = HEALTHY.extension as Extract<Facts["extension"], { state: "paired" }>;

  it.each([
    ["absent", { state: "absent" }, /^✗ No QuickBrownFox add-on is connected/m, /^Open Firefox .*\bclick Use default ports there/],
    ["refused", { state: "refused", reason: "Another one is here." }, /^✗ The Daemon refused the QuickBrownFox add-on: "Another one is here\."$/m, /run doctor again/],
    ["holding another key", { state: "different-key" }, /^✗ The QuickBrownFox add-on and the Daemon hold a different Pairing key\.$/m, /^Click Un-pair in the QuickBrownFox popup/],
    ["silent", { state: "silent" }, /^✗ The QuickBrownFox add-on is connected, but doesn't answer\.$/m, /^Restart Firefox/],
    ["not paired", { state: "unpaired", anotherPaired: false, otherRefused: false }, /^✗ This Firefox is not paired yet\.$/m, /Ask your AI app to use the browser.*type the code/],
    ["not the paired one", { state: "unpaired", anotherPaired: true, otherRefused: false }, /^✗ This Firefox profile is not paired: another one is, and it is not connected\.$/m, /open the other profile.*new code/],
    ["without data consent", { ...paired, dataConsent: false }, /^✗ .*may not share data with AI apps/m, /press Allow sharing in its popup/],
    ["older than the Daemon", { ...paired, extensionVersion: "0.2.1", older: "extension" }, /^✗ .*add-on in Firefox \(0\.2\.1\) is older than the Daemon \(0\.3\.0\)\.$/m, /^Update it: in Firefox open about:addons/],
    ["newer than the Daemon", { ...paired, extensionVersion: "0.4.0", older: "daemon" }, /^✗ .*Daemon \(0\.3\.0\) is older than the add-on in Firefox \(0\.4\.0\)\.$/m, /^Restart your AI app/],
  ] as const)("is named when it is %s", (_, extension, problem, next) => {
    const { healthy, text } = diagnosed({ extension });

    expect(healthy).toBe(false);
    expect(text).toMatch(problem);
    const advice = text.split("Next: ")[1];
    expect(advice).toMatch(next);
    // The user reads this, not an agent.
    expect(advice).not.toMatch(/ask the user|\bthey (click|open|press|update)\b/i);
  });

  it("is in order when it is too old to say whether it may share data", () => {
    const { healthy, text } = diagnosed({ extension: { ...paired, dataConsent: undefined } });

    expect(healthy).toBe(true);
    expect(text).toMatch(/^✓ It is paired\. Its version doesn't say whether it may share data with AI apps$/m);
  });

  it("names the program on the first port when the Daemon had to take another, and an older add-on looks only there", () => {
    const daemon = { version: "0.3.0", port: 14089, startedHere: false, firstPortHolder: "node (process 7)" };

    expect(diagnosed({ daemon, extension: { state: "absent" } }).text).toMatch(/^Port 8089 is in use by node \(process 7\)\.$/m);
    expect(diagnosed({ daemon }).text).not.toMatch(/process 7/);
  });

  it("is told its port when it may look only on the first one", () => {
    const { text } = diagnosed({ daemon: { version: "0.3.0", port: 14089, startedHere: true }, extension: { state: "absent" } });

    expect(text).toMatch(/An add-on older than 0\.2\.1 looks only on port 8089: update it first\./);
    expect(text).toMatch(/^No Daemon was running, .* if your AI app's MCP config sets QUICKBROWNFOX_PORT/m);
  });
});
