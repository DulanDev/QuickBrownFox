/**
 * Stop: the user's switch that fails every in-flight step and refuses every
 * later call, for all Sessions, until they press Resume. It closes nothing.
 *
 * The policy refuses every request while stopped (`PolicyState.stopped`), so
 * a primitive that checks again partway also stops. `guarded` adds the rest:
 * a call refused before it starts, and a running call failed at once.
 */
import { ErrorCodes, RpcError, STOPPED_MESSAGE, type RpcHandler } from "@quickbrownfox/protocol";

const STORAGE_KEY = "stopped";

export class Stop {
  private on = false;
  /** Fails each running guarded call. */
  private readonly running = new Set<(error: RpcError) => void>();
  private readonly loaded: Promise<void>;

  constructor(private readonly onChange: (stopped: boolean) => void) {
    // Stop lasts until Resume, even across a restart of Firefox or the extension.
    this.loaded = browser.storage.local.get(STORAGE_KEY).then(
      ({ [STORAGE_KEY]: stored }) => {
        this.on = this.on || stored === true;
        if (this.on) this.onChange(true);
      },
      () => {},
    );
  }

  /** Whether the user has pressed Stop and not Resume. */
  get stopped(): boolean {
    return this.on;
  }

  async stop(): Promise<void> {
    this.on = true;
    for (const fail of [...this.running]) fail(stoppedError());
    this.running.clear();
    await browser.storage.local.set({ [STORAGE_KEY]: true });
    this.onChange(true);
  }

  async resume(): Promise<void> {
    await this.loaded;
    this.on = false;
    await browser.storage.local.remove(STORAGE_KEY);
    this.onChange(false);
  }

  /** `handler`, refused while stopped, and failed at once if Stop is pressed while it runs. */
  guarded(handler: RpcHandler): RpcHandler {
    return async (params) => {
      await this.loaded;
      if (this.on) throw stoppedError();
      let fail!: (error: RpcError) => void;
      const cut = new Promise<never>((_, reject) => (fail = reject));
      this.running.add(fail);
      try {
        return await Promise.race([handler(params), cut]);
      } finally {
        this.running.delete(fail);
      }
    };
  }
}

function stoppedError(): RpcError {
  return new RpcError(ErrorCodes.stopped, STOPPED_MESSAGE);
}
