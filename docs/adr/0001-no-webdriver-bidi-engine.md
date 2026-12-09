# No WebDriver BiDi engine

All page reading and interaction runs in the extension (content scripts and synthetic DOM events). We do not build a WebDriver BiDi backend, even as an opt-in mode. BiDi needs Firefox started with the remote agent, which shows the "remote controlled" UI and bypasses the extension, so the consent, Stop and audit-log rules could not be enforced. Mozilla's Firefox DevTools MCP already serves that use case.

## Consequences

Input events are untrusted (`isTrusted=false`). Sites that require trusted input (some anti-bot, payment and drag libraries) are documented as unsupported. `pdf` and `cdp` are not provided.
