/**
 * The Daemon's end of the extension link: one Firefox profile at a time,
 * Pairing by a code the user types into the popup, and signed messages
 * after that. See the protocol package's pairing.ts for the exchange.
 */
import {
  CLOSE_BAD_SIGNATURE,
  CLOSE_REFUSED,
  LinkMethods,
  RpcPeer,
  SignedChannel,
  Signer,
  channelId,
  isLinkMessage,
  randomHex,
  RpcError,
  type DaemonPort,
  type ExtensionState,
  type Hello,
  type LinkMessage,
} from "@quickbrownfox/protocol";
import { WebSocket } from "ws";
import { DIFFERENT_KEY, TRIES_AGAIN } from "./advice.ts";
import { checkVersions, ping } from "./compatibility.ts";
import { readPairing, removePairing, writePairing, type PairingRecord } from "./home.ts";
import { PairingCodes, type CodeCheck } from "./pairing-codes.ts";

const HELLO_TIMEOUT_MS = 5_000;
/** How long a connection that says it is the paired profile has to sign a first message. */
const PROOF_TIMEOUT_MS = 5_000;
/** How long a refusal is worth telling agents. A refused extension tries again after 5 seconds, so after this it has gone. */
const REFUSAL_LASTS_MS = 10_000;

const PAIR_FAILED: Record<Exclude<CodeCheck, "ok">, string> = {
  wrong: "That code is not right. Check it and try again.",
  expired: "That code has expired. Ask your AI app to use the browser again for a new code.",
  none: "No code is waiting. Ask your AI app to use the browser, and it will give you a code.",
  "too-many": "Too many wrong codes. Ask your AI app to use the browser again for a new code.",
};

/** An extension is there but can't be used; the message says why and what to do. */
export class ExtensionUnusableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtensionUnusableError";
  }
}

interface Connection {
  ws: WebSocket;
  /** The Daemon's port it came in on. */
  port: number;
  /** "proving": it says it is the paired profile, but has not signed a message yet. */
  mode: "greeting" | "unpaired" | "proving" | "paired";
  profileId?: string;
  /** Signs under both nonces of this connection. */
  channelId?: string;
  /** The Pairing key this connection signs with. */
  key?: string;
  /** Set once the link is paired: every message goes through it. */
  signed?: SignedChannel;
  peer?: RpcPeer;
}

/** Why the last extension that tried to connect was turned away: with a reason that its popup shows, or for its key. */
type Refusal = Extract<ExtensionState, { state: "refused" | "different-key" }>;

/** Who is at the other end of the link. */
type Situation =
  | { state: "absent" }
  | Refusal
  | { state: "unpaired"; anotherPaired: boolean; port: number }
  | { state: "paired"; peer: RpcPeer };

export interface ExtensionLinkOptions {
  log(message: string): void;
  timeouts: Record<string, number>;
}

export class ExtensionLink {
  private readonly codes = new PairingCodes();
  /** The connection that holds the link: the one Firefox profile the Daemon talks to. */
  private holder: Connection | undefined;
  /** Why the last extension that tried to connect was refused, if it was. */
  private refusal: { why: Refusal; at: number; profileId?: string } | undefined;
  /** The last change of holder or Pairing: they run one at a time, as each awaits file or crypto work. */
  private lastChange: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly options: ExtensionLinkOptions,
    private pairing: PairingRecord | undefined,
  ) {}

  static async create(options: ExtensionLinkOptions): Promise<ExtensionLink> {
    return new ExtensionLink(options, await readPairing().catch(() => undefined));
  }

  /**
   * The paired extension, or undefined when none is connected. Throws
   * ExtensionUnusableError when one is connected but not paired, with the
   * Pairing code, and when the last one to try was refused, with the reason.
   */
  extension(): RpcPeer | undefined {
    const situation = this.situation();
    switch (situation.state) {
      case "absent":
        return undefined;
      case "paired":
        return situation.peer;
      case "different-key":
        throw new ExtensionUnusableError(
          `${DIFFERENT_KEY} Ask the user to click Un-pair in the QuickBrownFox popup. Then try again, to get a new code.`,
        );
      case "refused":
        throw new ExtensionUnusableError(
          `The Daemon refused the QuickBrownFox add-on a moment ago: "${situation.reason}" ` +
            `${TRIES_AGAIN} then try again.`,
        );
    }
    const { code, expiresAt } = this.codes.current();
    const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60_000));
    const expires =
      `The code expires in ${minutes} minute${minutes === 1 ? "" : "s"}. ` +
      `If the popup asks for the Daemon's port, it is ${situation.port}. Then try again.`;
    if (situation.anotherPaired) {
      throw new ExtensionUnusableError(
        "This Firefox profile is not paired with QuickBrownFox. Another Firefox profile is paired, and it is not " +
          "connected. Ask the user which one to use. To keep the other profile, they open it in Firefox. To use this " +
          "one instead, such as after reinstalling the add-on, they click the QuickBrownFox button in the Firefox " +
          `toolbar and type the code ${code} in its popup: that replaces the other profile's Pairing. ${expires}`,
      );
    }
    throw new ExtensionUnusableError(
      "QuickBrownFox is not paired with this Firefox yet. Ask the user to click the QuickBrownFox " +
        `button in the Firefox toolbar and type the code ${code} in its popup. ${expires}`,
    );
  }

  /** What `doctor` may know of the extension. Unlike `extension()`, it makes no Pairing code. */
  async inspect(): Promise<ExtensionState> {
    const situation = this.situation();
    switch (situation.state) {
      case "paired":
        try {
          return { state: "paired", otherRefused: this.hasRefusedOther(), ...(await checkVersions(situation.peer)) };
        } catch (error) {
          return { state: error instanceof RpcError && error.code === "NOT_CONNECTED" ? "absent" : "silent" };
        }
      case "unpaired":
        return { state: "unpaired", anotherPaired: situation.anotherPaired, otherRefused: this.hasRefusedOther() };
      default:
        return situation;
    }
  }

  private situation(): Situation {
    const conn = this.holder;
    if (!conn) {
      return this.recentRefusal()?.why ?? { state: "absent" };
    }
    if (conn.mode === "paired" && conn.peer && this.pairing?.profileId === conn.profileId) return { state: "paired", peer: conn.peer };
    return { state: "unpaired", anotherPaired: this.isAnotherPaired(conn.profileId), port: conn.port };
  }

  /** Take a new WebSocket from the extension's port. */
  accept(ws: WebSocket, port: number): void {
    const conn: Connection = { ws, port, mode: "greeting" };
    const helloTimer = setTimeout(() => ws.close(CLOSE_REFUSED, "no hello"), HELLO_TIMEOUT_MS);
    // Handle messages one at a time: the greeting and Pairing steps await file and crypto work.
    let queue = Promise.resolve();
    ws.on("message", (data) => {
      queue = queue.then(() => this.receive(conn, data)).catch((error: unknown) => {
        this.options.log(`extension link error: ${error instanceof Error ? error.message : error}`);
        ws.close(1011, "internal error");
      });
    });
    ws.on("close", (code) => {
      clearTimeout(helloTimer);
      // The link can drop while a new key is handed over: the extension then keeps the key it had, or none.
      if (conn.mode === "proving" && code === CLOSE_BAD_SIGNATURE) {
        this.noteRefusal({ state: "different-key" });
      }
      conn.peer?.close("NOT_CONNECTED", "extension disconnected");
      if (this.holder === conn) {
        this.holder = undefined;
        this.options.log("extension disconnected");
      }
    });
    ws.once("message", () => clearTimeout(helloTimer));
  }

  private async receive(conn: Connection, data: unknown): Promise<void> {
    if (!isOpen(conn)) return;
    let message: unknown;
    try {
      message = JSON.parse(String(data));
    } catch {
      conn.ws.close(CLOSE_BAD_SIGNATURE, "not JSON");
      return;
    }
    switch (conn.mode) {
      case "greeting":
        return this.oneAtATime(() => this.greet(conn, message));
      case "unpaired":
        return this.oneAtATime(() => this.pair(conn, message));
      case "proving":
      case "paired":
        // The channel checks the signature and closes the link on a bad one.
        return conn.signed!.receive(message);
    }
  }

  private oneAtATime<T>(change: () => Promise<T>): Promise<T> {
    const result = this.lastChange.then(change);
    this.lastChange = result.catch(() => {});
    return result;
  }

  private async greet(conn: Connection, hello: unknown): Promise<void> {
    if (
      !isLinkMessage(hello, "hello") ||
      typeof hello.profileId !== "string" ||
      !/^[\w-]{8,64}$/.test(hello.profileId) ||
      typeof hello.nonce !== "string" ||
      typeof hello.hasKey !== "boolean"
    ) {
      conn.ws.close(CLOSE_REFUSED, "expected hello");
      return;
    }
    // An unsigned hello proves nothing, so it may not displace the connection
    // that holds the link, nor change the Pairing. A reloaded extension waits
    // for its old connection to close; it retries on its own.
    if (this.holder && this.hasPairedHolder()) return this.refuse(this.holder, conn, hello);
    // The user may have deleted pairing.json to un-pair. A file that can't be read just now changes nothing.
    this.pairing = await readPairing().catch(() => this.pairing);
    if (!isOpen(conn)) return;
    const claimsPairing = hello.hasKey && this.pairing?.profileId === hello.profileId;
    if (!claimsPairing && this.holder && isOpen(this.holder)) return this.refuse(this.holder, conn, hello);

    conn.profileId = hello.profileId;
    const nonce = randomHex(16);
    conn.channelId = channelId(hello.nonce, nonce);
    if (claimsPairing) {
      await this.startSigning(conn, this.pairing!.key);
      send(conn.ws, { type: "welcome", nonce, paired: true });
      conn.mode = "proving";
      this.askForProof(conn);
      return;
    }
    this.holder = conn;
    this.refusal = undefined;
    send(conn.ws, { type: "welcome", nonce, paired: false, replaces: this.isAnotherPaired(conn.profileId) });
    conn.mode = "unpaired";
    this.options.log("extension connected (not paired)");
  }

  /**
   * A connection that says it is the paired profile gets the link only once it
   * has signed a message: until then no agent's call goes to it, and it
   * displaces nobody. Any call makes it sign its answer; a ping also tells it
   * the Daemon's version, which nothing unsigned may carry.
   */
  private askForProof(conn: Connection): void {
    ping(conn.peer!).catch(() => {});
    const timer = setTimeout(() => {
      if (conn.mode === "proving") conn.ws.close(CLOSE_REFUSED, "no proof of the Pairing");
    }, PROOF_TIMEOUT_MS);
    conn.ws.once("close", () => clearTimeout(timer));
  }

  /** The connection signed with its key: give it the link, in place of a profile that is not paired. */
  private async takeLink(conn: Connection): Promise<void> {
    // Messages that followed the first one end up here too.
    if (conn.mode !== "proving" || !isOpen(conn)) return;
    // Meanwhile a code may have replaced its Pairing, or another connection with the same key was first.
    if (this.pairing?.key !== conn.key || this.hasPairedHolder()) {
      conn.ws.close(CLOSE_REFUSED, "no longer the paired profile");
      return;
    }
    const holder = this.holder;
    this.holder = conn;
    this.refusal = undefined;
    conn.mode = "paired";
    holder?.ws.close(CLOSE_REFUSED, "the paired profile is back");
    this.options.log("extension connected (paired)");
  }

  private async pair(conn: Connection, message: unknown): Promise<void> {
    if (this.holder !== conn || !isOpen(conn)) return;
    if (!isLinkMessage(message, "pair") || typeof message.code !== "string") {
      // Until Pairing, the code is the only thing the extension may send.
      conn.ws.close(CLOSE_BAD_SIGNATURE, "not paired");
      return;
    }
    const result = this.codes.check(message.code);
    if (result !== "ok") {
      send(conn.ws, { type: "pair-failed", reason: PAIR_FAILED[result] });
      return;
    }
    const record = { profileId: conn.profileId!, key: randomHex(32) };
    const replaced = this.isAnotherPaired(record.profileId);
    await writePairing(record);
    this.pairing = record;
    await this.startSigning(conn, record.key);
    send(conn.ws, { type: "paired", key: record.key });
    conn.mode = "paired";
    // The popup shows the Daemon's version, so the extension needs it at once.
    ping(conn.peer!).catch(() => {});
    this.options.log(`paired with a Firefox profile${replaced ? ", in place of another one" : ""}`);
  }

  private async startSigning(conn: Connection, key: string): Promise<void> {
    const signer = await Signer.create(key, conn.channelId!, "daemon");
    const signed = new SignedChannel(
      signer,
      (text) => conn.ws.send(text),
      (message) => {
        // An extension that asks for the port hasn't chosen this connection yet: another program may be passing it on.
        const asksPort = (message as { method?: unknown } | null)?.method === LinkMethods.port;
        if (conn.mode === "proving" && !asksPort) void this.oneAtATime(() => this.takeLink(conn));
        peer.receive(message);
      },
      (error) => {
        this.options.log(`refused a message from the extension: ${error.message}`);
        conn.ws.close(CLOSE_BAD_SIGNATURE, "message not correctly signed");
      },
    );
    const peer = new RpcPeer(
      (message) => signed.send(message),
      {
        [LinkMethods.unpair]: () =>
          this.oneAtATime(async () => {
            if (this.holder === conn) await this.forget();
            return {};
          }),
        [LinkMethods.port]: (): DaemonPort => ({ port: conn.port }),
      },
      { timeouts: this.options.timeouts },
    );
    conn.key = key;
    conn.signed = signed;
    conn.peer = peer;
  }

  private async forget(): Promise<void> {
    this.pairing = undefined;
    await removePairing();
    this.options.log("un-paired");
  }

  private hasPairedHolder(): boolean {
    return this.holder?.mode === "paired" && isOpen(this.holder);
  }

  private isAnotherPaired(profileId: string | undefined): boolean {
    return this.pairing !== undefined && this.pairing.profileId !== profileId;
  }

  private noteRefusal(why: Refusal, profileId?: string): void {
    this.refusal = { why, at: Date.now(), profileId };
  }

  private recentRefusal() {
    return this.refusal && Date.now() - this.refusal.at <= REFUSAL_LASTS_MS ? this.refusal : undefined;
  }

  /** Whether a Firefox profile other than the one that holds the link was refused a moment ago. A reloaded add-on is refused too, until its old connection closes. */
  private hasRefusedOther(): boolean {
    const refusal = this.recentRefusal();
    return refusal?.why.state === "refused" && refusal.profileId !== this.holder?.profileId;
  }

  private refuse(holder: Connection, conn: Connection, hello: Hello): void {
    const reason =
      holder.profileId === hello.profileId
        ? "This Firefox profile is already connected to QuickBrownFox. Retrying…"
        : hello.hasKey && this.isAnotherPaired(hello.profileId)
          ? // It was paired before: a code typed in another profile ended that.
            "Another Firefox profile was paired with QuickBrownFox in place of this one, and only one " +
            "profile at a time can use it. To go back to this one, close the profile that is connected now, then pair here with a new code."
          : "Another Firefox profile is connected to QuickBrownFox. Only one profile at a time can use it.";
    this.noteRefusal({ state: "refused", reason }, hello.profileId);
    send(conn.ws, { type: "refused", reason });
    conn.ws.close(CLOSE_REFUSED, "refused");
    this.options.log(`refused an extension connection: ${reason}`);
  }
}

const isOpen = (conn: Connection) => conn.ws.readyState === WebSocket.OPEN;

function send(ws: WebSocket, message: LinkMessage): void {
  ws.send(JSON.stringify(message));
}
