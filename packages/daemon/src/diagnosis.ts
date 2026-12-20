/**
 * What `doctor` makes of the facts it found: each step of the connection in
 * order, up to the first one that fails, with what the user can do about it.
 * The text is safe to paste into a public issue, so a fact that is a secret,
 * a Site or a path outside the user's home folder never gets in here.
 */
import { DEFAULT_EXTENSION_PORTS, MAX_EXTENSION_PORT, MIN_EXTENSION_PORT, type ExtensionState } from "@quickbrownfox/protocol";
import { DIFFERENT_KEY, howToChangePort, howToConnect, howToUpdate, TRIES_AGAIN } from "./advice.ts";
import { nameOlder } from "./compatibility.ts";

/** What `doctor` found. A step that was not looked at, because one before it failed, is left out. */
export interface Facts {
  /** The version of Node.js, without its "v". */
  node: string;
  /** The operating system, as Node.js names it. */
  platform: string;
  home: HomeFacts;
  daemon?: DaemonFacts;
  extension?: ExtensionState;
}

export interface HomeFacts {
  /** QuickBrownFox's home folder, or the file in it that has the problem, as the user may show it to others. */
  path: string;
  problem?: "not-a-folder" | "not-a-file" | "cannot-make" | "no-access";
}

export type DaemonFacts =
  /**
   * `startedHere`: none ran, and `doctor` started this one for the check.
   * `firstPortHolder`: the program on the first default port, when the Daemon
   * is on another one and no add-on found it there.
   */
  | { problem?: undefined; version: string; port: number; startedHere: boolean; firstPortHolder?: string }
  /** None can start. `program` is left out when the system doesn't say which one listens there. */
  | { problem: "ports-in-use"; ports: { port: number; program?: string }[] }
  /** The log, as the user may show its path to others, says why. */
  | { problem: "cannot-start"; log: string }
  | { problem: "bad-port-setting" }
  /** It takes no more Apps, and exits soon. */
  | { problem: "stopping" }
  | { problem: "silent"; pid: number }
  /** It is older than `doctor` itself. */
  | { problem: "older"; version: string };

export interface Diagnosis {
  healthy: boolean;
  text: string;
}

/** What one step found: that it is in order, or what is wrong and what to do. */
type Finding = { ok: string } | { problem: string; next: string };

const MIN_NODE = 20;

const STEPS = [nodeStep, homeStep, daemonStep, extensionStep, pairingStep, versionStep];

export function diagnose(facts: Facts): Diagnosis {
  const lines: string[] = [];
  for (const step of STEPS) {
    const finding = step(facts);
    // Not looked at.
    if (!finding) break;
    if ("problem" in finding) {
      return { healthy: false, text: [...lines, `✗ ${finding.problem}`, "", `Next: ${finding.next}`].join("\n") };
    }
    lines.push(`✓ ${finding.ok}`);
  }
  const started = facts.daemon && !facts.daemon.problem && facts.daemon.startedHere;
  return {
    healthy: true,
    text: [
      ...lines,
      "",
      "All is well. If an agent still can't use the browser, restart its AI app. To add QuickBrownFox to one, run: npx @dulanh/quickbrownfox setup",
      ...(started ? [SAME_SETTINGS] : []),
    ].join("\n"),
  };
}

function nodeStep({ node, platform }: Facts): Finding {
  if (Number.parseInt(node, 10) >= MIN_NODE) return { ok: `Node.js ${node} on ${platform}` };
  return {
    problem: `Node.js ${node} is too old for QuickBrownFox.`,
    next: `Install Node.js ${MIN_NODE} or later from https://nodejs.org, then restart your AI app.`,
  };
}

function homeStep({ home: { path, problem } }: Facts): Finding {
  switch (problem) {
    case undefined:
      return { ok: `${path} can be read and written` };
    case "not-a-folder":
      return {
        problem: `${path} is not a folder, and QuickBrownFox keeps its files there.`,
        next: "Move that file away. QuickBrownFox makes the folder itself.",
      };
    case "not-a-file":
      return { problem: `${path} is not a file.`, next: "Move it away. QuickBrownFox makes the file itself." };
    case "no-access":
      return {
        problem: `This user account can't read and write ${path}.`,
        next: "Give your user account read and write access to it. It may belong to another account, such as after running QuickBrownFox with sudo.",
      };
    case "cannot-make":
      return {
        problem: `${path} is not there, and this user account can't make it.`,
        next: "Give your user account write access to the folder it belongs in, or set QUICKBROWNFOX_HOME to a folder you can write to.",
      };
  }
}

function daemonStep({ daemon, platform }: Facts): Finding | undefined {
  if (!daemon) return undefined;
  switch (daemon.problem) {
    case undefined:
      return { ok: `The Daemon (${daemon.version}) ${daemon.startedHere ? "starts," : "runs"} on port ${daemon.port}` };
    case "ports-in-use": {
      const holders = daemon.ports.map(({ port, program }) => `    port ${port}: ${program ?? "a program that can't be named from here"}`);
      const unnamed = daemon.ports.find(({ program }) => !program);
      return {
        problem: ["The Daemon can't start: other programs use every port it may take.", ...holders].join("\n"),
        next:
          `Quit one of those programs. Or use another port: ${howToChangePort("user")}` +
          (unnamed ? ` ${howToFindHolder(unnamed.port, platform)}` : ""),
      };
    }
    case "cannot-start":
      return {
        problem: "The Daemon can't start.",
        next: `The end of ${daemon.log} says why. Before you share that file, remove what you don't want others to see.`,
      };
    case "bad-port-setting":
      return {
        problem: "QUICKBROWNFOX_PORT is not a port number.",
        next: `Set it to a free port from ${MIN_EXTENSION_PORT} to ${MAX_EXTENSION_PORT}, or remove it to use the default ones.`,
      };
    case "stopping":
      return {
        problem: "The Daemon is stopping. It lets the running calls end first.",
        next: "Wait half a minute, then run doctor again.",
      };
    case "silent":
      return {
        problem: `The Daemon doesn't answer (process ${daemon.pid}).`,
        next: howToEndDaemon(daemon.pid, platform),
      };
    case "older":
      return {
        problem: `The Daemon (${daemon.version}) is too old for doctor to ask it more.`,
        next: `${howToUpdate("daemon", "user")} Then run doctor again.`,
      };
  }
}

function extensionStep({ daemon, extension }: Facts): Finding | undefined {
  if (!extension || !daemon || daemon.problem) return undefined;
  switch (extension.state) {
    case "absent":
      return {
        problem: "No QuickBrownFox add-on is connected to the Daemon.",
        next:
          howToConnect(daemon.port, "user") +
          (daemon.firstPortHolder ? `\nPort ${DEFAULT_EXTENSION_PORTS[0]} is in use by ${daemon.firstPortHolder}.` : "") +
          (daemon.startedHere ? `\n${SAME_SETTINGS}` : ""),
      };
    case "refused":
      return {
        problem: `The Daemon refused the QuickBrownFox add-on: "${extension.reason}"`,
        next: `${TRIES_AGAIN} then run doctor again.`,
      };
    case "different-key":
      return {
        problem: DIFFERENT_KEY,
        next: `Click Un-pair in the QuickBrownFox popup. Then pair again. ${HOW_TO_PAIR}`,
      };
    case "silent":
      return {
        problem: "The QuickBrownFox add-on is connected, but doesn't answer.",
        next: "Restart Firefox, or turn the add-on off and on again in about:addons.",
      };
    case "unpaired":
      return { ok: `A QuickBrownFox add-on is connected${extension.otherRefused ? OTHER_REFUSED : ""}` };
    case "paired":
      return {
        ok:
          `The QuickBrownFox add-on (${extension.extensionVersion}) is connected, in Firefox ${extension.browserVersion}` +
          (extension.otherRefused ? OTHER_REFUSED : ""),
      };
  }
}

function pairingStep({ extension }: Facts): Finding | undefined {
  if (extension?.state === "unpaired") {
    return extension.anotherPaired
      ? {
          problem: "This Firefox profile is not paired: another one is, and it is not connected.",
          next: `To use the other one, open the other profile in Firefox. To use this one instead, pair it with a new code. ${HOW_TO_PAIR}`,
        }
      : { problem: "This Firefox is not paired yet.", next: HOW_TO_PAIR };
  }
  if (extension?.state !== "paired") return undefined;
  switch (extension.dataConsent) {
    case true:
      return { ok: "It is paired, and may share data with AI apps" };
    case undefined:
      return { ok: "It is paired. Its version doesn't say whether it may share data with AI apps" };
    case false:
      return {
        problem: "It is paired, but may not share data with AI apps.",
        next: "Click the QuickBrownFox button in the Firefox toolbar, press Allow sharing in its popup, and accept Firefox's prompt.",
      };
  }
}

function versionStep({ daemon, extension }: Facts): Finding | undefined {
  if (extension?.state !== "paired" || !daemon || daemon.problem) return undefined;
  const { older, extensionVersion } = extension;
  if (!older) return { ok: "The add-on and the Daemon work together" };
  return {
    problem: `Some commands won't work. ${nameOlder(older, extensionVersion, daemon.version)}`,
    next: howToUpdate(older, "user"),
  };
}

const OTHER_REFUSED =
  "\n  The Daemon refused another Firefox profile a moment ago: only one at a time can use it. To use that one, close the connected one first.";

const HOW_TO_PAIR =
  "Ask your AI app to use the browser: it gives you a code. Click the QuickBrownFox button in the Firefox toolbar, and type the code into the popup.";

const SAME_SETTINGS =
  "No Daemon was running, so doctor started one for the check. It used this terminal's settings: if your AI app's MCP config sets QUICKBROWNFOX_PORT or QUICKBROWNFOX_HOME, run doctor with the same ones.";

/** The process id comes from a file, so it may be another program's by now. */
function howToEndDaemon(pid: number, platform: string): string {
  const [look, end] = platform === "win32" ? [`tasklist /FI "PID eq ${pid}"`, `taskkill /F /PID ${pid}`] : [`ps -o command= -p ${pid}`, `kill -9 ${pid}`];
  return (
    `Check that process ${pid} is QuickBrownFox's Daemon, with: ${look}\nIf it is, end it with: ${end}\nThen restart your AI app. ` +
    "If it is another program, leave it alone, delete daemon.json in QuickBrownFox's home folder and restart your AI app."
  );
}

const howToFindHolder = (port: number, platform: string) =>
  `To see which program uses a port, run: ${
    platform === "win32" ? `netstat -ano | findstr :${port}` : `sudo lsof -nP -iTCP:${port} -sTCP:LISTEN`
  }`;
