/** The Audit log section: the newest calls agents made, newest first. */
import { describeResult, type AuditView } from "../audit-view.ts";
import { Section } from "./ui.tsx";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** When an entry was made: the time today, with the day before today. */
function when(at: number): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today ? time.format(date) : `${day.format(date)} ${time.format(date)}`;
}

/** The first characters of a Session's id ("s-" and 6 hex digits): enough to tell one App's Sessions apart. */
const shortSession = (id: string) => id.slice(0, 8);

export function Audit({ audit }: { audit?: AuditView }) {
  const entries = audit?.entries ?? [];
  const total = audit?.total ?? 0;
  return (
    <Section id="audit" title="Audit log">
      {audit && !(total > 0 && total === entries.length) && (
        <p className="muted">
          {total === 0
            ? "No calls yet. Every call an agent makes shows up here, newest first."
            : `The newest ${entries.length} of ${total.toLocaleString()} entries.`}
        </p>
      )}
      <ol className="audit">
        {entries.map((entry, index) => (
          <li key={`${entry.time}-${entry.session}-${index}`} data-ok={String(entry.result.ok)}>
            <div className="meta">{`${when(entry.time)} · ${entry.app} · Session ${shortSession(entry.session)}`}</div>
            <div className="what">
              <code>{entry.command}</code>
              {` · ${entry.site ?? "no Site"} · ${describeResult(entry.result)}`}
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}
