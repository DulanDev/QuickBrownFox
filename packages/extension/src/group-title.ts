/**
 * The title of a new agent tab group: the App's name, numbered as in
 * "Claude Code (2)" while a group in Firefox already has that title, so the
 * user can tell apart the groups of two Sessions of one App. A group left
 * open by a Session that has ended still counts.
 */
export function groupTitle(app: string, takenTitles: Iterable<string>): string {
  const taken = new Set(takenTitles);
  let title = app;
  for (let n = 2; taken.has(title); n++) title = `${app} (${n})`;
  return title;
}
