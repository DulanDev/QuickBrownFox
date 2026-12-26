---
name: QuickBrownFox
description: The Firefox extension popup where the user pairs, answers agents' requests, and controls what agents may read, and the welcome page that leads there.
colors:
  fox: "#E8501A"
  fox-cream: "#FFF4E8"
  fox-brown: "#2B1A0E"
  accent: "#C9430F"
  accent-ink: "#FFFFFF"
  accent-hover: "#B03A0C"
  accent-text: "#B03A0C"
  accent-tint: "#FDEEE6"
  ground: "#F5F3F1"
  group: "#FFFFFF"
  line: "#E7E2DD"
  ink: "#1F1A17"
  soft: "#6B625C"
  control: "#FFFFFF"
  control-line: "#D6CFC8"
  control-hover: "#F7F4F1"
  idle-tint: "#EFEBE7"
  ok: "#176F31"
  ok-tint: "#E6F4EA"
  warn: "#7A5A00"
  warn-tint: "#F6EFD9"
  accent-dark: "#F0703F"
  accent-ink-dark: "#1C1B1A"
  accent-hover-dark: "#FF8A5C"
  accent-text-dark: "#FF8A5C"
  accent-tint-dark: "#3A2A22"
  ground-dark: "#1C1B1A"
  group-dark: "#2A2827"
  line-dark: "#3A3735"
  ink-dark: "#F2EEEA"
  soft-dark: "#A8A09A"
  control-dark: "#333130"
  control-line-dark: "#4A4644"
  control-hover-dark: "#3A3836"
  idle-tint-dark: "#353231"
  ok-dark: "#4CC26A"
  ok-tint-dark: "#1F3A26"
  warn-dark: "#D9A93A"
  warn-tint-dark: "#3A3220"
typography:
  title:
    fontFamily: "message-box (system UI)"
    fontSize: "14px"
    fontWeight: 650
  body:
    fontFamily: "message-box (system UI)"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  body-strong:
    fontFamily: "message-box (system UI)"
    fontSize: "13px"
    fontWeight: 550
    lineHeight: 1.45
  field-label:
    fontFamily: "message-box (system UI)"
    fontSize: "13px"
    fontWeight: 600
  group-label:
    fontFamily: "message-box (system UI)"
    fontSize: "11px"
    fontWeight: 650
    letterSpacing: "0.04em"
  pill:
    fontFamily: "message-box (system UI)"
    fontSize: "12px"
    fontWeight: 550
  code-entry:
    fontFamily: "message-box (system UI)"
    fontSize: "16px"
    letterSpacing: "0.2em"
    fontFeature: "tnum"
  meta:
    fontFamily: "message-box (system UI)"
    fontSize: "11px"
    fontFeature: "tnum"
  mono:
    fontFamily: "ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "12px"
rounded:
  control: "7px"
  group: "10px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  header-x: "14px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.control}"
    padding: "5px 11px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-primary-dark:
    backgroundColor: "{colors.accent-dark}"
    textColor: "{colors.accent-ink-dark}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.control}"
    padding: "5px 11px"
  button-primary-dark-hover:
    backgroundColor: "{colors.accent-hover-dark}"
  button-secondary:
    backgroundColor: "{colors.control}"
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.control}"
    padding: "5px 11px"
  button-secondary-hover:
    backgroundColor: "{colors.control-hover}"
  button-row:
    backgroundColor: "{colors.control}"
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.control}"
    padding: "3px 9px"
  input:
    backgroundColor: "{colors.control}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "5px 9px"
  input-code:
    backgroundColor: "{colors.control}"
    textColor: "{colors.ink}"
    typography: "{typography.code-entry}"
    rounded: "{rounded.control}"
    padding: "5px 9px"
  pill-ok:
    backgroundColor: "{colors.ok-tint}"
    textColor: "{colors.ok}"
    typography: "{typography.pill}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  pill-warn:
    backgroundColor: "{colors.warn-tint}"
    textColor: "{colors.warn}"
    typography: "{typography.pill}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  pill-idle:
    backgroundColor: "{colors.idle-tint}"
    textColor: "{colors.soft}"
    typography: "{typography.pill}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  group:
    backgroundColor: "{colors.group}"
    textColor: "{colors.ink}"
    rounded: "{rounded.group}"
    padding: "0 12px 10px"
  header:
    backgroundColor: "{colors.group}"
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    padding: "10px 14px"
    height: "auto"
---

# Design System: QuickBrownFox

## Overview

**Creative North Star: "The Trusted Panel"**

The popup plays the category standard straight, at the finish of the best password-manager extension panels: grouped white rows on a quiet warm-grey ground, one fox-orange accent, the system's own UI font. It refuses novelty on purpose. The user opens it for a few seconds over whatever page they are on, so the system optimises for recognition: it should look like it belongs among well-made browser panels, and every state should read in one glance.

Density is compact (13px body, 340px wide, 10px gaps between groups) but never cramped; each group is a white card with a hairline border, named by a small uppercase label that sits directly above its content. A waiting agent's request comes first and is the only group that carries the accent border. Colour carries meaning only through a three-tone state vocabulary (ok green, idle grey, warning ochre), always paired with an icon and words.

Light and dark follow the system. Dark mode is the same structure, flat (no shadow), with a lifted accent and dark text on it.

**Key Characteristics:**
- Grouped cards on a quiet ground; hairlines, not shadows, separate rows.
- Fox orange is the one accent; the logo keeps its own orange, text-bearing surfaces use a deeper one.
- System UI type throughout; monospace only for commands and the JSON to copy.
- State is icon + tone colour + plain words, never colour alone.
- Every label and accessible name is fixed by end-to-end tests: layout may change, words may not.

## Colors

A warm, near-neutral ground with one saturated fox orange and a small green/ochre state pair.

### Primary
- **Fox Orange** (fox): the mark's orange, from the binding logo. Used only inside the fox mark (`src/icon.svg`), never behind text.
- **Deep Fox** (accent): the text-bearing accent. Primary button fill, focus ring, the urgent group's border. White text on it (4.9:1).
- **Ember Text** (accent-text): the urgent group's label colour, where orange must read as text on white.
- **Ember** (accent-hover / accent-hover-dark): the primary button's hover fill, darker in light (white text 6.08:1), lighter in dark (dark text 7.4:1). Hover is a token, never a filter.
- **Fox Blush** (accent-tint): text selection.
- **Lifted Fox** (accent-dark) with **Night Ink** text (accent-ink-dark): the dark-mode accent, dark text on orange rather than white.

### Neutral
- **Warm Ground** (ground / ground-dark): the popup background between groups.
- **Group White** (group / group-dark): cards and the header bar.
- **Hairline** (line / line-dark): group borders, row dividers, the hairline above a second label.
- **Ink** (ink / ink-dark): all primary text.
- **Soft Grey** (soft / soft-dark): group labels, empty-state sentences, the version line, request notes, placeholders, audit meta.
- **Control** (control, control-line, control-hover and dark twins): secondary buttons and inputs.
- **Idle Tint** (idle-tint): the neutral status pill.

### State
- **Go Green** (ok / ok-tint): connected, paired. Icon colour and pill; the pill pair is 5.51:1 in light.
- **Ochre** (warn / warn-tint): refused, notices, failed audit commands, Read any site switched on.

### Brand (mark only)
- **Fox Cream** (fox-cream) and **Fox Brown** (fox-brown): the mark's tile and eyes. They live in the logo, not in the UI.

### Named Rules
**The One Accent Rule.** Orange appears only on the primary action of a request or form (Allow Read, Allow Interact this session, Pair), the welcome page's first Copy button, the focus ring, and the urgent group's border and label. Everything else is neutral or a state tone.

**The Mark Keeps Its Orange Rule.** #E8501A belongs to the logo. Any orange that carries or sits behind text uses the accent tokens, which pass WCAG AA.

**The No Nudge Rule.** Controls that widen consent (Until Firefox closes, Always, Allow Interact on a Read request) are secondary buttons, never primary. The accent marks answering, not granting more.

## Typography

**Body Font:** the system UI font (`font: message-box`), no web fonts.
**Mono Font:** ui-monospace, SF Mono, Menlo, monospace.

**Character:** native and unremarkable on purpose; the popup should read like part of Firefox, with weight (550-650) rather than size doing the hierarchy.

### Hierarchy
- **Title** (650, 14px): the product name in the header, once.
- **Body** (400, 13px, 1.45): sentences, list items, state lines.
- **Body strong** (550, 13px): button text, the request sentence in the urgent group.
- **Field label** (600, 13px): labels above inputs (Pairing code, Port, Block a site).
- **Group label** (650, 11px, 0.04em, uppercase, soft grey): the heading of each group and the second label inside one. This is the section heading itself, not an eyebrow over a larger headline.
- **Pill** (550, 12px): the header status word.
- **Code entry** (16px, 0.2em tracking, tabular numerals): the 6-digit Pairing code only.
- **Meta** (11px, tabular numerals, soft grey): audit time, app and Session.
- **Mono** (12px): the audit command itself, the Site and result after it staying in the body font; and the commands and JSON to copy on the welcome page.

### Named Rules
**The Code Is Code Rule.** Monospace appears only on the command an agent ran, set as `code`, and on the commands and JSON the welcome page gives to copy. The Site and the result beside an agent's command stay prose, as does the request a user makes of an app; nothing else is set in mono.

## Layout

A single column, 340px wide, sized to its content; the popup scrolls once, with no inner scroll areas. A full-width header bar (mark, name, status pill; 10px 14px padding, hairline below) sits above a stack of groups with 10px gaps and 10px side margins. Inside a group, 12px horizontal padding; a label then its content; a second label sits below a hairline with 8px above it.

Rows are a flex line: text that takes the space, then its buttons. Where a row has two buttons and its text is too long to sit beside them, the text takes its own line and the buttons go below. In the urgent group the request sentence takes its own line, any note its own below that, and the buttons wrap below them. Input rows pair a field with its submit button with a 6px gap. The spacing rhythm is small and even: 4, 6, 8, 10, 12px.

Group order is fixed by importance: Requests (only when pending), Tabs agents left open (only when there are leftover groups), Connection (with the add-on's and the Daemon's versions, Pairing, then the Daemon port, inside it), Read any site, Interaction, Waiting for your answer, Sites agents may read, Sites agents may act on, Read-only sites, Blocked sites, Audit log.

## Elevation & Depth

Nearly flat. Depth comes from the white group on the warm ground plus a hairline border; light mode adds one barely-there shadow, dark mode none.

### Shadow Vocabulary
- **Group rest** (`box-shadow: 0 1px 2px rgb(31 26 23 / 6%)`): every group card in light mode. `none` in dark.

### Named Rules
**The Hairline Rule.** Separation is a 1px line in the hairline colour: between groups and ground, between rows, above a second label. No heavier shadows, no filled dividers.

## Shapes

Two radii and a capsule. Controls (buttons, inputs) are gently rounded (7px); groups slightly more (10px); the status pill is a full capsule with a 7px dot in its own colour. The mark keeps its own tile shape and is shown at 22px.

## Components

### Buttons
Quiet, native-feeling, one accent at most per group.
- **Shape:** gently rounded (7px), 1px border, 550 weight, padding 5px 11px, 5px gap to an icon.
- **Primary:** Deep Fox fill and border with white text (dark: Lifted Fox with Night Ink text). Used for answering a request (Allow Read) and submitting a form (Pair).
- **Primary hover:** fill and border move to Ember (accent-hover); the text colour stays. No brightness filters.
- **Secondary:** Control fill, Control-line border, Ink text; hover moves to Control-hover.
- **Row action:** a secondary button at 3px 9px, text only (Allow Interact on a Read request, Never, Deny, Revoke, Make read-only, Lift, Unblock, Block, Close). Its accessible name says which Site or App it acts on.
- **Icons:** Lucide at 14px, decorative (`aria-hidden`), only on primary and mode actions (Allow Read, Allow Interact this session, Pair, Un-pair, Until Firefox closes, Always, Turn off, Turn off interaction, Turn on interaction, Don't wait, Wait for me) and on the welcome page's Copy buttons.
- **Disabled:** 55% opacity, default cursor. A row's buttons stay disabled once pressed until the list changes.
- **Focus:** 2px accent outline, 2px offset.

### Status pill
- **Style:** capsule, 12px 550 text in the tone colour on its tint, with a 7px dot in currentColor before the word.
- **Tones:** ok (Connected), warn (Refused), idle (Not connected, Looking…).

### Groups
- **Corner Style:** 10px.
- **Background:** Group White on Warm Ground.
- **Border:** 1px hairline; the urgent group (Requests) uses the accent border and an Ember Text label.
- **Internal Padding:** 0 12px 10px; the label carries its own 9px top padding.

### Requests
Each request is a sentence in body strong (who asks for what, on which Site), then its answers on one line.
- **Read request:** Allow Read (primary), Allow Interact (secondary), Deny. A soft-grey note under the sentence says what Allow Interact gives, to which Sessions and for how long: "Allow Interact lets Claude Code read, click, type and otherwise act there, until its session ends." It answers both levels in one press, for the Sessions the note names only. With no Session left waiting, with Interaction off, or on a Read-only site, the note and the button are left out.
- **Interact request:** This session (primary), Always, Never, Deny. Never makes the Site read-only, so agents don't ask again; Deny refuses this once. All four fit on one line: in this group row buttons have 7px side padding and a 4px gap.
- **Names:** where an App has several Sessions waiting, each is named with its short id. A Site can have both requests at once, so each button's accessible name is its own: "Allow Interact and Read this session for …" on the Read request, "Allow Interact this session for …" on the Interact request.

### Interaction
A state line and one secondary button, as under Read any site. Both states are idle: on is the default and grants nothing by itself, and off is the user's own choice, not a warning. On offers "Turn off interaction"; off offers "Turn on interaction", and its line says that agents can still open and read pages. While it is off, each row under Sites agents may act on ends in "paused" ("example.com · always · paused"), and its empty state says that agents can't ask. The badge doesn't change; the toolbar button's tooltip says that interaction is off.

### Read-only sites
A list like Blocked sites, right above it: a row per Site with Lift, then a field to type a Site, "Make a site read-only". Under the two lists of allowed Sites, each row also has Make read-only after Revoke, until its Site is read-only. The Site's rows under Sites agents may act on then end in "paused", as with Interaction off. The empty state says that reading works as before.

### Waiting for your answer
A state line and one secondary button, as under Read any site. Both states are idle: neither widens consent. On (the default) offers "Don't wait"; off offers "Wait for me", and its line says that requests still show.

### Tabs agents left open
Shown only while there are leftover groups: no empty state. A soft-grey line says why they are there, then a row per group with the App's name and "Close 3 tabs". The button always says how many tabs it closes. Where one App left several groups, each row adds the group's title: "Claude Code · QBF - Claude Code (2)". Tabs the user put in the group get a soft-grey note under the row: "The tab you put in this group stays open." With more than one group, "Close all 5 tabs" follows the list. All buttons are secondary.

### Inputs
- **Style:** Control fill, Control-line border, 7px radius, 5px 9px padding, soft-grey placeholder.
- **Focus:** border turns accent, 2px accent outline flush to the border.
- **Pairing code:** 16px with 0.2em tracking and tabular numerals so six digits read as a code.
- **Port:** at least 10em wide, with tabular numerals; the button back to the default wraps below it.

### State line
An icon (CircleCheck, CircleDashed, TriangleAlert at 14px) in the tone colour, then the sentence in Ink. Notices below a state line are ochre text.

### Lists
Unstyled lists of rows divided by hairlines (none above the first), 6px vertical padding; long Site names wrap anywhere.

### Audit log
Newest first. Each entry: a meta line (time · app · Session) at 11px soft grey with tabular numerals, then a line with the command in 12px mono followed by the Site and the result in the body font. A failed entry's line turns ochre.

### Welcome page
A tab, not a panel: the popup's header, groups, state line and buttons in one column of at most 720px, down to 320px wide with nothing cut off. `welcome.css` holds only what differs from `popup.css`.
- **Type:** 14px body. A step's heading is 16px in Ink, as it is read in order and not scanned. The small uppercase label stays for the parts inside a step.
- **State:** one state line at the top, announced when it changes. A finished step carries an ok pill, "Done", after its heading.
- **App tabs:** secondary buttons in a wrapping tab list, the selected one with Idle Tint and an Ink border. The arrow keys, Home and End move between them.
- **Text to copy:** in full, wrapped, on Warm Ground with a hairline border and 7px radius, its Copy button beside it or below it in a narrow window. The button says "Copied" for 4 seconds, with a Check icon, at the same width, so nothing moves. Only the first Copy button, for the setup command, is primary.
- **Links:** Ink, underlined.

## Do's and Don'ts

### Do:
- **Do** keep every visible label and accessible name exactly as it is; end-to-end tests read them.
- **Do** put the Requests group first whenever a request is pending, and give only it the accent border.
- **Do** say every state with icon, tone colour and words together.
- **Do** use the accent tokens (#C9430F light, #F0703F with dark text in dark) for any orange that carries text.
- **Do** follow the system light/dark setting with the paired dark tokens.
- **Do** keep type to the system UI font and its weights; mono only for commands and the JSON to copy.
- **Do** express hover as a token colour that keeps AA with its text, not as a filter.

### Don't:
- **Don't** load remote fonts, images or scripts; the extension ships with the default CSP and AMO rules.
- **Don't** put white text on #E8501A or use it outside the mark.
- **Don't** add a second accent colour or make a consent-widening control primary.
- **Don't** put icons on row actions (Allow Interact on a Read request, Never, Deny, Revoke, Make read-only, Lift, Unblock, Block, Close).
- **Don't** add inner scroll areas; the popup scrolls once.
- **Don't** separate rows with shadows or filled bars; use the hairline.
