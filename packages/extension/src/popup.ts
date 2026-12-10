/**
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. It lists agents' requests to read a Site, with Allow Read and
 * Deny, and the Sites agents may read, each with Revoke. All state lives in
 * the background page; this only shows it.
 */
import type { ConsentView } from "./consent.ts";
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

function renderConsent(view: ConsentView): void {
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
}

browser.runtime.onMessage.addListener((message: PopupNotice) => {
  if (message?.type === "status-changed") render(message.status);
  if (message?.type === "consent-changed") renderConsent(message.consent);
});

void ask<LinkStatus>({ type: "status" }).then(render);
void ask<ConsentView>({ type: "consent" }).then(renderConsent);
