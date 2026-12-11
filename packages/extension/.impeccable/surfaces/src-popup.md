---
version: 1
slug: "src-popup"
primary_target: "src/popup"
related_targets: []
---

# Surface: extension popup

Mode: Operate. The toolbar popup of the QuickBrownFox extension, 340px wide, opened briefly over whatever page the user is on.

Task: answer a waiting agent's request first (Allow Read / Deny), then see and change what agents may read (Read any site, Sites, Blocked sites), pair once, and check the audit log. States: not connected, refused, connected and unpaired (code entry), paired, requests pending or none, Read any site off / until Firefox closes / always, empty and filled lists, block errors, empty and long audit log.

Constraints: every visible sentence, label and accessible name stays as it is (the e2e tests read them in order); section heading text sits directly above its content; no remote fonts or assets; light and dark follow the system.

## Direction contract

THESIS: The category standard, played straight at 1Password's finish: grouped white rows on a quiet ground, the request first. It refuses novelty; the popup should feel like it belongs among the best extension panels.

OWN-WORLD: Light: #F5F3F1 ground, white groups with hairline borders and 10px radius, ink #1F1A17, secondary #6B625C, fox orange as the only accent: the mark keeps #E8501A, primary buttons and focus use #C9430F with white text (4.9:1), hover #B03A0C; green #176F31 for ok, ochre #7A5A00 for warnings. Dark: #1C1B1A ground, #2A2827 groups, ink #F2EEEA, accent #F0703F with #1C1B1A text (hover #FF8A5C), ok #4CC26A, warning #D9A93A. System UI font, 13px body, small uppercase group labels, monospace only for audit commands, Lucide icons at 14px on state lines and primary or mode actions; row actions (Deny, Revoke, Unblock, Block) are plain text.

STORY: The user sees at once whether QuickBrownFox is connected and paired, answers the waiting request in one click, and can check or change what agents may read without reading docs.

FIRST VIEWPORT: White header bar with the fox mark, name and a filled status pill (Connected / Not connected / Refused, tinted by tone). Below, stacked groups: Requests (only when pending, first, orange border and orange primary Allow Read), Connection (connection state, then a Pairing label below a hairline with the paired state and Un-pair, or the code form), Read any site, Sites agents may read, Blocked sites with its input row, Audit log (no inner scroll; the popup scrolls once).

FORM: The standing exit (category standard), chosen by the user over the roll; quality bar 1Password. seed:11e3a92779683bdf

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
