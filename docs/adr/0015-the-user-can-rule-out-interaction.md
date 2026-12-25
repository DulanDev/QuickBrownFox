# The user can rule out interaction

A Site with only Read consent is already read-only, but not for certain: agents may keep asking to act there, and one wrong click allows it. Nor can the user take back every Interact grant at once without losing them. So the popup gets two restrictions: the **Interaction** switch, which covers every Site, and **Read-only sites**, which the user picks. Where either applies, nothing that needs Interact consent runs, whatever the user granted before. Reading is as before, and neither gives Read consent.

Only the user changes them, in the popup, as with every other consent.

- **A refused step fails at once.** It raises no consent request and doesn't wait (ADR 0011). The user has already answered, and a request would bring back the wrong click. The message tells the agent that only the user can change it, and the audit log records the step.
- **Interact grants are kept underneath** and count again once the restriction is gone, as Read grants do under Read any site (ADR 0005). Until then the popup lists them as paused. "This session" grants still end with their Session.
- **They last until the user lifts them**, through restarts too. Read any site can end by itself because it widens what agents may do. A restriction that ended by itself would let agents act again without the user noticing. For the same reason, a Read-only site that is blocked and then unblocked is still read-only, though blocking deletes its grants.
- **Turning interaction off is not Stop.** An action or a download that has started finishes. Steps that wait for consent fail, and every later action is refused.

## What it does not prevent

`goto`, `back`, `forward` and `reload` still work: an agent that couldn't open a page couldn't read it. So an address that does something when it loads, such as a sign-out link, still does it.

`reload` on a page that came from a submitted form does not send the form again by itself. Firefox first asks in a prompt of its own, which only the user can answer.

`download <url>` is judged by the Site of the URL, as before, not by that of the page the agent is on. With Interaction off, every download is refused.

Frames follow ADR 0006: on a read-only page nothing can be acted on, its frames included, while a read-only frame rules out only itself.

## Considered options

- **Only the switch.** Rejected: to protect one Site, the user would have to stop agents on all of them.
- **Only Read-only sites.** Rejected: there would be no quick way to rule out acting everywhere.
- **Per page rather than per Site.** Rejected: every other consent is per Site, and many sites change the address without loading a page, so it would be a weak boundary.
- **Refuse `goto` too.** Rejected: agents could then read only pages that are already open.
- **Allow `scroll` and `hover`.** Pages load content as they are scrolled, and agents will miss some of it. Rejected all the same: a page can react to both, and "nothing that needs Interact consent" is a rule without exceptions to remember.
