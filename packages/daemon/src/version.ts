declare const __QBF_VERSION__: string;

/** The package version, set at build time. */
export const VERSION: string = typeof __QBF_VERSION__ === "string" ? __QBF_VERSION__ : "0.0.0-dev";
