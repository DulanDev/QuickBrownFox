/** The small building blocks of the popup and the welcome page. Icons are decoration: every control is named by its text or label. */
import { useEffect, useState, type ReactNode } from "react";
import type { LinkStatus } from "../daemon-link.ts";
import { CircleCheck, CircleDashed, TriangleAlert, type LucideIcon } from "lucide-react";

/** The first characters of a Session's id ("s-" and 6 hex digits): enough to tell one App's Sessions apart. */
export const shortSession = (id: string) => id.slice(0, 8);

/** A section of the page, named by its heading. */
export function Section({ id, title, urgent, children }: { id: string; title: ReactNode; urgent?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} className={urgent ? "urgent" : undefined}>
      <h2 id={`${id}-heading`}>{title}</h2>
      {children}
    </section>
  );
}

export type Tone = "ok" | "idle" | "warn";

const TONE_ICON: Record<Tone, LucideIcon> = { ok: CircleCheck, idle: CircleDashed, warn: TriangleAlert };

/** A line that says how something stands, with an icon and colour for its tone. */
export function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = TONE_ICON[tone];
  return (
    <p className="state" data-tone={tone}>
      <Icon aria-hidden size={14} />
      <span>{children}</span>
    </p>
  );
}

/** The header's short word for how the link to the Daemon stands; the page says it in full below. */
export function StatusPill({ connection, stopped }: { connection?: LinkStatus["connection"]; stopped?: boolean }) {
  const [tone, word] = stopped
    ? ["warn", "Stopped"]
    : !connection
      ? ["idle", "Looking…"]
      : connection === "connected"
        ? ["ok", "Connected"]
        : connection === "refused"
          ? ["warn", "Refused"]
          : ["idle", "Not connected"];
  return (
    <span className="pill" data-tone={tone}>
      {word}
    </span>
  );
}

/** A button, with an icon before its text when it has one. A primary button carries the one accent. */
export function Button({
  icon: Icon,
  primary,
  children,
  ...props
}: { icon?: LucideIcon; primary?: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={primary ? "primary" : undefined} {...props}>
      {Icon && <Icon aria-hidden size={14} />}
      {children}
    </button>
  );
}

export interface ItemAction {
  /** Only a primary action carries an icon; row actions are plain text. */
  icon?: LucideIcon;
  label: string;
  /** The accessible name, which says which Site or App the button is for. */
  name: string;
  onClick: () => void;
  primary?: boolean;
}

/** A list item: text, a note under it if it has one, then buttons. A button stays disabled once pressed, until the list changes. */
export function Item({ text, note, actions }: { text: string; note?: string; actions: ItemAction[] }) {
  const [pressed, setPressed] = useState(false);
  // New actions come with each new list: a request that is still there can be answered again.
  useEffect(() => setPressed(false), [actions]);
  return (
    <li>
      <span>{text}</span>
      {note && <p className="muted">{note}</p>}
      {actions.map(({ icon, label, name, onClick, primary }) => (
        <Button
          key={label}
          icon={icon}
          primary={primary}
          aria-label={name}
          disabled={pressed}
          onClick={() => {
            setPressed(true);
            onClick();
          }}
        >
          {label}
        </Button>
      ))}
    </li>
  );
}
