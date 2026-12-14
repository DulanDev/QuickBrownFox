/**
 * The page engine's side of `eval`: runs a script in the page's own context
 * and describes what it gave. The page's own `eval` runs it, reached through
 * `wrappedJSObject`, so the script sees the page's variables, and the page's
 * Content Security Policy applies to it as to the page's own scripts.
 *
 * Values come back with Xray vision waived, so describing them sees what the
 * page's own code would: its getters, its `toJSON`.
 */
import type { EvalResult } from "@quickbrownfox/protocol";
import { describeEvalResult, evalText } from "../eval-result.ts";

/** Firefox's way to give the page a function it can call, such as a callback for its promise. */
declare function exportFunction(fn: (...args: never[]) => unknown, target: object): unknown;
declare const XPCNativeWrapper: { unwrap<T>(value: T): T };

/** How `eval` ended in the page. */
export type EvalAnswer = { ok: EvalResult } | { threw: string } | { timedOut: true };

export async function evaluateInPage({ script, waitMs, max }: { script: string; waitMs: number; max: number }): Promise<EvalAnswer> {
  const page = (window as unknown as { wrappedJSObject: { eval(script: string): unknown; Promise: PromiseConstructor } }).wrappedJSObject;
  let value: unknown;
  try {
    value = page.eval(script);
  } catch (error) {
    return { threw: describeThrown(error) };
  }
  if (!isThenable(value)) return { ok: describeEvalResult(value, max) };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<EvalAnswer>((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), waitMs);
      // The page calls these back: they must be given to it. What it passes them is waived again.
      const fulfilled = exportFunction((settled: unknown) => resolve({ ok: describeEvalResult(waive(settled), max) }), window);
      const rejected = exportFunction((reason: unknown) => resolve({ threw: describeThrown(waive(reason)) }), window);
      try {
        page.Promise.resolve(value).then(fulfilled as (v: unknown) => void, rejected as (r: unknown) => void);
      } catch (error) {
        resolve({ threw: describeThrown(error) });
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

function isThenable(value: unknown): boolean {
  try {
    return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
  } catch {
    return false;
  }
}

function waive<T>(value: T): T {
  return typeof value === "object" && value !== null ? XPCNativeWrapper.unwrap(value) : value;
}

/** The longest description of a thrown value that is not an error. */
const MAX_THROWN_CHARS = 1_000;

/** What the script threw, as the page's console would name it, such as `TypeError: x is undefined`. */
function describeThrown(error: unknown): string {
  try {
    if (typeof error === "object" && error !== null && "message" in error) {
      const { name, message } = error as { name?: unknown; message?: unknown };
      return `${typeof name === "string" && name !== "" ? name : "Error"}: ${String(message)}`.slice(0, MAX_THROWN_CHARS);
    }
    return evalText(describeEvalResult(error, MAX_THROWN_CHARS));
  } catch {
    return "an error QuickBrownFox can't describe";
  }
}
