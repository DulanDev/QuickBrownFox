/**
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. It lists agents' requests to read a Site, with Allow Read and
 * Deny, the Read any site switch, the Sites agents may read, each with Revoke, the Blocked sites, each
 * with Unblock, and the newest entries of the audit log. All state lives in
 * the background page; this only shows it.
 */
import { describeResult, type AuditView } from "./audit-view.ts";
import type { BlockResult, ConsentView, ReadAnySite } from "./consent.ts";
import type { LinkStatus, PairResult } from "./daemon-link.ts";
import type { PopupNotice, PopupRequest } from "./popup-messages.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const connection = $<HTMLParagraphElement>("connection");
const notice = $<HTMLParagraphElement>("notice");
const paired = $<HTMLDivElement>("paired");
const pairForm = $<HTMLFormElement>("pair-form");
const codeInput = $<HTMLInputElement>("code");
const pairMessage = $<HTMLParagraphElement>("pair-message");
const unpairButton = $<HTMLButtonElement>("unpair");
const requests = $<HTMLElement>("requests");
const pendingList = $<HTMLUListElement>("pending");
const grantsList = $<HTMLUListElement>("grants");
const noGrants = $<HTMLParagraphElement>("no-grants");
const blockedList = $<HTMLUListElement>("blocked");
const noBlocked = $<HTMLParagraphElement>("no-blocked");
const readAnyState = $<HTMLParagraphElement>("read-any-state");
const readAnyOff = $<HTMLDivElement>("read-any-off");
const readAnyStop = $<HTMLButtonElement>("read-any-stop");
const blockForm = $<HTMLFormElement>("block-form");
const blockInput = $<HTMLInputElement>("block-input");
const blockMessage = $<HTMLParagraphElement>("block-message");
const auditSummary = $<HTMLParagraphElement>("audit-summary");
const auditList = $<HTMLOListElement>("audit");

const ask = <T>(request: PopupRequest) => browser.runtime.sendMessage(request) as Promise<T>;

function render(status: LinkStatus): void {
  connection.dataset.state = status.connection;
  connection.textContent =
    status.connection === "connected"
      ? `Connected to the QuickBrownFox Daemon on port ${status.port}.`
      : status.connection === "refused"
        ? "Refused by the QuickBrownFox Daemon."
        : `Not connected. Waiting for the QuickBrownFox Daemon on port ${status.port}. It starts when an AI app uses QuickBrownFox.`;
  notice.hidden = !status.notice;
  notice.textContent = status.notice ?? "";
  paired.hidden = !status.paired;
  // The code can only be checked by a Daemon that is there to check it.
  pairForm.hidden = status.paired || status.connection !== "connected";
}

pairForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  pairMessage.textContent = "Checking…";
  const result = await ask<PairResult>({ type: "pair", code: codeInput.value });
  pairMessage.textContent = result.ok ? "Paired." : result.reason;
  if (result.ok) codeInput.value = "";
  else codeInput.select();
});

unpairButton.addEventListener("click", async () => {
  unpairButton.disabled = true;
  await ask({ type: "unpair" });
  unpairButton.disabled = false;
  pairMessage.textContent = "Un-paired.";
});

/** A list item: text, then buttons. Each button's accessible name says which Site it is for. */
function item(text: string, buttons: { label: string; name: string; onClick: () => void }[]): HTMLLIElement {
  const li = document.createElement("li");
  const span = document.createElement("span");
  span.textContent = text;
  li.append(span);
  for (const { label, name, onClick } of buttons) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-label", name);
    button.addEventListener("click", () => {
      button.disabled = true;
      onClick();
    });
    li.append(button);
  }
  return li;
}

const change = (request: PopupRequest) => void ask<ConsentView>(request).then(renderConsent);

const READ_ANY_TEXT: Record<ReadAnySite, string> = {
  off: "Off. Agents ask before reading each new site. Turn it on to let agents work without you: they then read every site except your Blocked sites, so block your bank and email first.",
  "until-firefox-closes": "On until Firefox closes. Agents read every site except your Blocked sites, without asking.",
  always: "On. Agents read every site except your Blocked sites, without asking.",
};

function renderReadAnySite(mode: ReadAnySite): void {
  readAnyState.dataset.state = mode === "off" ? "off" : "warn";
  readAnyState.textContent = READ_ANY_TEXT[mode];
  readAnyOff.hidden = mode !== "off";
  readAnyStop.hidden = mode === "off";
  for (const button of [...readAnyOff.querySelectorAll("button"), readAnyStop]) button.disabled = false;
}

const setReadAnySite = (button: HTMLButtonElement, mode: ReadAnySite) =>
  button.addEventListener("click", () => {
    button.disabled = true;
    change({ type: "read-any-site", mode });
  });
setReadAnySite($("read-any-session"), "until-firefox-closes");
setReadAnySite($("read-any-always"), "always");
setReadAnySite(readAnyStop, "off");

function renderConsent(view: ConsentView): void {
  renderReadAnySite(view.readAnySite);
  requests.hidden = view.pending.length === 0;
  pendingList.replaceChildren(
    ...view.pending.map(({ site, apps }) =>
      item(`${apps.join(", ")} asks to read ${site}`, [
        { label: "Allow Read", name: `Allow Read for ${site}`, onClick: () => change({ type: "allow-read", site }) },
        { label: "Deny", name: `Deny ${site}`, onClick: () => change({ type: "deny", site }) },
      ]),
    ),
  );
  noGrants.hidden = view.grants.length > 0;
  grantsList.replaceChildren(
    ...view.grants.map(({ site }) =>
      item(site, [{ label: "Revoke", name: `Revoke ${site}`, onClick: () => change({ type: "revoke", site }) }]),
    ),
  );
  noBlocked.hidden = view.blocked.length > 0;
  blockedList.replaceChildren(
    ...view.blocked.map((site) =>
      item(site, [{ label: "Unblock", name: `Unblock ${site}`, onClick: () => change({ type: "unblock", site }) }]),
    ),
  );
}

blockForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = await ask<BlockResult>({ type: "block", input: blockInput.value });
  blockMessage.textContent = result.ok ? `Blocked ${result.site}.` : result.reason;
  if (result.ok) {
    blockInput.value = "";
    renderConsent(await ask<ConsentView>({ type: "consent" }));
  } else {
    blockInput.select();
  }
});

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

function renderAudit({ entries, total }: AuditView): void {
  auditSummary.hidden = total > 0 && total === entries.length;
  auditSummary.textContent =
    total === 0
      ? "No calls yet. Every call an agent makes shows up here, newest first."
      : `The newest ${entries.length} of ${total.toLocaleString()} entries.`;
  auditList.replaceChildren(
    ...entries.map((entry) => {
      const li = document.createElement("li");
      li.dataset.ok = String(entry.result.ok);
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = `${when(entry.time)} · ${entry.app} · Session ${shortSession(entry.session)}`;
      const what = document.createElement("div");
      what.className = "what";
      what.textContent = `${entry.command} · ${entry.site ?? "no Site"} · ${describeResult(entry.result)}`;
      li.append(meta, what);
      return li;
    }),
  );
}

const refreshAudit = () => void ask<AuditView>({ type: "audit" }).then(renderAudit);

browser.runtime.onMessage.addListener((message: PopupNotice) => {
  if (message?.type === "status-changed") render(message.status);
  if (message?.type === "consent-changed") renderConsent(message.consent);
  if (message?.type === "audit-changed") refreshAudit();
});

void ask<LinkStatus>({ type: "status" }).then(render);
void ask<ConsentView>({ type: "consent" }).then(renderConsent);
refreshAudit();
