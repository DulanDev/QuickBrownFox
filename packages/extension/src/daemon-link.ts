/**
 * The extension's end of the link to the Daemon: look for it on each port of
 * the list, with backoff, greet, pair with the code the user types in the
 * popup, and sign every message once paired. See the protocol package's
 * pairing.ts for the exchange, and ADR 0012 for what a program that only
 * pretends to be the Daemon can do on another port of the list.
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
  namePorts,
  type DaemonPort,
  type PingParams,
  type RpcError,
  type RpcHandlers,
  type Welcome,
} from "@quickbrownfox/protocol";
import type { DaemonPorts } from "./daemon-port.ts";
import { dial, type Line, type Patience } from "./line.ts";

const FIRST_RETRY_MS = 250;
/** The longest from the start of one look through the ports to the start of the next, unless the look itself takes longer. */
const MAX_RETRY_MS = 5_000;
const UNPAIR_TIMEOUT_MS = 2_000;
/** How long the Daemon has when there is one port to look on: to take the connection, to answer hello, and to prove itself. */
const ONE_PORT: Patience = { openMs: 5_000, answerMs: 5_000 };
/**
 * How long each port of a list has. A Daemon needs some milliseconds. Firefox
 * opens one WebSocket to an address at a time, so a program that says nothing
 * holds up the ports after it.
 */
const LIST: Patience = { openMs: 1_000, answerMs: 1_000 };
/**
 * How long each other port has before the code is sent to this one. A Daemon
 * missed here could cost the code, and others can hold up Firefox's one
 * connection at a time for a while.
 */
const BEFORE_PAIRING: Patience = { openMs: 5_000, answerMs: 1_000 };
/** How long to wait for the old connection to close before a new one: a Daemon that still holds it would refuse the new one. */
const CLOSE_TIMEOUT_MS = 1_000;

/** Why a profile the Daemon let in has to pair. So that nobody replaces a Pairing by accident, it says when the code does that. */
function pairingNotice(replaces: boolean, hadKey: boolean): string | undefined {
  if (!replaces) return hadKey ? "The Daemon no longer knows this Firefox profile. Pair again with a new code." : undefined;
  const other = hadKey
    ? "Another Firefox profile was paired with QuickBrownFox in place of this one."
    : "Another Firefox profile is paired with QuickBrownFox, or this one was before you reinstalled the add-on.";
  return `${other} Pairing this profile replaces that Pairing. To keep the other profile, open it instead.`;
}

/** Several programs answer as the Daemon does, and nothing but the user can tell which one their App uses. */
const severalAnswer = (ports: readonly number[]) =>
  `More than one program answers as the QuickBrownFox Daemon: on ${namePorts(ports, "and")}. To pair with the right one, ` +
  "save the port your AI app names under Daemon port. Type the code after that.";

const UNPROVEN =
  "can't prove that it is the QuickBrownFox Daemon you paired with, so it is not used. If your AI app can't reach " +
  "Firefox, click Un-pair and pair again.";

/** What the popup shows. */
export interface LinkStatus {
  /** Connected and greeted, refused by the Daemon, or still looking. */
  connection: "connecting" | "connected" | "refused";
  /** The port of the Daemon that it is connected to, or refused by. */
  port?: number;
  /** The ports it looks on. */
  ports: readonly number[];
  /** The user chose the port, in place of the default ones. */
  portChosen: boolean;
  /** This profile holds a Pairing key. */
  paired: boolean;
  /** The Daemon's version, as it said over the signed link. One older than 0.2.1 never says it. */
  daemonVersion?: string;
  /** Why the Daemon refused this profile, or why the Pairing needs redoing. */
  notice?: string;
}

export type PairResult = { ok: true } | { ok: false; reason: string };

interface Stored {
  profileId: string;
  key?: string;
}

/** Signed messages over a line. */
interface SignedLink {
  peer: RpcPeer;
  /** The line is the one to use: answer the calls that came, and those to come. */
  trust(): void;
}

/** What answered on a port as the Daemon does. */
type Found =
  /** It proved that it holds the Pairing key. */
  | { as: "paired"; port: number; line: Line; link: SignedLink }
  | { as: "unpaired"; port: number; line: Line; welcome: Welcome }
  | { as: "unproven"; port: number }
  | { as: "refused"; port: number; reason: string };

export class DaemonLink {
  /** The connection in use. */
  private line: Line | undefined;
  /** Set once `line` is paired. */
  private link: SignedLink | undefined;
  /** Ends the look under way: for the Daemon, or over the other ports. Only one runs at a time, as they would hold each other up. */
  private search = new AbortController();
  /** Looks over the other ports from time to time, while the link is unpaired. The first time after `inMs`. */
  private watch: (inMs: number) => void = () => {};
  /** The port on which an unpaired link was lost last. */
  private lostOn: number | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private pendingPair: ((result: PairResult) => void) | undefined;
  private status: LinkStatus = { connection: "connecting", ports: [], portChosen: false, paired: false };

  constructor(
    private readonly handlers: RpcHandlers,
    /** Asked again for every look. */
    private readonly daemonPorts: () => Promise<DaemonPorts>,
    private readonly onStatus: (status: LinkStatus) => void,
  ) {}

  start(): void {
    void this.connect(FIRST_RETRY_MS);
  }

  /**
   * The user changed the port: leave the current link, or the wait for the next
   * look, and look there at once. A paired link on the port they chose stays.
   */
  followPort(): void {
    void this.daemonPorts().then(({ ports, chosen }) => {
      if (this.link && chosen && ports[0] === this.status.port) this.update({ ports, portChosen: chosen });
      else this.reconnect("port changed");
    });
  }

  /** Connect afresh at once, in place of the current link, look or wait for the next one. */
  private reconnect(why: string): void {
    const old = this.leave(why);
    // What the Daemon said on the old link no longer holds.
    this.update({ connection: "connecting", notice: undefined });
    void this.connect(FIRST_RETRY_MS, old && closed(old));
  }

  getStatus(): LinkStatus {
    return { ...this.status };
  }

  /** Send the code the user typed. Only the popup calls this. */
  async pair(code: string): Promise<PairResult> {
    const { line } = this;
    if (!line) {
      return { ok: false, reason: "Not connected to the QuickBrownFox Daemon. Start your AI app, then try again." };
    }
    if (this.link) return { ok: false, reason: "Already paired." };
    if (!new RegExp(`^\\d{${PAIRING_CODE_DIGITS}}$`).test(code.trim())) {
      return { ok: false, reason: `Type the ${PAIRING_CODE_DIGITS}-digit code your AI app gave you.` };
    }
    // Whoever gets the code can pair in this profile's place. A Daemon gave it, so that one runs now: if it is not
    // the only one to answer, this line may lead to another program.
    const { signal } = this.newSearch();
    const rivals = await this.portsThatAnswer(line, signal);
    if (this.line !== line) return { ok: false, reason: LOST };
    // An earlier press paired meanwhile.
    if (this.link) return { ok: true };
    // Not all ports were asked.
    if (signal.aborted) return { ok: false, reason: REPLACED };
    this.watch(MAX_RETRY_MS);
    if (rivals.length > 0) {
      this.update({ notice: severalAnswer(this.inOrder([line.port, ...rivals])) });
      return { ok: false, reason: "The code was not sent, as more than one program answers as the Daemon. See above." };
    }
    this.pendingPair?.({ ok: false, reason: REPLACED });
    return new Promise<PairResult>((resolve) => {
      this.pendingPair = resolve;
      line.send(JSON.stringify({ type: "pair", code: code.trim() }));
    });
  }

  /** Forget the Pairing key, here and (if it is reachable) in the Daemon. */
  async unpair(): Promise<void> {
    if (this.link) await Promise.race([this.link.peer.call(LinkMethods.unpair).catch(() => {}), sleep(UNPAIR_TIMEOUT_MS)]);
    await browser.storage.local.remove("pairingKey");
    this.update({ paired: false });
    // Start again as an unpaired link. A look under way may still hold the key.
    this.reconnect("un-paired");
  }

  /** Look for the Daemon on every port once, and take the link. If there is none, look again in `retryMs`. */
  private async connect(retryMs: number, after?: Promise<void>): Promise<void> {
    const { signal } = this.newSearch();
    await after;
    const startedAt = Date.now();
    const [{ ports, chosen }, stored] = await Promise.all([this.daemonPorts(), loadStored()]);
    if (signal.aborted) return;
    this.update({ ports, portChosen: chosen, paired: stored.key !== undefined });

    let unpaired: Extract<Found, { as: "unpaired" }> | undefined;
    let refused: Extract<Found, { as: "refused" }> | undefined;
    let unproven: number | undefined;
    // A program that let the extension in and then hung up comes last, so that it can't hide the others.
    const order = [...ports].sort((a, b) => Number(a === this.lostOn) - Number(b === this.lostOn));
    this.lostOn = undefined;
    for await (const found of this.look(order, stored, signal)) {
      if (found.as === "paired") {
        unpaired?.line.close();
        return this.takePaired(found.line, found.link);
      }
      if (found.as === "refused") refused ??= found;
      else if (found.as === "unproven") unproven ??= found.port;
      else if (unpaired) found.line.close();
      else unpaired = found;
      // Without a key there is no Daemon to prefer. The watch looks on the other ports.
      if (unpaired && !stored.key) break;
    }
    if (signal.aborted) return unpaired?.line.close();
    if (unpaired) return this.takeUnpaired(unpaired.line, unpaired.welcome, stored);
    if (refused) this.update({ connection: "refused", port: refused.port, notice: refused.reason });
    else {
      const notice = unproven === undefined ? undefined : `The program on port ${unproven} ${UNPROVEN}`;
      this.update({ connection: "connecting", port: undefined, notice });
    }
    this.lookAgain(refused ? MAX_RETRY_MS : retryMs, startedAt);
  }

  private newSearch(): AbortController {
    this.search.abort();
    return (this.search = new AbortController());
  }

  /** Look again `ms` after the last look began, which may have taken longer than that. */
  private lookAgain(ms: number, startedAt = Date.now()): void {
    const delay = Math.max(FIRST_RETRY_MS, startedAt + ms - Date.now());
    this.retry = setTimeout(() => void this.connect(Math.min(ms * 2, MAX_RETRY_MS)), delay);
  }

  /** Greet whatever is on each of `ports`, one at a time, and tell what answered as the Daemon does. */
  private async *look(
    ports: readonly number[],
    { profileId, key }: Stored,
    signal: AbortSignal,
    // `ports` may be a part of the list.
    patience: Patience = this.status.ports.length === 1 ? ONE_PORT : LIST,
  ): AsyncGenerator<Found> {
    for (const port of ports) {
      const answer = await dial(port, { profileId, hasKey: key !== undefined }, patience, signal);
      if (signal.aborted) {
        if (answer && "line" in answer) answer.line.close();
        return;
      }
      if (!answer) continue;
      if ("refused" in answer) {
        yield { as: "refused", port, reason: answer.refused };
        continue;
      }
      const { line, welcome } = answer;
      if (welcome.paired !== true || !key) {
        yield { as: "unpaired", port, line, welcome };
        continue;
      }
      const link = await this.sign(line, key, welcome);
      const proven = await this.isOurDaemon(line, link, patience.answerMs);
      if (signal.aborted) return line.close();
      if (proven) yield { as: "paired", port, line, link };
      else {
        line.close();
        yield { as: "unproven", port };
      }
    }
  }

  /**
   * Whether the program at the other end is the Daemon this profile is paired
   * with, and not one that says so or that passes messages on to it: the answer
   * has to be signed, and to name the port it came from.
   */
  private async isOurDaemon(line: Line, link: SignedLink, timeoutMs: number): Promise<boolean> {
    const port = link.peer.call<DaemonPort | null>(LinkMethods.port).then(
      (answer) => answer?.port,
      // A Daemon older than 0.2.1 signs that it doesn't know the method. It is only ever on the first port of the list, or on the user's.
      (error: RpcError) => (error.code === "UNKNOWN_METHOD" ? this.status.ports[0] : undefined),
    );
    return (await Promise.race([port, sleep(timeoutMs)])) === line.port;
  }

  private takePaired(line: Line, link: SignedLink): void {
    if (!this.take(line)) return;
    this.link = link;
    this.update({ connection: "connected", port: line.port, paired: true, notice: undefined });
    link.trust();
  }

  private takeUnpaired(line: Line, welcome: Welcome, stored: Stored): void {
    if (!this.take(line)) return;
    const notice = pairingNotice(welcome.replaces === true, stored.key !== undefined);
    this.update({ connection: "connected", port: line.port, paired: false, notice });
    line.read((message) => this.pairReply(line, welcome, message));
    this.watch = (inMs) => void this.watchOtherPorts(line, stored, notice, inMs, this.newSearch().signal);
    this.watch(0);
  }

  /** Put `line` in use until it closes, then look again. Returns false when it has closed already. */
  private take(line: Line): boolean {
    this.line = line;
    const lost = () => {
      // Already left for another one.
      if (this.line !== line) return;
      if (!this.link) this.lostOn = line.port;
      this.leave("lost");
      this.update({ connection: "connecting" });
      this.lookAgain(FIRST_RETRY_MS);
    };
    line.ws.addEventListener("close", lost);
    if (!line.isOpen) lost();
    return line.isOpen;
  }

  /**
   * An unpaired link shows nothing of who is at the other end. While it lasts,
   * look on the other ports too: for the Daemon that can prove that it is ours,
   * which takes its place, or for any other, which the user then has to choose from.
   */
  private async watchOtherPorts(
    line: Line,
    stored: Stored,
    notice: string | undefined,
    inMs: number,
    signal: AbortSignal,
  ): Promise<void> {
    const others = this.status.ports.filter((port) => port !== line.port);
    for (let delay = inMs; others.length > 0; ) {
      await sleep(delay);
      if (signal.aborted || this.link) return;
      const startedAt = Date.now();
      const rivals = new Set<number>();
      for await (const found of this.look(others, stored, signal)) {
        if (found.as === "paired") {
          if (!this.link) {
            this.leave("found the paired Daemon");
            return this.takePaired(found.line, found.link);
          }
          found.line.close();
          continue;
        }
        if (found.as === "unpaired") found.line.close();
        rivals.add(found.port);
      }
      if (signal.aborted || this.link) return;
      const shown = rivals.size > 0 ? severalAnswer(this.inOrder([line.port, ...rivals])) : notice;
      if (shown !== this.status.notice) this.update({ notice: shown });
      delay = Math.max(FIRST_RETRY_MS, startedAt + MAX_RETRY_MS - Date.now());
    }
  }

  /** The ports besides `line`'s on which something answers as the Daemon does. */
  private async portsThatAnswer(line: Line, signal: AbortSignal): Promise<number[]> {
    const { profileId } = await loadStored();
    const others = this.status.ports.filter((port) => port !== line.port);
    const answer: number[] = [];
    for await (const found of this.look(others, { profileId }, signal, BEFORE_PAIRING)) {
      if ("line" in found) found.line.close();
      answer.push(found.port);
    }
    return answer;
  }

  private inOrder(ports: number[]): number[] {
    return this.status.ports.filter((port) => ports.includes(port));
  }

  /** Give up the link, the look for one or the wait for the next, and what depended on it. Returns the connection it closes. */
  private leave(why: string): WebSocket | undefined {
    clearTimeout(this.retry);
    this.search.abort();
    const { line } = this;
    this.line = undefined;
    this.link?.peer.close("NOT_CONNECTED", "Daemon disconnected");
    this.link = undefined;
    // The next one may be another Daemon. Who leaves updates the status.
    this.status.daemonVersion = undefined;
    this.status.port = undefined;
    this.pendingPair?.({ ok: false, reason: LOST });
    this.pendingPair = undefined;
    line?.close(1000, why);
    return line?.ws;
  }

  private pairReply(line: Line, welcome: Welcome, message: unknown): void {
    if (isLinkMessage(message, "pair-failed") && typeof message.reason === "string") {
      return this.settlePair({ ok: false, reason: message.reason });
    }
    if (!isLinkMessage(message, "paired") || !isPairingKey(message.key) || !this.pendingPair) {
      // An unpaired link carries nothing else, and a key nobody asked for is not trusted.
      return refuse(line, "unexpected message on an unpaired link");
    }
    // What follows is signed: it waits until the key is in place.
    line.read(undefined);
    void this.startPaired(line, welcome, message.key).catch(() => line.close(1011, "internal error"));
  }

  private async startPaired(line: Line, welcome: Welcome, key: string): Promise<void> {
    await browser.storage.local.set({ pairingKey: key });
    const link = await this.sign(line, key, welcome);
    if (this.line !== line) return;
    this.link = link;
    this.search.abort();
    this.update({ paired: true, notice: undefined });
    link.trust();
    this.settlePair({ ok: true });
  }

  private settlePair(result: PairResult): void {
    this.pendingPair?.(result);
    this.pendingPair = undefined;
  }

  /** Sign every message on `line` from here on. No call is answered until the link is trusted. */
  private async sign(line: Line, key: string, welcome: Welcome): Promise<SignedLink> {
    const signer = await Signer.create(key, channelId(line.nonce, welcome.nonce), "extension");
    let trust!: () => void;
    const trusted = new Promise<void>((resolve) => (trust = resolve));
    const signed = new SignedChannel(
      signer,
      (text) => line.send(text),
      (message) => peer.receive(message),
      (error) => refuse(line, error.message),
    );
    const handlers: RpcHandlers = {
      ...this.handlers,
      [ExtensionMethods.ping]: (params: PingParams) => {
        // Each ping says it, but it changes only with the link. A link already left has no say.
        const { daemonVersion } = params;
        if (this.link?.peer === peer && typeof daemonVersion === "string" && daemonVersion !== this.status.daemonVersion) {
          this.update({ daemonVersion });
        }
        return this.handlers[ExtensionMethods.ping]!(params);
      },
    };
    const onceTrusted = Object.entries(handlers).map(([method, handler]) => [
      method,
      (params: unknown) => trusted.then(() => handler(params)),
    ]);
    const peer = new RpcPeer((message) => signed.send(message), Object.fromEntries(onceTrusted) as RpcHandlers);
    line.ws.addEventListener("close", () => peer.close("NOT_CONNECTED", "Daemon disconnected"));
    line.read((message) => signed.receive(message));
    return { peer, trust };
  }

  private update(change: Partial<LinkStatus>): void {
    this.status = { ...this.status, ...change };
    this.onStatus(this.getStatus());
  }
}

const LOST = "Lost the connection to the Daemon. Try again.";
const REPLACED = "Replaced by a newer attempt.";

function refuse(line: Line, why: string): void {
  console.warn(`QuickBrownFox refused a message from the Daemon: ${why}`);
  line.close(CLOSE_BAD_SIGNATURE, "message not correctly signed");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves a moment after `ws` has closed, or when the Daemon takes too long to agree to that. */
async function closed(ws: WebSocket): Promise<void> {
  if (ws.readyState !== WebSocket.CLOSED) {
    await Promise.race([new Promise((resolve) => ws.addEventListener("close", resolve)), sleep(CLOSE_TIMEOUT_MS)]);
  }
  await sleep(FIRST_RETRY_MS);
}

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
