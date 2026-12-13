/** The Stop group: Stop halts every agent at once, and Resume lets them carry on. Neither closes anything. */
import { useEffect, useState } from "react";
import { OctagonX, Play } from "lucide-react";
import { ask } from "./background.ts";
import { Button, Section, State } from "./ui.tsx";

export function StopControl({ stopped, show }: { stopped: boolean; show: (stopped: boolean) => void }) {
  // A pressed button stays disabled until the background page answers.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [stopped]);
  const press = (type: "stop" | "resume") => {
    setBusy(true);
    ask<boolean>({ type }).then(show, () => setBusy(false));
  };
  return (
    <Section id="stop" title={stopped ? "Stopped" : "Stop"} urgent={stopped}>
      {stopped ? (
        <>
          <State tone="warn">Every agent call fails until you press Resume. Tabs, groups and grants are as they were.</State>
          <Button icon={Play} primary disabled={busy} onClick={() => press("resume")}>
            Resume
          </Button>
        </>
      ) : (
        <>
          <State tone="idle">Halt every agent at once. Nothing is closed.</State>
          <Button icon={OctagonX} disabled={busy} onClick={() => press("stop")}>
            Stop all agents
          </Button>
        </>
      )}
    </Section>
  );
}
