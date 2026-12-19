/**
 * The generic RPC envelope shared by every link in QuickBrownFox:
 * request `{id, method, params}` ⇄ response `{id, result}` or `{id, error}`.
 *
 * An RpcPeer sits on one end of a message link (a WebSocket, usually).
 * Both ends can call and both can answer, so the same class serves the
 * Daemon, the thin forwarder and the extension.
 */

export type ErrorCode =
  | "TIMEOUT"
  | "NOT_CONNECTED"
  | "UNKNOWN_METHOD"
  | "INTERNAL"
  | (string & {});

export interface RpcRequest {
  id: number;
  method: string;
  params: unknown;
}

export type RpcResponse =
  | { id: number; result: unknown }
  | { id: number; error: WireError };

/** An error as it crosses the link. `data` holds anything the caller needs besides the message. */
export interface WireError {
  code: ErrorCode;
  message: string;
  data?: unknown;
}

export type RpcMessage = RpcRequest | RpcResponse;

export class RpcError extends Error {
  readonly code: ErrorCode;
  /** Anything the caller needs besides the message, such as the document a list of Refs belongs to. */
  readonly data: unknown;
  constructor(code: ErrorCode, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

// Handlers are keyed by method name; params are trusted to match the method.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RpcHandler = (params: any) => unknown;
export type RpcHandlers = Record<string, RpcHandler>;

export interface RpcPeerOptions {
  /** Timeout per method name, in ms. Methods not listed get 30 s. */
  timeouts?: Record<string, number>;
}

export const DEFAULT_TIMEOUT_MS = 30_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: RpcError) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed: RpcError | undefined;

  constructor(
    private readonly send: (message: RpcMessage) => void,
    private readonly handlers: RpcHandlers = {},
    private readonly options: RpcPeerOptions = {},
  ) {}

  /** Call `method` on the other side. */
  call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    const timeoutMs = this.options.timeouts?.[method] ?? DEFAULT_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError("TIMEOUT", `${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (error) {
        this.settle(id, { id, error: toWireError(error, "NOT_CONNECTED") });
      }
    });
  }

  /** Feed one message that arrived from the other side. Ignores anything malformed. */
  receive(message: unknown): void {
    if (!isObject(message) || typeof message.id !== "number") return;
    if (typeof message.method === "string") {
      void this.answer(message as unknown as RpcRequest);
    } else if ("result" in message || "error" in message) {
      this.settle(message.id, message as unknown as RpcResponse);
    }
  }

  /** Fail every pending call and refuse later ones. */
  close(code: ErrorCode, message: string): void {
    this.closed = new RpcError(code, message);
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(this.closed);
    }
  }

  private async answer({ id, method, params }: RpcRequest): Promise<void> {
    const handler = Object.hasOwn(this.handlers, method) ? this.handlers[method] : undefined;
    let response: RpcResponse;
    if (!handler) {
      response = { id, error: { code: "UNKNOWN_METHOD", message: `unknown method ${method}` } };
    } else {
      try {
        response = { id, result: (await handler(params)) ?? null };
      } catch (error) {
        response = { id, error: toWireError(error, "INTERNAL") };
      }
    }
    if (this.closed) return;
    try {
      this.send(response);
    } catch {
      // The link went away; the caller's own timeout or close handles it.
    }
  }

  private settle(id: number, response: RpcResponse): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if ("error" in response) {
      const { code, message, data } = response.error ?? {};
      pending.reject(new RpcError(code ?? "INTERNAL", message ?? "unknown error", data));
    } else {
      pending.resolve(response.result);
    }
  }
}

function toWireError(error: unknown, fallback: ErrorCode): WireError {
  if (error instanceof RpcError) {
    return { code: error.code, message: error.message, ...(error.data !== undefined ? { data: error.data } : {}) };
  }
  return { code: fallback, message: error instanceof Error ? error.message : String(error) };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
