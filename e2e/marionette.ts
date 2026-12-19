/**
 * A minimal client for Marionette, Firefox's built-in remote protocol.
 *
 * Messages are `length:json`. A command is `[0, id, name, params]` and its
 * answer `[1, id, error, result]`. Firefox greets each connection first.
 */
import { connect as netConnect, type Socket } from "node:net";

export class Marionette {
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private readonly waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private greeted!: () => void;
  private readonly greeting = new Promise<void>((resolve) => (this.greeted = resolve));

  private constructor(private readonly socket: Socket) {
    socket.on("data", (chunk: Buffer) => this.read(chunk));
    socket.on("close", () => {
      for (const { reject } of this.waiting.values()) reject(new Error("Marionette connection closed"));
      this.waiting.clear();
    });
  }

  /** Connect to Firefox's Marionette port, waiting for Firefox to open it. */
  static async connect(port: number, timeoutMs = 30_000): Promise<Marionette> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const socket = await new Promise<Socket>((resolve, reject) => {
          const s = netConnect(port, "127.0.0.1", () => resolve(s));
          s.once("error", reject);
        });
        const client = new Marionette(socket);
        await client.greeting;
        return client;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }

  send<T = unknown>(command: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    const body = JSON.stringify([0, id, command, params]);
    this.socket.write(`${Buffer.byteLength(body)}:${body}`);
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    });
  }

  /** Run `script` in the browser's chrome window; `arguments` holds `args`. */
  async script<T = unknown>(script: string, ...args: unknown[]): Promise<T> {
    const { value } = await this.send<{ value: T }>("WebDriver:ExecuteScript", { script, args });
    return value;
  }

  /** As `script`, for a script that uses `await`. */
  async scriptAsync<T = unknown>(script: string, ...args: unknown[]): Promise<T> {
    const { value } = await this.send<{ value: { result: T } | { error: string } }>("WebDriver:ExecuteAsyncScript", {
      script: `const done = arguments[arguments.length - 1];
        (async function () { ${script} }).apply(window, [...arguments].slice(0, -1))
          .then((result) => done({ result: result ?? null }), (error) => done({ error: String(error) }));`,
      args,
    });
    if ("error" in value) throw new Error(value.error);
    return value.result;
  }

  close(): void {
    this.socket.destroy();
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const colon = this.buffer.indexOf(":");
      if (colon < 0) return;
      const length = Number(this.buffer.subarray(0, colon).toString());
      if (this.buffer.length < colon + 1 + length) return;
      const message = JSON.parse(this.buffer.subarray(colon + 1, colon + 1 + length).toString());
      this.buffer = this.buffer.subarray(colon + 1 + length);
      if (!Array.isArray(message)) {
        this.greeted();
        continue;
      }
      const [, id, error, result] = message as [number, number, { error: string; message: string } | null, unknown];
      const waiter = this.waiting.get(id);
      this.waiting.delete(id);
      if (error) waiter?.reject(new Error(`${error.error}: ${error.message}`));
      else waiter?.resolve(result);
    }
  }
}
