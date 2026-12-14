/**
 * The eval group: `eval` is off until the user turns it on here, past a
 * warning of what a script can do. Turning it off refuses the next call.
 */
import { useEffect, useState } from "react";
import { Code, Power } from "lucide-react";
import { ask } from "./background.ts";
import { Button, Section, State } from "./ui.tsx";

const WARNING =
  "A script can do anything the page can: read all of it, act as you on that site, and send what it finds anywhere. " +
  "Agents run scripts only in their own agent tabs, on sites you let them interact with.";

export function EvalControl({ on, show }: { on: boolean; show: (on: boolean) => void }) {
  // A pressed button stays disabled until the background page answers.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [on]);
  const set = (to: boolean) => {
    setBusy(true);
    ask<boolean>({ type: "set-eval", on: to }).then(show, () => setBusy(false));
  };
  return (
    <Section id="eval" title="Eval">
      {on ? (
        <>
          <State tone="warn">On. Agents may run their own scripts in pages. {WARNING}</State>
          <Button icon={Power} disabled={busy} onClick={() => set(false)}>
            Turn off eval
          </Button>
        </>
      ) : (
        <>
          <State tone="idle">Off. Agents can't run their own scripts in pages.</State>
          <State tone="warn">Turn it on only for agents you trust. {WARNING}</State>
          <Button icon={Code} disabled={busy} onClick={() => set(true)}>
            Turn on eval
          </Button>
        </>
      )}
    </Section>
  );
}
