/**
 * Phase 4's acceptance: the hard eval tasks. Each test does a whole task the
 * way an agent would, through the `browser` tool alone, from `goto` to
 * checking what the page received.
 *
 * Left out, as the spec allows: tasks that need trusted input. None of the
 * nine tasks here needs it: each page acts on the synthetic events
 * QuickBrownFox sends, as most pages do. Where an agent, not the engine, does
 * the hard part (reading a field's name off the text beside it), the test does
 * it the way an agent would, from a Snapshot.
 */
import { describe, expect, it } from "vitest";
import { type BrowserReply } from "./harness.ts";
import { allowInteract, output, refAfter, refIn, run, useTasks } from "./eval-tasks.ts";

const startTask = useTasks("hard");

describe("the hard eval tasks", () => {
  it("sign-up: answers a form whose fields appear one by one and are named only by the text beside them", async () => {
    const { app } = await startTask("join.html");
    const replies: BrowserReply[] = [];
    const step = async (commands: string) => {
      const reply = await run(app, commands);
      replies.push(reply);
      return reply;
    };
    // The fields have no labels: the agent reads each off the text before it in a full Snapshot.
    const form = async () => (await step("snapshot #join")).text;

    let snapshot = await form();
    expect(snapshot).not.toMatch(/user name/);
    await step(`fill ${refAfter(snapshot, "Your email", "textbox")} ada@example.com\nwait --text "Pick a user name"`);
    snapshot = await form();
    await step(`fill ${refAfter(snapshot, "Pick a user name", "textbox")} ada_l\nwait --text "Choose a password"`);
    snapshot = await form();
    await step(`fill ${refAfter(snapshot, "Choose a password", "textbox")} "analytical engine"\nwait --text "Which plan?"`);
    snapshot = await form();
    await step(`select ${refAfter(snapshot, "Which plan?", "combobox")} Team\nwait --text "Team size"`);
    snapshot = await form();
    await step(`fill ${refAfter(snapshot, "Team size", "spinbutton")} 4\nwait getByRole('button', {name: 'Join'})`);
    await step("click getByRole('button', {name: 'Join'})");

    expect(await output(app, "get text #hint")).toBe("Welcome, ada_l!");
    expect(await output(app, "get text #received")).toBe(
      ["email", "ada@example.com", "user", "ada_l", "password", "17 characters", "plan", "team", "size", "4"].join("\n"),
    );
    for (const reply of replies) expect(reply.text).not.toMatch(/analytical/);
  });

  it("payment: pays with a card form in a frame from the payment provider's Site, once the user allows that Site", async () => {
    const { app, firefox } = await startTask("checkout.html");

    // The frame's Site has no consent yet: the Snapshot shows only its line, and the user is asked.
    expect(await output(app, "snapshot")).toMatch(/- iframe "Secure payment" \[no consent for other\.test\]/);
    const popup = await firefox.openPopup();
    await popup.waitForText(/Test App asks to read other\.test/);
    await popup.click("Allow Read for other.test");
    await popup.waitForText(/Sites agents may read\n+other\.test/i);

    const form = await output(app, "snapshot -i");
    const field = (name: string) => refIn(form, name);
    // Reading the frame is not acting on it: that needs the provider's Site's own Interact consent.
    await allowInteract(app, firefox, "other.test", `fill ${field('textbox "Name on card"')} "Ada Lovelace"`);

    const missing = await run(
      app,
      [
        `fill ${field('textbox "Name on card"')} "Ada Lovelace"`,
        `fill ${field('textbox "Card number"')} "4242 4242 4242 4242"`,
        `select ${field('combobox "Expiry month"')} 09`,
        `select ${field('combobox "Expiry year"')} 28`,
        `click ${field('button "Pay £24.00"')}`,
        "get text getByRole('alert')",
      ].join("\n"),
    );
    expect(missing.text.split("\n").at(-1)).toBe("Enter the 3-digit security code.");

    await run(app, `fill ${field('textbox "Security code"')} 123\nclick ${field('button "Pay £24.00"')}`);
    await run(app, 'wait --text "Paid £24.00"');
    expect(await output(app, "get text #result")).toBe("Paid £24.00 with the card ending 4242, expiring 09/28");
    // The frame is gone, and its Refs with it.
    expect((await app.browser(`get text ${field('textbox "Card number"')}`)).isError).toBe(true);
  });

  it("settings: turns switches on and picks from a menu, all inside nested shadow roots, one of them closed", async () => {
    const { app } = await startTask("settings.html");

    const panel = await output(app, "snapshot -i");
    expect(panel).toMatch(/switch "Push alerts" \[ref=e\d+\]/);
    await run(app, [
      "check getByRole('switch', {name: 'Email alerts'})",
      `check ${refIn(panel, 'switch "Push alerts"')}`,
      // Already off: unchecking leaves it so.
      "uncheck getByRole('switch', {name: 'Weekly digest'})",
      "click getByRole('button', {name: 'Theme: System'})",
    ].join("\n"));

    // The menu opened: a new Snapshot shows its items.
    const menu = await output(app, "snapshot getByRole('menu', {name: 'Theme'}) -i");
    expect(menu).toMatch(/menuitemradio "System" \[checked\]/);
    await run(app, `click ${refIn(menu, 'menuitemradio "Dark"')}`);
    expect(await output(app, "get count getByRole('menu')")).toBe("0");

    await run(app, "click getByRole('button', {name: 'Save settings'})");
    expect(await output(app, "get text getByRole('status')")).toBe("Saved: Email alerts=on, Push alerts=on, Weekly digest=off, theme=Dark");
    expect(await output(app, "get value getByRole('switch', {name: 'Push alerts'})")).toBe("checked");
  });

  it("calendar: books a given day and time among small targets packed close together", async () => {
    const { app } = await startTask("calendar.html");

    expect(await output(app, "get text #month")).toBe("February 2027");
    await run(app, "click getByRole('button', {name: 'Next month'})");
    // Days are named by their number alone; scoping the Snapshot to the month's grid keeps the
    // days of the month either side apart.
    const march = await output(app, "snapshot getByRole('grid', {name: 'March 2027'}) -i");
    expect(march).toMatch(/button "16" \[disabled\]/);
    await run(app, `click ${refIn(march, 'button "17"')}`);
    expect(await output(app, "get text #day")).toBe("Chosen: Wednesday 17 March 2027");

    // A taken time is disabled: the click says so instead of hitting its neighbour.
    const taken = await app.browser("click getByRole('radio', {name: '10:15'})");
    expect(taken.isError).toBe(true);
    expect(taken.text).toMatch(/is disabled/);
    await run(app, "click getByRole('radio', {name: '10:30'})\nclick getByRole('button', {name: 'Confirm booking'})");

    expect(await output(app, "get text getByRole('status')")).toBe("Booked Wednesday 17 March 2027 at 10:30");
    expect(await output(app, "get value getByRole('radio', {name: '10:30'})")).toBe("checked");
  });

  it("single-page app: finds a customer's latest order and its status in a slow app that routes with pushState", async () => {
    const { app, url } = await startTask("orders.html");

    // Each view shows "Loading…" first: the agent waits for what it needs before acting.
    await run(app, "wait getByLabel('Search orders')\nfill getByLabel('Search orders') hopper --submit\nwait --text \"2 orders\"");
    expect(await output(app, "get url")).toBe(url("orders.html?q=hopper"));
    // The newest is first.
    const list = await output(app, "get text #orders");
    expect(list.split("\n")[0]).toBe("Order 1042 · Grace Hopper · 2027-02-02");

    await run(app, "click getByRole('link', {name: 'Order 1042'})\nwait --text \"status\"");
    expect(await output(app, "get url")).toBe(url("orders.html?order=1042"));
    expect(await output(app, "get title")).toBe("Order 1042");
    expect(await output(app, "get text #order")).toBe(
      ["customer", "Grace Hopper", "placed", "2027-02-02", "total", "£19.99", "status", "Awaiting payment"].join("\n"),
    );

    // Back returns to the search, which the app renders again from the URL.
    await run(app, "back\nwait --text \"2 orders\"");
    expect(await output(app, "get url")).toBe(url("orders.html?q=hopper"));
    expect(await output(app, "get value getByLabel('Search orders')")).toBe("hopper");
  });

  it("autocomplete: types an address key by key, and picks a suggestion with the arrow keys", async () => {
    const { app } = await startTask("address.html");
    const ADDRESS = "getByRole('combobox', {name: 'Address'})";
    const SUGGESTIONS = "getByRole('listbox', {name: 'Suggestions'})";

    // Text set whole sends no keys, and this widget suggests nothing for it.
    await run(app, `fill ${ADDRESS} "12 Ba"\nwait 1500`);
    expect(await output(app, `get count ${SUGGESTIONS}`)).toBe("0");

    await run(app, `fill ${ADDRESS} ""\ntype ${ADDRESS} "12 Ba"\nwait ${SUGGESTIONS}`);
    const offered = await output(app, `snapshot ${SUGGESTIONS}`);
    expect(offered).toMatch(/option "12 Baker Street, London"[^\n]*\n[^\n]*option "12 Bakery Lane, Leeds"[^\n]*\n[^\n]*option "12 Balmoral Road, Bristol"/);
    expect(offered).not.toMatch(/Bath Road/);

    // Narrow it down with more keys, then move to the second suggestion and pick it.
    // The list changes in place a moment later: the agent looks again until it has.
    await run(app, `type ${ADDRESS} k`);
    await app.waitForBrowser("get count getByRole('option')", (reply) => reply.text.endsWith("\n2"));
    await run(app, `press ${ADDRESS} ArrowDown\npress ${ADDRESS} ArrowDown`);
    expect(await output(app, "snapshot getByRole('option', {name: 'Bakery'})")).toMatch(/\[selected\]/);
    await run(app, `press ${ADDRESS} Enter`);

    expect(await output(app, `get value ${ADDRESS}`)).toBe("12 Bakery Lane");
    expect(await output(app, "get value getByLabel('City')")).toBe("Leeds");
    expect(await output(app, "get value getByLabel('Postcode')")).toBe("LS1 4AP");
    expect(await output(app, `get count ${SUGGESTIONS}`)).toBe("0");
    await run(app, "click getByRole('button', {name: 'Deliver here'})");
    expect(await output(app, "get text getByRole('status')")).toBe("Delivering to 12 Bakery Lane, Leeds LS1 4AP");
  });

  it("board: moves a card to another column with drag, before a given card, then to an empty column", async () => {
    const { app } = await startTask("board.html");
    const column = (name: string) => `get text getByRole('list', {name: '${name}'})`;

    const board = await output(app, "snapshot");
    // The cards have no role an agent acts on, but the page made them draggable: they get Refs.
    const card = (text: string) => refIn(board, new RegExp(`listitem \\[ref=e\\d+\\]: ${text}$`));
    await run(app, `drag ${card("Fix the login bug")} ${card("Translate the help")}`);
    expect(await output(app, "get text getByRole('status')")).toBe('Moved "Fix the login bug" to Review, before "Translate the help"');
    expect(await output(app, column("In progress"))).toBe("Speed up search");
    expect(await output(app, column("Review"))).toBe(["Add dark mode", "Fix the login bug", "Translate the help"].join("\n"));

    // Onto a column with no cards: it goes at the end.
    await run(app, "drag getByText('Add dark mode') getByRole('heading', {name: 'Done'})");
    expect(await output(app, "get text getByRole('status')")).toBe('Moved "Add dark mode" to Done, at the end');
    expect(await output(app, column("Done"))).toBe("Add dark mode");
    expect(await output(app, column("Review"))).toBe(["Fix the login bug", "Translate the help"].join("\n"));
  });

  it("dialog: deletes a project behind a confirm() only once it queues `dialog accept` on purpose", async () => {
    const { app } = await startTask("projects.html");

    // Unasked, the confirm is dismissed: nothing is deleted, and the step says how to accept it.
    const kept = await run(app, "click getByRole('button', {name: 'Delete Gemini'})");
    expect(kept.text).toBe(
      "✓ click getByRole('button', {name: 'Delete Gemini'})\n" +
        'dialog: confirm "Delete project Gemini? This cannot be undone." — dismissed, by default. Queue `dialog accept` before the step to accept it.',
    );
    expect(await output(app, "get text getByRole('status')")).toBe("Kept Gemini");

    const deleted = await run(app, "dialog accept\nclick getByRole('button', {name: 'Delete Gemini'})");
    expect(deleted.text).toMatch(/\ndialog: confirm "Delete project Gemini\? This cannot be undone\." — accepted, as queued$/);
    expect(await output(app, "get text getByRole('status')")).toBe("Deleted Gemini");
    expect(await output(app, "get text getByRole('list', {name: 'Projects'})")).not.toMatch(/Gemini/);

    // The answer was for one dialog only: the next delete is dismissed again.
    await run(app, "click getByRole('button', {name: 'Delete Apollo'})");
    expect(await output(app, "get text getByRole('status')")).toBe("Kept Apollo");
    expect(await output(app, "get count getByRole('listitem')")).toBe("2");
  });

  it("new tab: follows a link that opens a new tab, approves the invoice there, and sees it on the first page", async () => {
    const { app, url } = await startTask("inbox.html");
    const invoice = url("invoice.html?id=INV-7");

    const opened = await run(app, "click getByRole('link', {name: 'Invoice INV-7'})");
    const id = new RegExp(`\\nopened tab (\\d+) \\(agent[^\\n]* — ${invoice.replace(/[.?]/g, "\\$&")}$`).exec(opened.text)?.[1];
    expect(id, opened.text).toBeDefined();
    // The first tab stays the current one until the agent selects the new one.
    expect(await output(app, "get url")).toBe(url("inbox.html"));

    await run(app, `tab select ${id}\nwait --text "Amount due"`);
    expect(await output(app, "get text h1")).toBe("Invoice INV-7");
    expect(await output(app, "get text getByText('Amount due')")).toBe("Amount due: £1,250.00");
    await run(app, "fill getByLabel('Approval note') \"Checked against PO 31\"\nclick getByRole('button', {name: 'Approve'})");
    expect(await output(app, "get text getByRole('status')")).toBe("Invoice INV-7 approved: Checked against PO 31");

    // Done there: close it and go back to the list, which shows the approval.
    const list = await output(app, `tab close ${id}\ntab list`);
    const first = /tab (\d+) \(agent[^\n]* — .*inbox\.html$/m.exec(list)?.[1];
    expect(first, list).toBeDefined();
    // The first page hears of it from the other tab: wait for it rather than read at once.
    await run(app, `tab select ${first}\nwait --text "approved"`);
    expect(await output(app, "get text #INV-7")).toBe("approved: Checked against PO 31");
    expect(await output(app, "get text #INV-8")).toBe("waiting");
  });
});
