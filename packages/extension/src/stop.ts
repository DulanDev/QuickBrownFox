/**
 * Stop: the user's switch that fails every in-flight step and refuses every
 * later call, for all Sessions, until they press Resume. It closes nothing.
 *
 * The policy refuses every request while stopped (`PolicyState.stopped`), and
 * a primitive asks it again before each change it makes to the browser, so a
 * step that is already running changes nothing more once it next asks.
 * `guarded` adds the rest: a call refused before it starts, and a running
 * call's reply failed at once.
 */
import { ErrorCodes, RpcError, STOPPED_MESSAGE, type RpcHandler } from "@quickbrownfox/protocol";

const STORAGE_KEY = "stopped";

export class Stop {
  private active = false;
  /** Fails each running guarded call. */
  private readonly running = new Set<(error: RpcError) => void>();
  private readonly loaded: Promise<void>;
  /** Stop and Resume save one after the other, so the last press is what storage keeps. */
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly onChange: (stopped: boolean) => void) {
    // Stop lasts until Resume, even across a restart of Firefox or the extension.
    this.loaded = browser.storage.local.get(STORAGE_KEY).then(
      ({ [STORAGE_KEY]: stored }) => {
        if (stored !== true || this.active) return;
        this.active = true;
        this.onChange(true);
      },
      (error) => console.warn(`QuickBrownFox could not read whether it was stopped: ${String(error)}`),
    );
  }

  /** Whether the user has pressed Stop and not Resume, once a Stop saved before a restart is known. */
  async isStopped(): Promise<boolean> {
    await this.loaded;
    return this.active;
  }

  async stop(): Promise<void> {
    this.active = true;
    for (const fail of [...this.running]) fail(stoppedError());
    this.running.clear();
    this.onChange(true);
    await this.save();
  }

  async resume(): Promise<void> {
    await this.loaded;
    this.active = false;
    this.onChange(false);
    await this.save();
  }

  /** `handler`, refused while stopped, and failed at once if Stop is pressed while it runs. */
  guarded(handler: RpcHandler): RpcHandler {
    return async (params) => {
      if (await this.isStopped()) throw stoppedError();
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

  private save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      try {
        if (this.active) await browser.storage.local.set({ [STORAGE_KEY]: true });
        else await browser.storage.local.remove(STORAGE_KEY);
      } catch (error) {
        console.warn(`QuickBrownFox could not save whether it is stopped: ${String(error)}`);
      }
    });
    return this.saving;
  }
}

function stoppedError(): RpcError {
  return new RpcError(ErrorCodes.stopped, STOPPED_MESSAGE);
}
