/** The longest agent tab group title, in characters, so the tab strip can show it. */
export const MAX_GROUP_TITLE_CHARS = 60;

const PREFIX = "QBF - ";

/**
 * The title of a new agent tab group: "QBF - " and the App's name, numbered as
 * in "QBF - claude-code (2)" while a group in Firefox already has that title,
 * so the user can tell apart the groups of two Sessions of one App. A group
 * left open by a Session that has ended still counts. A long App name is cut
 * so the whole title fits in MAX_GROUP_TITLE_CHARS.
 */
export function groupTitle(app: string, takenTitles: Iterable<string>): string {
  const taken = new Set(takenTitles);
  let title = fit(app, "");
  for (let n = 2; taken.has(title); n++) title = fit(app, ` (${n})`);
  return title;
}

function fit(app: string, suffix: string): string {
  const room = MAX_GROUP_TITLE_CHARS - PREFIX.length - suffix.length;
  const chars = [...app];
  const name = chars.length <= room ? app : `${chars.slice(0, room - 1).join("")}…`;
  return `${PREFIX}${name}${suffix}`;
}
