// The small part of web-ext's Node API the harness uses. web-ext ships no types.
declare module "web-ext" {
  interface ExtensionRunner {
    exit(): Promise<void>;
    /** Calls `callback` once Firefox has closed. */
    registerCleanup(callback: () => void): void;
  }
  const webExt: {
    cmd: {
      run(
        options: {
          sourceDir: string;
          firefox?: string;
          firefoxProfile?: string;
          keepProfileChanges?: boolean;
          pref?: Record<string, string | number | boolean>;
          args?: string[];
          noReload?: boolean;
          noInput?: boolean;
        },
        runOptions: { shouldExitProgram: boolean },
      ): Promise<ExtensionRunner>;
    };
  };
  export default webExt;
}
