/** The agent tab groups that ended Sessions left open, each with Close. Nothing is shown while there are none. */
import type { LeftoverGroup } from "../tabs.ts";
import { useEffect, useState } from "react";
import { ask } from "./background.ts";
import { Button, Item, Section } from "./ui.tsx";

export function Leftovers({ groups, show }: { groups: LeftoverGroup[]; show: (groups: LeftoverGroup[]) => void }) {
  // Close all stays disabled once pressed, until the list changes.
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [groups]);
  if (groups.length === 0) return null;
  const all = groups.flatMap(({ tabIds }) => tabIds);
  const close = (shown: number[]) => void ask<LeftoverGroup[]>({ type: "close-leftovers", shown }).then(show);
  return (
    <Section id="leftovers" title="Tabs agents left open">
      <p className="muted">No running session uses these tabs.</p>
      <ul className="list">
        {groups.map((group) => {
          const { id, tabIds, keptTabIds } = group;
          const name = groupName(group, groups);
          return (
            <Item
              key={id}
              text={name}
              note={keptTabIds.length > 0 ? keptNote(keptTabIds.length) : undefined}
              actions={[{ label: closeLabel(tabIds), name: `${closeLabel(tabIds)} of ${name}`, onClick: () => close(tabIds) }]}
            />
          );
        })}
      </ul>
      {groups.length > 1 && (
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            close(all);
          }}
        >
          {`Close all ${all.length} tabs`}
        </Button>
      )}
    </Section>
  );
}

/** The App's name, and the group's title where the App left several, so the user can find each in the tab strip. */
const groupName = ({ app, title }: LeftoverGroup, groups: LeftoverGroup[]) =>
  groups.filter((g) => g.app === app).length > 1 ? `${app} · ${title}` : app;

const keptNote = (kept: number) => (kept === 1 ? "The tab you put in this group stays open." : `The ${kept} tabs you put in this group stay open.`);

const closeLabel = (tabIds: number[]) => `Close ${tabIds.length} ${tabIds.length === 1 ? "tab" : "tabs"}`;
