/**
 * The `eval` setting: off until the user turns it on in the popup, past its
 * warning. Only the popup changes it: no RPC method does, so nothing the
 * Daemon or an agent sends can turn it on. It is kept across restarts, as the
 * user left it.
 */
const STORAGE_KEY = "evalOn";

export class EvalSetting {
  private on = false;
  private readonly loaded: Promise<void>;
  /** Changes save one after the other, so the last one is what storage keeps. */
  private saving: Promise<void> = Promise.resolve();

  constructor(
    /**
     * Called once the save of a change has ended, so a restart of Firefox doesn't undo
     * what this announces. A failed save is only logged: the change then holds until Firefox closes.
     */
    private readonly onSaved: (on: boolean) => void,
  ) {
    this.loaded = browser.storage.local.get(STORAGE_KEY).then(
      ({ [STORAGE_KEY]: stored }) => {
        this.on = stored === true;
      },
      (error) => console.warn(`QuickBrownFox could not read whether eval is on: ${String(error)}`),
    );
  }

  /** Whether the user has turned `eval` on, once the saved setting is known. */
  async isOn(): Promise<boolean> {
    await this.loaded;
    return this.on;
  }

  /** The user turned `eval` on or off in the popup. */
  async set(on: boolean): Promise<void> {
    await this.loaded;
    this.on = on;
    this.saving = this.saving.then(async () => {
      const saved = this.on;
      try {
        // Off is stored too, not removed: Firefox's `remove` can resolve before the change is
        // on disk, and `set` can't.
        await browser.storage.local.set({ [STORAGE_KEY]: saved });
      } catch (error) {
        console.warn(`QuickBrownFox could not save whether eval is on: ${String(error)}`);
      }
      this.onSaved(saved);
    });
    await this.saving;
  }
}
