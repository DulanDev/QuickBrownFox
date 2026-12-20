/**
 * One connection to one port, from dialling it to the first answer. Anything
 * may be listening there: whatever doesn't answer hello as the Daemon does, and
 * soon, is given up on.
 */
import { CLOSE_BAD_SIGNATURE, isLinkMessage, randomHex, type Hello, type Refused, type Welcome } from "@quickbrownfox/protocol";

/** Who the extension says it is. */
export type Caller = Pick<Hello, "profileId" | "hasKey">;

/** An open connection to a program that answered as the Daemon does. Only a signature proves that it is. */
export class Line {
  private unread: unknown[] = [];
  private reader: ((message: unknown) => void) | undefined;

  constructor(
    readonly ws: WebSocket,
    readonly port: number,
    /** The extension's part of the id the connection signs under. */
    readonly nonce: string,
  ) {}

  get isOpen(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(text: string): void {
    if (this.isOpen) this.ws.send(text);
  }

  close(code = 1000, why = ""): void {
    this.ws.close(code, why);
  }

  /** Hand each message to `reader`, in order, with those that came before. Without one they wait. */
  read(reader: ((message: unknown) => void) | undefined): void {
    this.reader = reader;
    // A reader may stop reading, as when the next message has to wait for a key.
    while (this.reader && this.unread.length > 0) this.reader(this.unread.shift());
  }

  receive(message: unknown): void {
    this.unread.push(message);
    this.read(this.reader);
  }
}

export type Answer = { line: Line; welcome: Welcome } | { refused: string };

/** How long a port has to take the connection, and then to answer hello. */
export interface Patience {
  openMs: number;
  answerMs: number;
}

/**
 * Say hello on `port`. Resolves with the answer, or with undefined, and nothing
 * left open, when no Daemon answers in time or `signal` aborts.
 */
export function dial(port: number, caller: Caller, { openMs, answerMs }: Patience, signal: AbortSignal): Promise<Answer | undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(undefined);
    const ws = new WebSocket(daemonUrl(port));
    const line = new Line(ws, port, randomHex(16));
    const settle = (answer?: Answer) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", giveUp);
      resolve(answer);
      if (!answer || "refused" in answer) ws.close();
    };
    const giveUp = () => settle();
    let timer = setTimeout(giveUp, openMs);
    signal.addEventListener("abort", giveUp);
    ws.addEventListener("close", giveUp);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      timer = setTimeout(giveUp, answerMs);
      line.send(JSON.stringify({ type: "hello", nonce: line.nonce, ...caller, payload: null } satisfies Hello));
    });
    line.read((answer) => {
      line.read(undefined);
      if (isRefused(answer)) settle({ refused: answer.reason });
      else settle(isWelcome(answer) ? { line, welcome: answer } : undefined);
    });
    ws.addEventListener("message", ({ data }) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return ws.close(CLOSE_BAD_SIGNATURE, "not JSON");
      }
      line.receive(message);
    });
  });
}

const isRefused = (answer: unknown): answer is Refused => isLinkMessage(answer, "refused") && typeof answer.reason === "string";
const isWelcome = (answer: unknown): answer is Welcome => isLinkMessage(answer, "welcome") && typeof answer.nonce === "string";

/**
 * The Daemon's address, with a path of its own for each attempt. After a failed
 * attempt Firefox holds back the next one to the same address, port and path,
 * longer each time, up to a minute: too long to wait once the Daemon starts.
 * The Daemon takes any path. Firefox leaves a query out, so that would not do.
 * Asking the port with fetch first would also do, but makes two requests of each
 * attempt, and the WebSocket can still fail after it.
 */
const daemonUrl = (port: number) => `ws://127.0.0.1:${port}/${randomHex(8)}`;
