# A frame needs its own Site's consent

A page can embed frames from other Sites: a payment form, a login widget, an ad, a document viewer. Read consent is per Site, so the question is whether the top page's consent also covers its frames. It doesn't: a frame is read only when its own Site has Read consent (or Read any site is on, ADR 0005), and a frame from a Blocked site is never read.

A frame without consent still appears in the Snapshot, as its line alone, marked as lacking consent, with no content and no Refs. The Snapshot succeeds, so one ad frame doesn't stop an agent from reading the page the user allowed. Reading it raises a consent request for the frame's Site, as any other read would, and the user can allow it in the popup. A frame from a Blocked site is marked as blocked and raises no request.

## Considered options

- **The top page's consent covers its frames.** Simpler, and fewer requests. Rejected: frames share the user's cookies, so a page the user allowed could embed the user's signed-in mail, bank or a document from another Site, and the agent would read it with no consent for that Site.
- **Fail the whole Snapshot when any frame lacks consent.** Rejected: many pages embed third-party frames the user doesn't care about, and one of them would block reading the page itself.
