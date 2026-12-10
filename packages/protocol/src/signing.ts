/**
 * Message signing for a paired extension link.
 *
 * Each message travels as `{type: "signed", seq, payload, mac}`. The MAC is
 * HMAC-SHA256 under the Pairing key, over the connection's channel id, the
 * sending side, the sequence number and the payload. So a message is bound
 * to one connection and one direction, and arrives exactly once and in order:
 * a replayed, reflected, reordered or altered message fails to open.
 *
 * Uses WebCrypto, so the same code runs in Node and in the extension.
 */

export type Side = "daemon" | "extension";

export interface SignedEnvelope {
  type: "signed";
  seq: number;
  payload: string;
  mac: string;
}

/** A message that is not a correctly signed envelope for this link. */
export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureError";
  }
}

const KEY_PATTERN = /^[0-9a-f]{64}$/;

/** True if `key` has the shape of a Pairing key: 32 bytes, hex. */
export function isPairingKey(key: unknown): key is string {
  return typeof key === "string" && KEY_PATTERN.test(key);
}

export class Signer {
  private sent = 0;
  private received = 0;

  private constructor(
    private readonly key: CryptoKey,
    private readonly channel: string,
    private readonly me: Side,
  ) {}

  /** A signer for one connection, as seen from side `me`. */
  static async create(keyHex: string, channel: string, me: Side): Promise<Signer> {
    if (!isPairingKey(keyHex)) throw new Error("not a Pairing key");
    const key = await crypto.subtle.importKey(
      "raw",
      fromHex(keyHex),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
    return new Signer(key, channel, me);
  }

  /** Sign `message` as the next message from this side. */
  async seal(message: unknown): Promise<SignedEnvelope> {
    const seq = ++this.sent;
    const payload = JSON.stringify(message);
    const mac = await crypto.subtle.sign("HMAC", this.key, this.macInput(this.me, seq, payload));
    return { type: "signed", seq, payload, mac: toHex(new Uint8Array(mac)) };
  }

  /**
   * Check that `envelope` is the next message from the other side and return
   * what it carries. Throws SignatureError for anything else.
   */
  async open(envelope: unknown): Promise<unknown> {
    if (!isEnvelope(envelope)) throw new SignatureError("message is not signed");
    // Reserve the sequence number before awaiting, so messages are checked in arrival order.
    const expected = ++this.received;
    if (envelope.seq !== expected) throw new SignatureError("message is out of order or replayed");
    const mac = fromHexOrUndefined(envelope.mac);
    const other: Side = this.me === "daemon" ? "extension" : "daemon";
    const valid =
      mac !== undefined &&
      (await crypto.subtle.verify("HMAC", this.key, mac, this.macInput(other, envelope.seq, envelope.payload)));
    if (!valid) throw new SignatureError("message has a wrong signature");
    try {
      return JSON.parse(envelope.payload);
    } catch {
      throw new SignatureError("signed payload is not JSON");
    }
  }

  private macInput(from: Side, seq: number, payload: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(`${this.channel}\n${from}\n${seq}\n${payload}`);
  }
}

/**
 * Carries messages over a raw text link, signing what goes out and checking
 * what comes in, in order. The first message that fails to open calls
 * `onRefused` and nothing after it is delivered: the link is not to be trusted.
 */
export class SignedChannel {
  private outgoing: Promise<void> = Promise.resolve();
  private incoming: Promise<void> = Promise.resolve();
  private failed = false;

  constructor(
    private readonly signer: Signer,
    private readonly sendText: (text: string) => void,
    private readonly deliver: (message: unknown) => void,
    private readonly onRefused: (error: SignatureError) => void,
  ) {}

  send(message: unknown): void {
    if (this.failed) throw new Error("link refused");
    // seal() takes its sequence number at once, so chaining keeps the wire order.
    const sealed = this.signer.seal(message);
    this.outgoing = this.outgoing.then(async () => {
      const envelope = await sealed;
      if (!this.failed) this.sendText(JSON.stringify(envelope));
    });
    this.outgoing.catch(() => {});
  }

  /** Feed one parsed message that arrived on the link. */
  receive(message: unknown): void {
    if (this.failed) return;
    const opened = this.signer.open(message);
    opened.catch(() => {});
    this.incoming = this.incoming.then(async () => {
      if (this.failed) return;
      let payload: unknown;
      try {
        payload = await opened;
      } catch (error) {
        this.failed = true;
        this.onRefused(error instanceof SignatureError ? error : new SignatureError(String(error)));
        return;
      }
      this.deliver(payload);
    });
  }
}

function isEnvelope(value: unknown): value is SignedEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === "signed" &&
    typeof v.seq === "number" &&
    typeof v.payload === "string" &&
    typeof v.mac === "string"
  );
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function fromHexOrUndefined(hex: string): Uint8Array<ArrayBuffer> | undefined {
  return /^(?:[0-9a-f]{2})+$/.test(hex) ? fromHex(hex) : undefined;
}
