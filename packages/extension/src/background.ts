/**
 * Background page: keeps the link to the Daemon open, answers its RPC calls,
 * and serves the popup. MV2's persistent background page keeps the
 * WebSocket alive.
 */
import {
  ExtensionMethods,
  type PingResult,
  type RpcHandlers,
  type SessionEndedParams,
} from "@quickbrownfox/protocol";
import { AuditLog } from "./audit.ts";
import { Consent, READ_ANY_SITE_MODES, type ConsentView, type ReadAnySite } from "./consent.ts";
import { waitingForConsent } from "./consent-wait.ts";
import { DaemonLink, type LinkStatus } from "./daemon-link.ts";
import { choosePort, daemonPorts, resetPort, type PortResult } from "./daemon-port.ts";
import { hasDataConsent, watchDataConsent, withDataConsent } from "./data-consent.ts";
import { NetworkCapture } from "./network.ts";
import { Dialogs } from "./dialogs.ts";
import { EvalSetting } from "./eval-setting.ts";
import { ConsoleCapture } from "./console.ts";
import { PageHooks } from "./page-hooks.ts";
import { POPUP_HOOK } from "./page-hooks/popups.ts";
import type { ConsentLevel } from "./policy.ts";
import { Stop } from "./stop.ts";
import { AgentTabs } from "./tabs.ts";
import type { PopupNotice, PopupRequest } from "./popup-messages.ts";
import { WelcomePage } from "./welcome-page.ts";

/** Tell an open popup; with none open there is nobody to tell. */
const notifyPopup = (notice: PopupNotice) => browser.runtime.sendMessage(notice).catch(() => {});

// Consent draws the badge, which shows Stop first. Each refers to the other only once both exist:
// Stop calls back after an await or a press, and Consent asks Stop only after its own await.
const stop = new Stop(
  (stopped) => {
    void consent.showBadge();
    if (!stopped) return;
    // Stop halts every Session: no capture goes on while it lasts, and no step that waits for the user runs after Resume.
    network.stopAll();
    consent.endSteps();
  },
  // After the save, so that an open popup doesn't say "Stopped" while closing Firefox could still undo it.
  (stopped) => {
    notifyPopup({ type: "stop-changed", stopped });
    welcome.changed();
  },
);
const consent = new Consent(
  (view: ConsentView) => notifyPopup({ type: "consent-changed", consent: view }),
  () => stop.isStopped(),
);
// The hooks ask the tabs for each frame's access, so they come after: `tabs` calls back only during an action.
const tabs = new AgentTabs(
  consent,
  () => hooks.settled(),
  () => notifyPopup({ type: "leftovers-changed" }),
  // Their pages were told they are the user's when the last Session ended, or have loaded since without the hooks. Not waited for: one that hangs must not hold up the goto.
  (tabIds) => {
    for (const tabId of tabIds) void hooks.adopt(tabId).catch(() => {});
  },
);
const network = new NetworkCapture();
const audit = new AuditLog(
  () => notifyPopup({ type: "audit-changed" }),
  (params) => tabs.gotoIsPrivate(params),
);
const hooks = new PageHooks((tabId, frameId, url) => tabs.frameAccess(tabId, frameId, url));
const dialogs = new Dialogs(hooks, (params) => tabs.requireInteract(params));
// Only the popup turns eval on or off: no agent call does.
const evalSetting = new EvalSetting((on) => notifyPopup({ type: "eval-changed", on }));
const consoleCapture = new ConsoleCapture(hooks);
hooks.listen(POPUP_HOOK, (frame, event) => tabs.popupBlocked(frame, event));
const welcome = new WelcomePage(async () => {
  const [dataConsent, stopped] = await Promise.all([hasDataConsent(), stop.isStopped()]);
  const { connection, paired } = link.getStatus();
  return { connection, paired, dataConsent, stopped };
});
welcome.start();

watchDataConsent((given) => {
  // Nothing more may be shared: what was captured goes too.
  if (!given) {
    network.stopAll();
    // A step that waits for the user asks again, and is refused for want of data consent.
    consent.askAgain();
  }
  notifyPopup({ type: "data-consent-changed", given });
  welcome.changed();
});

/** With no Session left, the page hooks leave the user's pages alone. */
const afterSessionsEnd = () => {
  if (tabs.hasSessions()) return hooks.refresh().catch(() => {});
  consoleCapture.forgetAll();
  return hooks.deactivate().catch(() => {});
};

/**
 * The agent calls: each recorded in the audit log, refused without data
 * consent, and refused or cut short by Stop. One without consent for its Site
 * waits for the user, inside its one audit entry, and outside the rest, which its next run goes through again.
 */
const agentCalls: RpcHandlers = {
  [ExtensionMethods.navigate]: (params) => tabs.navigate(params),
  [ExtensionMethods.history]: (params) => tabs.history(params),
  [ExtensionMethods.tabInfo]: (params) => tabs.tabInfo(params),
  [ExtensionMethods.text]: (params) => tabs.text(params),
  [ExtensionMethods.links]: (params) => tabs.links(params),
  [ExtensionMethods.markdown]: (params) => tabs.markdown(params),
  [ExtensionMethods.value]: (params) => tabs.value(params),
  [ExtensionMethods.count]: (params) => tabs.count(params),
  [ExtensionMethods.snapshot]: (params) => tabs.snapshot(params),
  [ExtensionMethods.find]: (params) => tabs.find(params),
  [ExtensionMethods.click]: (params) => tabs.act(params, { action: "click" }),
  [ExtensionMethods.dblclick]: (params) => tabs.act(params, { action: "dblclick" }),
  [ExtensionMethods.hover]: (params) => tabs.act(params, { action: "hover" }),
  [ExtensionMethods.drag]: (params) => tabs.drag(params),
  [ExtensionMethods.select]: (params) => tabs.select(params),
  [ExtensionMethods.check]: (params) => tabs.setChecked(params),
  [ExtensionMethods.scroll]: (params) => tabs.scroll(params),
  [ExtensionMethods.wait]: (params) => tabs.wait(params),
  [ExtensionMethods.fill]: (params) => tabs.fill(params),
  [ExtensionMethods.type]: (params) => tabs.type(params),
  [ExtensionMethods.press]: (params) => tabs.press(params),
  [ExtensionMethods.download]: (params) => tabs.download(params),
  [ExtensionMethods.upload]: (params) => tabs.upload(params),
  [ExtensionMethods.screenshot]: (params) => tabs.screenshot(params),
  [ExtensionMethods.tabList]: (params) => tabs.list(params),
  [ExtensionMethods.tabClose]: (params) => tabs.close(params),
  [ExtensionMethods.requests]: async (params) => {
    const tab = await tabs.requireRead(params.session, params.tabId);
    return network.requests(params, tab, (url) => tabs.mayReadFrame(params.session, tab, url));
  },
  [ExtensionMethods.dialog]: (params) => dialogs.queue(params),
  [ExtensionMethods.evaluate]: async (params) => tabs.evaluate(params, await evalSetting.isOn()),
  [ExtensionMethods.console]: async (params) => {
    const tab = await tabs.requireHookedRead(params.session, params.tabId);
    return consoleCapture.console(params, tab, (url) => tabs.mayReadFrame(params.session, tab, url));
  },
};

const handlers: RpcHandlers = {
  ...Object.fromEntries(
    Object.entries(agentCalls).map(([method, handler]) => {
      const run = withDataConsent(dialogs.reporting(method, handler));
      return [method, audit.audited(method, stop.guarded(waitingForConsent(method, run, consent, (params) => audit.runsAgain(params))))];
    }),
  ),
  // The Daemon's own bookkeeping: no agent makes these calls, so they are not logged.
  [ExtensionMethods.sessionEnded]: async ({ session }: SessionEndedParams) => {
    await tabs.endSession(session);
    await afterSessionsEnd();
  },
  [ExtensionMethods.ping]: async (): Promise<PingResult> => ({
    extensionVersion: browser.runtime.getManifest().version,
    browserVersion: (await browser.runtime.getBrowserInfo()).version,
    methods: Object.keys(handlers),
    dataConsent: await hasDataConsent(),
  }),
};

const link = new DaemonLink(handlers, daemonPorts, (status: LinkStatus) => {
  // Every Session lives on the Daemon's link: once it drops, they have all ended.
  if (status.connection !== "connected") {
    tabs.endAllSessions();
    // No agent is left to ask for requests: capture of every tab ends.
    network.stopAll();
    void afterSessionsEnd();
  }
  notifyPopup({ type: "status-changed", status });
  welcome.changed();
});

/** How many of the newest audit entries the popup lists. */
const AUDIT_SHOWN = 100;

/** Once a new port is saved, the link moves there without a restart. */
const moveLink = (result: PortResult): PortResult => {
  if (result.ok) link.followPort();
  return result;
};

/** The user blocked `site` or made it read-only: takes back the answers queued there. Not waited for, as a page that hangs must not hold up the popup. */
const afterRuledOut = (site: string) => void dialogs.withdrawAnswers(site);

/** The user revoked a grant for `site`: takes back the answers of the Sessions that `grants`, what is left, no longer lets act there. Not waited for either. */
const afterRevoke = (site: string, { grants }: ConsentView) =>
  void dialogs.withdrawAnswers(site, (id) =>
    grants.some((g) => g.site === site && g.level === "interact" && (g.session === undefined || g.session.id === id)),
  );

const POPUP_URL = browser.runtime.getURL("popup.html");

browser.runtime.onMessage.addListener((message: PopupRequest, sender) => {
  // Only our popup may pair, un-pair, change the port, change consent or close leftover tabs: never a content script or another extension.
  if (sender.id !== browser.runtime.id || !sender.url?.startsWith(POPUP_URL)) return undefined;
  switch (message?.type) {
    case "status":
      return Promise.resolve(link.getStatus());
    case "pair":
      return link.pair(String(message.code ?? ""));
    case "unpair":
      return link.unpair().then(() => ({ ok: true }));
    case "set-port":
      return choosePort(String(message.port ?? "")).then(moveLink);
    case "reset-port":
      return resetPort().then(moveLink);
    case "consent":
      return consent.view();
    case "allow-read":
      return consent.allowRead(String(message.site)).then(() => consent.view());
    case "allow-interact":
      if (message.duration === "always") return consent.allowInteract(String(message.site), "always").then(() => consent.view());
      if (message.duration !== "session" || !Array.isArray(message.shown)) return undefined;
      return consent.allowInteract(String(message.site), "session", message.shown.map(String)).then(() => consent.view());
    case "deny":
      return consent.deny(String(message.site), levelOf(message.level)).then(() => consent.view());
    case "revoke": {
      const site = String(message.site);
      return consent
        .revoke(site, levelOf(message.level), typeof message.session === "string" ? message.session : undefined)
        .then(() => consent.view())
        .then((view) => {
          afterRevoke(site, view);
          return view;
        });
    }
    case "block":
      return consent.block(String(message.input ?? "")).then((result) => {
        if (result.ok) afterRuledOut(result.site);
        return result;
      });
    case "unblock":
      return consent.unblock(String(message.site)).then(() => consent.view());
    case "make-read-only": {
      const site = String(message.site);
      return consent.makeReadOnly(site).then(() => {
        afterRuledOut(site);
        return consent.view();
      });
    }
    case "make-typed-read-only":
      return consent.makeTypedReadOnly(String(message.input ?? "")).then((result) => {
        if (result.ok) afterRuledOut(result.site);
        return result;
      });
    case "lift-read-only":
      return consent.liftReadOnly(String(message.site)).then(() => consent.view());
    case "read-any-site":
      if (!READ_ANY_SITE_MODES.includes(message.mode as ReadAnySite)) return undefined;
      return consent.setReadAnySite(message.mode).then(() => consent.view());
    case "set-interaction":
      if (typeof message.on !== "boolean") return undefined;
      return consent.setInteraction(message.on).then(() => {
        // An answer already in a page is an action yet to come. Not waited for: a page that hangs must not hold up the popup.
        if (!message.on) void dialogs.withdrawAnswers();
        return consent.view();
      });
    case "set-waits":
      if (typeof message.on !== "boolean") return undefined;
      return consent.setWaits(message.on).then(() => consent.view());
    case "audit":
      return audit.latest(AUDIT_SHOWN);
    case "data-consent":
      return hasDataConsent();
    case "stop-state":
      return stop.isStopped();
    case "stop":
      return stop.stop().then(() => stop.isStopped());
    case "resume":
      return stop.resume().then(() => stop.isStopped());
    case "eval-state":
      return evalSetting.isOn();
    case "set-eval":
      if (typeof message.on !== "boolean") return undefined;
      return evalSetting.set(message.on).then(() => evalSetting.isOn());
    case "leftovers":
      return tabs.leftovers();
    case "close-leftovers":
      if (!Array.isArray(message.shown)) return undefined;
      return tabs.closeLeftovers(message.shown.map(Number)).then(() => tabs.leftovers());
    default:
      return undefined;
  }
});

/** The consent level a popup message names: Read unless it says Interact. */
function levelOf(level: unknown): ConsentLevel {
  return level === "interact" ? "interact" : "read";
}

link.start();
