/**
 * The welcome page: three steps from installing the extension to Pairing, and how
 * far the user has come. It opens after a first install, and from the popup while
 * nothing is connected. It only shows and copies text: the user pairs in the popup.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, Section, State, StatusPill, type Tone } from "../popup/ui.tsx";
import type { WelcomeState } from "../welcome-page.ts";
import { APP_GUIDES, SETUP_COMMAND, type AppGuide } from "./app-guides.ts";

const EXAMPLE_REQUEST = "Use QuickBrownFox to open example.com and tell me what the page says.";

/** How things stand, as the background page last said. Undefined until it first does. */
function useWelcomeState(): WelcomeState | undefined {
  const [state, setState] = useState<WelcomeState>();
  useEffect(() => {
    const port = browser.runtime.connect();
    port.onMessage.addListener((message) => setState(message as WelcomeState));
    return () => port.disconnect();
  }, []);
  return state;
}

/** The state in words, with its tone. */
function describe(state: WelcomeState | undefined): [Tone, string] {
  if (!state) return ["idle", "Looking for the QuickBrownFox Daemon…"];
  const { connection, paired, dataConsent, stopped } = state;
  if (stopped) return ["warn", "Stopped. Every agent call fails until you press Resume in the QuickBrownFox popup."];
  if (connection === "refused") {
    return ["warn", "Refused by the QuickBrownFox Daemon. Click the QuickBrownFox button in the Firefox toolbar to see why."];
  }
  if (paired && !dataConsent) {
    return ["warn", "Paired, but AI apps can't use this Firefox profile until you allow sharing. Answer Firefox's prompt or, if it has closed, click the QuickBrownFox button in the Firefox toolbar, then Allow sharing."];
  }
  if (connection === "connected") {
    return paired
      ? ["ok", "Paired. AI apps on this computer can use this Firefox profile."]
      : ["ok", "Connected, but not paired yet. Go on with steps 2 and 3."];
  }
  return paired
    ? ["idle", "Paired, but not connected now. Firefox connects again when an AI app uses QuickBrownFox."]
    : ["idle", "Waiting for your AI app. Firefox connects once an app runs the QuickBrownFox server."];
}

export function Welcome() {
  const state = useWelcomeState();
  const [tone, words] = describe(state);
  const paired = state?.paired === true && state.connection !== "refused";
  return (
    <>
      <header>
        <img src="icon.svg" alt="" width="22" height="22" />
        <h1>Set up QuickBrownFox</h1>
        <StatusPill connection={state?.connection} stopped={state?.stopped} />
      </header>
      <main>
        <p>
          QuickBrownFox lets the AI apps on this computer use your Firefox, with your OK for each site. An app reaches
          Firefox through the QuickBrownFox server, a small program that you add to the app once.
        </p>
        <Section id="state" title="How it stands">
          <div role="status">
            <State tone={tone}>{words}</State>
          </div>
        </Section>
        <Section id="add" title={<Step done={paired || state?.connection === "connected"}>1. Add the server to your AI app</Step>}>
          <p>
            You need Node.js 20 or later, which runs the server. If you don't have it, get it from{" "}
            <a href="https://nodejs.org/" target="_blank" rel="noreferrer">
              nodejs.org
            </a>
            .
          </p>
          <h3>All your apps at once</h3>
          <p>
            Run this in a terminal. It finds {listed(APP_GUIDES.map(({ app }) => app))} on your computer, shows the change
            for each one, and makes it only after you say yes.
          </p>
          <Copyable text={SETUP_COMMAND} name="Copy the setup command" primary />
          <h3 id="by-hand">Or one app, by hand</h3>
          <AppTabs />
          <p className="muted">
            Another app that takes MCP servers as JSON can use the text under Claude Desktop. The apps named here are not
            part of QuickBrownFox, and their makers don't endorse it.
          </p>
        </Section>
        <Section id="ask" title={<Step done={paired}>2. Ask the app to open a page</Step>}>
          <p>Restart the app, so that it starts the server. Then ask it something like this:</p>
          <Copyable text={EXAMPLE_REQUEST} name="Copy the request" prose />
          <p>This first time, the app can't open the page yet. It gives you a 6-digit code instead.</p>
        </Section>
        <Section id="code" title={<Step done={paired && state?.dataConsent === true}>3. Type the code</Step>}>
          <p>Click the QuickBrownFox button in the Firefox toolbar and type the code there. It can't be typed on this page.</p>
          <p>
            Firefox then asks if QuickBrownFox may collect browsing activity and website content. Allow it, so that the
            extension can share them with the AI apps you use it with. It doesn't share them with its developer.
          </p>
          <p>Then ask your app again. When it needs a site you have not allowed yet, the button shows a number: click it to answer.</p>
        </Section>
      </main>
    </>
  );
}

const listed = (names: string[]) => new Intl.ListFormat("en").format(names);

/** A step's heading, which says once the step is done. */
function Step({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <>
      <span>{children}</span>{" "}
      {done && (
        <span className="pill" data-tone="ok">
          Done
        </span>
      )}
    </>
  );
}

/** One tab for each App, with how to add the server to it. */
function AppTabs() {
  const [selected, setSelected] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  /** The arrow keys, Home and End move between the tabs; Tab leaves them. */
  function move(event: React.KeyboardEvent) {
    const last = APP_GUIDES.length - 1;
    const to = { ArrowRight: selected === last ? 0 : selected + 1, ArrowLeft: selected === 0 ? last : selected - 1, Home: 0, End: last }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setSelected(to);
    tabs.current[to]?.focus();
  }

  return (
    <>
      <div role="tablist" aria-labelledby="by-hand" onKeyDown={move}>
        {APP_GUIDES.map(({ app }, i) => (
          <button
            key={app}
            type="button"
            role="tab"
            id={`tab-${i}`}
            ref={(tab) => void (tabs.current[i] = tab)}
            aria-selected={i === selected}
            aria-controls={`panel-${i}`}
            tabIndex={i === selected ? 0 : -1}
            onClick={() => setSelected(i)}
          >
            {app}
          </button>
        ))}
      </div>
      {APP_GUIDES.map((guide, i) => (
        <div key={guide.app} role="tabpanel" id={`panel-${i}`} aria-labelledby={`tab-${i}`} hidden={i !== selected}>
          <Guide {...guide} />
        </div>
      ))}
    </>
  );
}

function Guide({ app, steps, note }: AppGuide) {
  return (
    <>
      {steps.map(({ instruction, text }, i) => (
        <div key={text}>
          <p>{instruction}</p>
          <Copyable text={text} name={i === 0 ? `Copy for ${app}` : `Copy for ${app}, the other command`} />
        </div>
      ))}
      {note && <p className="muted">{note}</p>}
    </>
  );
}

/** How long a button says that it copied its text. */
const COPIED_SHOWS_MS = 4_000;

/** A text to use as it is, with a button that copies it. `name` is the button's accessible name. */
function Copyable({ text, name, primary, prose }: { text: string; name: string; primary?: boolean; prose?: boolean }) {
  const [result, setResult] = useState<"copied" | "failed">();
  const shown = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (result !== "copied") return;
    const timer = setTimeout(() => setResult(undefined), COPIED_SHOWS_MS);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      if (shown.current) getSelection()?.selectAllChildren(shown.current);
      setResult("failed");
    }
  }

  return (
    <div className="copyable">
      <pre ref={shown} className={prose ? "prose" : undefined}>
        {text}
      </pre>
      <Button icon={result === "copied" ? Check : Copy} primary={primary} aria-label={name} onClick={copy}>
        {result === "copied" ? "Copied" : "Copy"}
      </Button>
      {/* The button shows it without moving the page; a screen reader hears it from here. */}
      <p role="status" className={result === "copied" ? "unseen" : "notice"}>
        {result === "copied" && "Copied."}
        {result === "failed" && "Firefox could not copy this. It is selected now: copy it with the keyboard."}
      </p>
    </div>
  );
}
