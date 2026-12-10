/**
 * The popup: shows the connection and Pairing state, takes the Pairing code,
 * and un-pairs. All state lives in the background page; this only shows it.
 */
import type { LinkStatus, PairResult } from "./daemon-link.ts";
import type { PopupRequest, StatusChanged } from "./popup-messages.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const connection = $<HTMLParagraphElement>("connection");
const notice = $<HTMLParagraphElement>("notice");
const paired = $<HTMLDivElement>("paired");
const pairForm = $<HTMLFormElement>("pair-form");
const codeInput = $<HTMLInputElement>("code");
const pairMessage = $<HTMLParagraphElement>("pair-message");
const unpairButton = $<HTMLButtonElement>("unpair");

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

browser.runtime.onMessage.addListener((message: StatusChanged) => {
  if (message?.type === "status-changed") render(message.status);
});

void ask<LinkStatus>({ type: "status" }).then(render);
