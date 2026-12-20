/** A `browser.storage.local` in memory, whose reads and writes a test can hold back or fail. */
export interface FakeStorage {
  /** What storage keeps. */
  stored: Record<string, unknown>;
  /** Every write so far, as JSON, oldest first: what storage held even for a moment. */
  writes: string[];
  /** Make later reads wait, until the returned function is called. */
  holdReads(): () => void;
  /** Make later writes wait, until the returned function is called. */
  holdWrites(): () => void;
  failReads(): void;
  failWrites(): void;
}

/** Install a new fake as the `browser` global. */
export function fakeStorage(): FakeStorage {
  const stored: Record<string, unknown> = {};
  const writes: string[] = [];
  let beforeRead: Promise<void> = Promise.resolve();
  let beforeWrite: Promise<void> = Promise.resolve();
  const held = () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    return { gate, release };
  };
  const failing = () => {
    const failure = Promise.reject(new Error("storage is broken"));
    failure.catch(() => {});
    return failure;
  };
  const local = {
    async get(key: string) {
      await beforeRead;
      return key in stored ? { [key]: stored[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      await beforeWrite;
      writes.push(JSON.stringify(items));
      Object.assign(stored, items);
    },
    async remove(key: string) {
      await beforeWrite;
      delete stored[key];
    },
  };
  (globalThis as { browser?: unknown }).browser = { storage: { local } };
  return {
    stored,
    writes,
    holdReads() {
      const { gate, release } = held();
      beforeRead = gate;
      return release;
    },
    holdWrites() {
      const { gate, release } = held();
      beforeWrite = gate;
      return release;
    },
    failReads: () => void (beforeRead = failing()),
    failWrites: () => void (beforeWrite = failing()),
  };
}
