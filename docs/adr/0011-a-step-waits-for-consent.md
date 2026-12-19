# A step waits for the user to answer its consent request

A step on a Site without the needed consent used to fail at once, so that an agent was never stuck on a prompt nobody saw. The price was that on every new Site the user had to allow it and also tell the agent to try again. Now the step waits for the answer, for a limited time, so the old promise still holds: it always ends.

- **Allow** runs the step, in the same call.
- **Deny** fails it at once with `DENIED`, and the message tells the agent not to ask again.
- **Stop**, the end of the Session and a lost link end the wait, and the step never runs, whatever the user allows later. **Block** does too: the policy refuses the step.
- **No answer** fails the step with the message it always had. The request stays in the popup.

## Who waits, and what is asked again

The extension waits, not the Daemon. A Daemon that repeated the call would ask again after a No, and each repeat would be one more audit entry. One step stays one entry.

After an answer the step runs again from its start. Data consent, Stop, the policy and the target are all looked at afresh, on the page the tab shows by then, so the wait widens nothing. If the page has moved to another Site, that Site's own consent counts, and the step is logged under that Site. The tab moving to another Site, or closing, ends the wait by itself.

Running again is safe only because a step asks the policy before it acts. One thing may come first: telling the frame that had focus that it loses it. The next run doesn't repeat that. A method that could fail for want of consent after it has acted must stay out of `WAITS_FOR_CONSENT`, as `goto`, `back`, `forward` and `reload` do.

## Frames

A step that fails for want of a frame's consent (ADR 0006) waits as for a page's: the agent named something in that frame, and the step can do nothing without it. A step that only leaves the frame out does not wait: `snapshot` shows its line without content, and `find` and locators skip it. Many pages hold frames of ads and trackers that the user will never allow, and each would hold up every Snapshot of the page.

## Limits

All the steps of one `browser` call share one limit: 45 s after the call began. Some Apps are said to give up on a tool call after about 60 s, and the MCP SDK's own default is 60 s. Counting from the start of the call also covers the time its other steps took. What runs after a late answer still has its own limits, so such a call can pass 60 s, as any long call could before.

The Daemon sends what is left of that time with each step, and the extension never waits longer than 45 s, whatever it is sent. A Daemon from before 0.3 sends nothing, so its steps fail at once with the old message. It would otherwise time out after 30 s and tell the agent nothing useful.

The Daemon's timeouts grew by the wait. The extension therefore keeps to each method's old limit itself, so a page that hangs is still reported as soon as before.

## Unattended runs

Waiting helps nobody when the user is away, so the popup can turn it off. It is on at first. Turning it off also fails the steps that wait then. As with consent, only the popup changes it: nothing an agent or the Daemon sends can.

## Considered options

- **Keep failing at once.** Rejected: it costs the user two actions on every new Site.
- **Wait until the user answers.** Rejected: the App gives up first, and the agent learns nothing.
- **Repeat the call from the Daemon.** Rejected, as said above: it would ask again after a No, and log each repeat.
