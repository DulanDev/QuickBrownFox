# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who use AI apps (Claude Code, Claude Desktop and other MCP clients) with their own Firefox. Some are developers who know what MCP and a Daemon are; others are not technical and only know that their AI app can now use their browser. Both open the extension's popup briefly: to pair the extension once, to answer an agent that is waiting to read a site, to change what agents may read, and to check what agents did.

## Product Purpose

QuickBrownFox is an MCP server plus a Firefox extension that lets AI apps read and act on pages in the user's real Firefox, under the user's control. The popup is where that control lives: Pairing, consent, Blocked sites, Read-only sites, the Read any site and Interaction switches, the eval setting and the audit log. Success: a user can say yes or no to an agent's request in one glance and one click, and always knows what agents may do and did.

## Positioning

The only browser-control MCP for Firefox where every safety rule is enforced in the extension itself: per-site Read and Interact consent that only the user widens, Blocked sites that can never be granted, agents acting only in their own tab groups, a Stop button, and an audit log of every call.

## Operating Context

- The popup opens from the toolbar button, often while an agent is waiting on a consent request (the badge shows pending requests).
- It closes when the user clicks elsewhere; all state lives in the background page.
- Several AI apps may use one Firefox at once; each has its own Session and agent tab group.

## Capabilities and Constraints

- Firefox Manifest V2 extension popup: at most 800×600, sized to its content, currently 320px wide.
- Built in React (with Lucide icons) and bundled with esbuild; listed on addons.mozilla.org, so no remote code, fonts or assets, and the default extension CSP.
- Sections today: Connection (with the add-on's and the Daemon's versions, and the Daemon's port), Pairing (6-digit code), Requests (Allow Read / Allow Interact this session / Deny, or Allow Interact this session / always / Never / Deny), Tabs agents left open (only while there are leftover groups: Close per group, Close all), Read any site (until Firefox closes / always / off), Interaction (off / on; off marks the Interact grants "paused" and leaves only Allow Read and Deny on Read requests), Waiting for your answer (Don't wait / Wait for me), Sites agents may read (Revoke, Make read-only), Sites agents may act on (Revoke, Make read-only), Read-only sites (add, Lift; its Interact grants are "paused" and its Read requests offer only Allow Read and Deny), Blocked sites (add, Unblock), Audit log (newest entries).
- A welcome page (`welcome.html`) opens in a tab after the first install, and from the popup while nothing is connected. It has three steps: add the server to an AI app, ask the app to open a page, type the code in the popup. It shows how far the user is. It can't pair or change consent.
- The welcome page names only AI apps whose setup the README covers, with the README's own commands, and never suggests that one endorses QuickBrownFox.
- Coming: Stop / Resume, audit log filters and JSONL export.
- End-to-end tests drive the popup with real clicks and keys and find fields by label and buttons by accessible name: every control keeps a visible label or accessible name.
- Terms follow GLOSSARY.md at the repo root (Site, Session, Pairing, Read consent, Interact consent, Blocked site, agent tab).

## Brand Commitments

- The name is QuickBrownFox; "Firefox" appears only as "… for Firefox".
- The fox mark in corner brackets (`packages/extension/src/icon.svg`) and its colours are binding: fox orange `#E8501A`, cream `#FFF4E8`, dark brown `#2B1A0E`, white.
- Copy stays plain and serious. The banner's pangram wit stays on the banner, not in the popup.

## Evidence on Hand

- Logo: `packages/extension/src/icon.svg`. Banner: `docs/assets/readme-banner.png`.
- No user research, testimonials or usage numbers exist; none may be invented.

## Product Principles

1. The user decides. Nothing in the popup nudges toward granting more; widening consent is always a deliberate act.
2. A waiting agent's request comes first, and answering it takes one glance and one click.
3. Plain words over jargon, so non-technical users understand every state without docs.
4. Show the real state, never a reassuring guess: connected or not, paired or not, what agents may read.

## Accessibility & Inclusion

Every control keeps a visible label or accessible name, works by keyboard, and meets WCAG AA contrast in light and dark mode.
