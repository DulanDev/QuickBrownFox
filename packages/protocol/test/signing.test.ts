import { describe, expect, it, vi } from "vitest";
import { randomHex, SignatureError, SignedChannel, Signer, type SignedEnvelope } from "../src/index.ts";

const KEY = randomHex(32);
const CHANNEL = "ext-nonce.daemon-nonce";

async function pair(key = KEY, channel = CHANNEL) {
  return {
    daemon: await Signer.create(key, channel, "daemon"),
    extension: await Signer.create(key, channel, "extension"),
  };
}

describe("Signer", () => {
  it("opens what the other side sealed", async () => {
    const { daemon, extension } = await pair();
    const envelope = await daemon.seal({ id: 1, method: "extension.ping", params: {} });
    await expect(extension.open(envelope)).resolves.toEqual({ id: 1, method: "extension.ping", params: {} });
  });

  it("refuses an unsigned message", async () => {
    const { extension } = await pair();
    await expect(extension.open({ id: 1, method: "extension.ping", params: {} })).rejects.toBeInstanceOf(SignatureError);
  });

  it("refuses a message signed with another key", async () => {
    const { extension } = await pair();
    const { daemon: impostor } = await pair(randomHex(32));
    await expect(extension.open(await impostor.seal({ id: 1 }))).rejects.toThrow(/wrong signature/);
  });

  it("refuses a message whose payload was changed", async () => {
    const { daemon, extension } = await pair();
    const envelope = await daemon.seal({ id: 1, method: "a" });
    const changed: SignedEnvelope = { ...envelope, payload: JSON.stringify({ id: 1, method: "b" }) };
    await expect(extension.open(changed)).rejects.toThrow(/wrong signature/);
  });

  it("refuses a replayed message", async () => {
    const { daemon, extension } = await pair();
    const envelope = await daemon.seal({ id: 1 });
    await extension.open(envelope);
    await expect(extension.open(envelope)).rejects.toThrow(/out of order or replayed/);
  });

  it("refuses a message from another connection", async () => {
    const { daemon } = await pair(KEY, "old.connection");
    const { extension } = await pair(KEY, CHANNEL);
    await expect(extension.open(await daemon.seal({ id: 1 }))).rejects.toThrow(/wrong signature/);
  });

  it("refuses its own message sent back to it", async () => {
    const { daemon } = await pair();
    const other = await Signer.create(KEY, CHANNEL, "daemon");
    await expect(other.open(await daemon.seal({ id: 1 }))).rejects.toThrow(/wrong signature/);
  });

  it("rejects a key that is not 32 bytes of hex", async () => {
    await expect(Signer.create("1234", CHANNEL, "daemon")).rejects.toThrow(/not a Pairing key/);
  });
});

describe("SignedChannel", () => {
  async function joined() {
    const { daemon, extension } = await pair();
    const toExtension: unknown[] = [];
    const refused = vi.fn();
    let ext!: SignedChannel;
    const d = new SignedChannel(daemon, (text) => ext.receive(JSON.parse(text)), () => {}, () => {});
    ext = new SignedChannel(extension, () => {}, (m) => toExtension.push(m), refused);
    return { d, ext, toExtension, refused };
  }

  it("delivers messages in the order they were sent", async () => {
    const { d, toExtension } = await joined();
    for (let i = 1; i <= 20; i++) d.send({ id: i });
    await vi.waitFor(() => expect(toExtension).toHaveLength(20));
    expect(toExtension).toEqual(Array.from({ length: 20 }, (_, i) => ({ id: i + 1 })));
  });

  it("stops delivering after the first message it refuses", async () => {
    const { d, ext, toExtension, refused } = await joined();
    d.send({ id: 1 });
    await vi.waitFor(() => expect(toExtension).toHaveLength(1));
    ext.receive({ id: 2, method: "extension.ping", params: {} });
    d.send({ id: 3 });
    await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 20));
    expect(toExtension).toEqual([{ id: 1 }]);
  });
});
