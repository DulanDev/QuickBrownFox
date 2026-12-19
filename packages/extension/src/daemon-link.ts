/**
 * The extension's end of the link to the Daemon: connect with backoff, greet,
 * pair with the code the user types in the popup, and sign every message once
 * paired. See the protocol package's pairing.ts for the exchange.
 */
import {
  CLOSE_BAD_SIGNATURE,
  ExtensionMethods,
  LinkMethods,
  PAIRING_CODE_DIGITS,
  RpcPeer,
  SignedChannel,
  Signer,
  channelId,
  isLinkMessage,
  isPairingKey,
  randomHex,
  type LinkMessage,
  type PingParams,
  type RpcHandlers,
} from "@quickbrownfox/protocol";

const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
const UNPAIR_TIMEOUT_MS = 2_000;
/** How long the Daemon has to answer hello. */
const ANSWER_TIMEOUT_MS = 5_000;

/** Why a profile the Daemon let in has to pair. So that nobody replaces a Pairing by accident, it says when the code does that. */
function pairingNotice(replaces: boolean, hadKey: boolean): string | undefined {
  if (!replaces) return hadKey ? "The Daemon no longer knows this Firefox profile. Pair again with a new code." : undefined;
  const other = hadKey
    ? "Another Firefox profile was paired with QuickBrownFox in place of this one."
    : "Another Firefox profile is paired with QuickBrownFox, or this one was before you reinstalled the add-on.";
  return `${other} Pairing this profile replaces that Pairing. To keep the other profile, open it instead.`;
}

/** What the popup shows. */
export interface LinkStatus {
  /** Connected and greeted, refused by the Daemon, or still trying. */
  connection: "connecting" | "connected" | "refused";
  port: number;
  /** The port the extension uses unless the user saves another. */
  defaultPort: number;
  /** This profile holds a Pairing key. */
  paired: boolean;
  /** The Daemon's version, as it said over the signed link. One older than 0.2.1 never says it. */
  daemonVersion?: string;
  /** Why the Daemon refused this profile, or why the Pairing needs redoing. */
  notice?: string;
}

/** The port to connect to, and the default the popup offers as the way back. Both are asked again for every attempt. */
export interface Ports {
  current(): Promise<number>;
  default(): Promise<number>;
}

export type PairResult = { ok: true } | { ok: false; reason: string };

interface Stored {
  profileId: string;
  key?: string;
}

export class DaemonLink {
  private ws: WebSocket | undefined;
  /** Counts the attempts to connect: one that a newer attempt replaced gives up. */
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private mode: "greeting" | "unpaired" | "paired" = "greeting";
  private peer: RpcPeer | undefined;
  private signed: SignedChannel | undefined;
  /** The id this connection signs under, once the Daemon welcomed it. */
  private channel: string | undefined;
  private pendingPair: ((result: PairResult) => void) | undefined;
  private status: LinkStatus = { connection: "connecting", port: 0, defaultPort: 0, paired: false };

  constructor(
    private readonly handlers: RpcHandlers,
    private readonly ports: Ports,
    private readonly onStatus: (status: LinkStatus) => void,
  ) {}

  start(): void {
    void this.connect(FIRST_RETRY_MS);
  }

  /**
   * The user saved a port: leave the current link, or the wait for the next
   * retry, and connect there at once. A working link on that port stays.
   */
  followPort(): void {
    void this.ports.current().then((port) => {
      if (this.status.connection === "connected" && this.status.port === port) return;
      this.reconnect("port changed");
    });
  }

  /** Connect afresh at once, in place of the current link, attempt or wait for a retry. */
  private reconnect(why: string): void {
    clearTimeout(this.retry);
    const old = this.ws;
    this.ws = undefined;
    this.drop();
    old?.close(1000, why);
    // What the Daemon said on the old link no longer holds.
    this.update({ connection: "connecting", notice: undefined });
    void this.connect(FIRST_RETRY_MS);
  }

  getStatus(): LinkStatus {
    return { ...this.status };
  }

  /** Send the code the user typed. Only the popup calls this. */
  async pair(code: string): Promise<PairResult> {
    if (this.status.connection !== "connected") {
      return { ok: false, reason: "Not connected to the QuickBrownFox Daemon. Start your AI app, then try again." };
    }
    if (this.mode !== "unpaired") return { ok: false, reason: "Already paired." };
    if (!new RegExp(`^\\d{${PAIRING_CODE_DIGITS}}$`).test(code.trim())) {
      return { ok: false, reason: `Type the ${PAIRING_CODE_DIGITS}-digit code your AI app gave you.` };
    }
    this.pendingPair?.({ ok: false, reason: "Replaced by a newer attempt." });
    return new Promise<PairResult>((resolve) => {
      this.pendingPair = resolve;
      this.sendPlain({ type: "pair", code: code.trim() });
    });
  }

  /** Forget the Pairing key, here and (if it is reachable) in the Daemon. */
  async unpair(): Promise<void> {
    if (this.mode === "paired" && this.peer) {
      await Promise.race([
        this.peer.call(LinkMethods.unpair).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, UNPAIR_TIMEOUT_MS)),
      ]);
    }
    await browser.storage.local.remove("pairingKey");
    this.update({ paired: false, notice: undefined });
    // Start again as an unpaired link.
    if (this.ws) this.ws.close(1000, "un-paired");
    // Between two links, as after a port change: an attempt under way may still hold the key.
    else this.reconnect("un-paired");
  }

  private async connect(retryMs: number): Promise<void> {
    const attempt = ++this.attempt;
    const [port, defaultPort, stored] = await Promise.all([this.ports.current(), this.ports.default(), loadStored()]);
    if (attempt !== this.attempt) return;
    const nonce = randomHex(16);
    const ws = new WebSocket(daemonUrl(port));
    this.ws = ws;
    this.mode = "greeting";
    this.update({ port, defaultPort, paired: stored.key !== undefined });
    let greeted = false;
    let answerTimer: ReturnType<typeof setTimeout> | undefined;

    const lost = () => {
      clearTimeout(answerTimer);
      // Already left, for another port or for want of an answer: a newer link may be up.
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.drop();
      // A refused profile keeps its notice while it retries, slowly.
      const refused = this.status.connection === "refused";
      if (!refused) this.update({ connection: "connecting" });
      const delay = refused ? MAX_RETRY_MS : greeted ? FIRST_RETRY_MS : retryMs;
      this.retry = setTimeout(() => void this.connect(Math.min(delay * 2, MAX_RETRY_MS)), delay);
    };

    ws.addEventListener("open", () => {
      this.sendPlain({ type: "hello", profileId: stored.profileId, nonce, hasKey: stored.key !== undefined });
      // Any answer will do. A Daemon older than 0.2.1 sends a paired extension nothing after its welcome, so there is no more to wait for.
      answerTimer = setTimeout(() => {
        ws.close(1000, "no answer to hello");
        // The wait was a pause long enough: try again at once.
        retryMs = FIRST_RETRY_MS;
        // Firefox reports the close only once the Daemon agrees or a while has passed: one that hangs never agrees.
        lost();
      }, ANSWER_TIMEOUT_MS);
    });
    // Handle messages one at a time: switching to signed mode awaits crypto work.
    let queue = Promise.resolve();
    ws.addEventListener("message", (event) => {
      clearTimeout(answerTimer);
      queue = queue
        .then(async () => {
          if (ws.readyState !== WebSocket.OPEN) return;
          let message: unknown;
          try {
            message = JSON.parse(String(event.data));
          } catch {
            return this.refuse(ws, "not JSON");
          }
          if (this.mode === "paired") return this.signed!.receive(message);
          if (this.mode === "greeting") {
            greeted = await this.greet(ws, message, stored, nonce);
          } else {
            await this.pairReply(ws, message);
          }
        })
        .catch(() => ws.close(1011, "internal error"));
    });
    ws.addEventListener("close", lost);
  }

  /** End what depended on the link that has just gone. */
  private drop(): void {
    this.peer?.close("NOT_CONNECTED", "Daemon disconnected");
    this.peer = undefined;
    this.signed = undefined;
    // The next one may be another version. Who drops the link updates the status.
    this.status.daemonVersion = undefined;
    this.pendingPair?.({ ok: false, reason: "Lost the connection to the Daemon. Try again." });
    this.pendingPair = undefined;
  }

  /** Handle the Daemon's answer to hello. Returns true once the link is up. */
  private async greet(ws: WebSocket, message: unknown, stored: Stored, nonce: string): Promise<boolean> {
    if (isLinkMessage(message, "refused") && typeof message.reason === "string") {
      this.update({ connection: "refused", notice: message.reason });
      ws.close();
      return false;
    }
    if (!isLinkMessage(message, "welcome") || typeof message.nonce !== "string") {
      this.refuse(ws, "expected welcome");
      return false;
    }
    const channel = channelId(nonce, message.nonce);
    this.channel = channel;
    if (message.paired === true && stored.key) {
      if (!(await this.startSigning(ws, stored.key, channel))) return false;
      this.update({ connection: "connected", paired: true, notice: undefined });
    } else {
      this.mode = "unpaired";
      this.update({
        connection: "connected",
        paired: false,
        notice: pairingNotice(message.replaces === true, stored.key !== undefined),
      });
    }
    return true;
  }

  private async pairReply(ws: WebSocket, message: unknown): Promise<void> {
    const settle = (result: PairResult) => {
      this.pendingPair?.(result);
      this.pendingPair = undefined;
    };
    if (isLinkMessage(message, "pair-failed") && typeof message.reason === "string") {
      return settle({ ok: false, reason: message.reason });
    }
    if (!isLinkMessage(message, "paired") || !isPairingKey(message.key) || !this.pendingPair) {
      // An unpaired link carries nothing else, and a key nobody asked for is not trusted.
      return this.refuse(ws, "unexpected message on an unpaired link");
    }
    await browser.storage.local.set({ pairingKey: message.key });
    if (!(await this.startSigning(ws, message.key, this.channel!))) return;
    this.update({ paired: true, notice: undefined });
    settle({ ok: true });
  }

  /** Sign every message from here on. Returns false when the link was left meanwhile for another port. */
  private async startSigning(ws: WebSocket, key: string, channel: string): Promise<boolean> {
    const signer = await Signer.create(key, channel, "extension");
    if (this.ws !== ws) return false;
    const signed = new SignedChannel(
      signer,
      (text) => ws.send(text),
      (message) => peer.receive(message),
      (error) => {
        console.warn(`QuickBrownFox refused a message from the Daemon: ${error.message}`);
        ws.close(CLOSE_BAD_SIGNATURE, "message not correctly signed");
      },
    );
    const peer = new RpcPeer((message) => signed.send(message), {
      ...this.handlers,
      [ExtensionMethods.ping]: (params: PingParams) => {
        // Each ping says it, but it changes only with the link. A link already left has no say.
        const { daemonVersion } = params;
        if (this.peer === peer && typeof daemonVersion === "string" && daemonVersion !== this.status.daemonVersion) {
          this.update({ daemonVersion });
        }
        return this.handlers[ExtensionMethods.ping]!(params);
      },
    });
    this.signed = signed;
    this.peer = peer;
    this.mode = "paired";
    return true;
  }

  private refuse(ws: WebSocket, why: string): void {
    console.warn(`QuickBrownFox refused a message from the Daemon: ${why}`);
    ws.close(CLOSE_BAD_SIGNATURE, why);
  }

  private sendPlain(message: LinkMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private update(change: Partial<LinkStatus>): void {
    this.status = { ...this.status, ...change };
    this.onStatus(this.getStatus());
  }
}

/**
 * The Daemon's address, with a path of its own for each attempt. After a failed
 * attempt Firefox holds back the next one to the same address, port and path,
 * longer each time, up to a minute: too long to wait once the Daemon starts.
 * The Daemon takes any path. Firefox leaves a query out, so that would not do.
 * Asking the port with fetch first would also do, but makes two requests of each
 * attempt, and the WebSocket can still fail after it.
 */
const daemonUrl = (port: number) => `ws://127.0.0.1:${port}/${randomHex(8)}`;

/** This profile's id (made on first run) and its Pairing key, if any. */
async function loadStored(): Promise<Stored> {
  const { profileId, pairingKey } = await browser.storage.local.get(["profileId", "pairingKey"]);
  let id = typeof profileId === "string" ? profileId : undefined;
  if (!id) {
    id = crypto.randomUUID();
    await browser.storage.local.set({ profileId: id });
  }
  return { profileId: id, key: isPairingKey(pairingKey) ? pairingKey : undefined };
}
