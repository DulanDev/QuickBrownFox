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
  type LinkMessage,
} from "@quickbrownfox/protocol";
import { WebSocket } from "ws";
import { pairingPath, readPairing, removePairing, writePairing, type PairingRecord } from "./home.ts";
import { PairingCodes, type CodeCheck } from "./pairing-codes.ts";

const HELLO_TIMEOUT_MS = 5_000;

const PAIR_FAILED: Record<Exclude<CodeCheck, "ok">, string> = {
  wrong: "That code is not right. Check it and try again.",
  expired: "That code has expired. Ask your AI app to use the browser again for a new code.",
  none: "No code is waiting. Ask your AI app to use the browser, and it will give you a code.",
  "too-many": "Too many wrong codes. Ask your AI app to use the browser again for a new code.",
};

/** The extension is connected but not paired; the message says what the user must do. */
export class NotPairedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotPairedError";
  }
}

interface Connection {
  ws: WebSocket;
  mode: "greeting" | "unpaired" | "paired";
  profileId?: string;
  /** Signs under both nonces of this connection. */
  channelId?: string;
  /** Set once the link is paired: every message goes through it. */
  signed?: SignedChannel;
  peer?: RpcPeer;
}

export interface ExtensionLinkOptions {
  log(message: string): void;
  timeouts: Record<string, number>;
}

export class ExtensionLink {
  private readonly codes = new PairingCodes();
  /** The connection that holds the link: the one Firefox profile the Daemon talks to. */
  private holder: Connection | undefined;

  private constructor(
    private readonly options: ExtensionLinkOptions,
    private pairing: PairingRecord | undefined,
  ) {}

  static async create(options: ExtensionLinkOptions): Promise<ExtensionLink> {
    return new ExtensionLink(options, await readPairing());
  }

  /**
   * The paired extension, or undefined when none is connected. Throws
   * NotPairedError, with the Pairing code, when it is connected but not paired.
   */
  extension(): RpcPeer | undefined {
    const conn = this.holder;
    if (!conn || conn.mode === "greeting") return undefined;
    if (conn.mode === "paired" && conn.peer && this.pairing?.profileId === conn.profileId) return conn.peer;
    const { code, expiresAt } = this.codes.current();
    const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60_000));
    throw new NotPairedError(
      "QuickBrownFox is not paired with this Firefox yet. Ask the user to click the QuickBrownFox " +
        `button in the Firefox toolbar and type the code ${code} in its popup. ` +
        `The code expires in ${minutes} minute${minutes === 1 ? "" : "s"}. Then try again.`,
    );
  }

  /** Take a new WebSocket from the extension port. */
  accept(ws: WebSocket): void {
    const conn: Connection = { ws, mode: "greeting" };
    const helloTimer = setTimeout(() => ws.close(CLOSE_REFUSED, "no hello"), HELLO_TIMEOUT_MS);
    // Handle messages one at a time: the greeting and Pairing steps await file and crypto work.
    let queue = Promise.resolve();
    ws.on("message", (data) => {
      queue = queue.then(() => this.receive(conn, data)).catch((error: unknown) => {
        this.options.log(`extension link error: ${error instanceof Error ? error.message : error}`);
        ws.close(1011, "internal error");
      });
    });
    ws.on("close", () => {
      clearTimeout(helloTimer);
      conn.peer?.close("NOT_CONNECTED", "extension disconnected");
      if (this.holder === conn) {
        this.holder = undefined;
        this.options.log("extension disconnected");
      }
    });
    ws.once("message", () => clearTimeout(helloTimer));
  }

  private async receive(conn: Connection, data: unknown): Promise<void> {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    let message: unknown;
    try {
      message = JSON.parse(String(data));
    } catch {
      conn.ws.close(CLOSE_BAD_SIGNATURE, "not JSON");
      return;
    }
    switch (conn.mode) {
      case "greeting":
        return this.greet(conn, message);
      case "unpaired":
        return this.pair(conn, message);
      case "paired":
        // The channel checks the signature and closes the link on a bad one.
        return conn.signed!.receive(message);
    }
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
    const holder = this.holder;
    if (holder && holder !== conn && holder.ws.readyState === WebSocket.OPEN) {
      return this.refuse(
        conn,
        holder.profileId === hello.profileId
          ? "This Firefox profile is already connected to QuickBrownFox. Retrying…"
          : "Another Firefox profile is connected to QuickBrownFox. Only one profile at a time can use it.",
      );
    }
    if (this.pairing && this.pairing.profileId !== hello.profileId) {
      return this.refuse(
        conn,
        "Another Firefox profile is paired with QuickBrownFox. Un-pair it in that profile's QuickBrownFox popup. " +
          `If that profile is gone, delete ${pairingPath()} and try again.`,
      );
    }

    this.holder = conn;
    conn.profileId = hello.profileId;
    const nonce = randomHex(16);
    conn.channelId = channelId(hello.nonce, nonce);
    const paired = hello.hasKey && this.pairing !== undefined;
    if (paired) await this.startSigning(conn, this.pairing!.key);
    send(conn.ws, { type: "welcome", nonce, paired });
    conn.mode = paired ? "paired" : "unpaired";
    this.options.log(`extension connected (${paired ? "paired" : "not paired"})`);
  }

  private async pair(conn: Connection, message: unknown): Promise<void> {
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
    await writePairing(record);
    this.pairing = record;
    await this.startSigning(conn, record.key);
    send(conn.ws, { type: "paired", key: record.key });
    conn.mode = "paired";
    this.options.log("paired with a Firefox profile");
  }

  private async startSigning(conn: Connection, key: string): Promise<void> {
    const signer = await Signer.create(key, conn.channelId!, "daemon");
    const signed = new SignedChannel(
      signer,
      (text) => conn.ws.send(text),
      (message) => peer.receive(message),
      (error) => {
        this.options.log(`refused a message from the extension: ${error.message}`);
        conn.ws.close(CLOSE_BAD_SIGNATURE, "message not correctly signed");
      },
    );
    const peer = new RpcPeer(
      (message) => signed.send(message),
      {
        [LinkMethods.unpair]: async () => {
          if (this.holder === conn) await this.forget();
          return {};
        },
      },
      { timeouts: this.options.timeouts },
    );
    conn.signed = signed;
    conn.peer = peer;
  }

  private async forget(): Promise<void> {
    this.pairing = undefined;
    await removePairing();
    this.options.log("un-paired");
  }

  private refuse(conn: Connection, reason: string): void {
    send(conn.ws, { type: "refused", reason });
    conn.ws.close(CLOSE_REFUSED, "refused");
    this.options.log(`refused an extension connection: ${reason}`);
  }
}

function send(ws: WebSocket, message: LinkMessage): void {
  ws.send(JSON.stringify(message));
}
