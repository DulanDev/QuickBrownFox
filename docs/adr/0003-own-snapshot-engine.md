# Own snapshot and locator engine, not Playwright's injected script

Snapshots and locators are our own code, built on `dom-accessibility-api` for role and accessible-name computation. We considered bundling Playwright's `InjectedScript` to match Browser MCP exactly, but it is an internal, unversioned part of playwright-core that changes between releases. Owning the engine also lets us add Firefox-only reach such as closed shadow roots. The output format still follows Playwright's aria-snapshot style (`- button "Go" [ref=e12]`), because models already read it well.
