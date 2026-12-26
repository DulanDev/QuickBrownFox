import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_GUIDES, SETUP_COMMAND } from "../src/welcome/app-guides.ts";

const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
const install = readFileSync(new URL("../../../docs/install.md", import.meta.url), "utf8");
const codeBlocks = (markdown: string) => [...markdown.matchAll(/^```\w+\n([\s\S]*?)\n```$/gm)].map((match) => match[1]!);

/** docs/install.md's way to add the server to one App by hand: the line that names the App, and what follows it. */
const byHand = install
  .slice(install.indexOf("## Add the MCP server by hand"), install.indexOf("## If it doesn't connect"))
  .split(/^(?=For )/m)
  .slice(1)
  .map((text) => ({ intro: text.split("\n", 1)[0]!, blocks: codeBlocks(text) }));

describe("the welcome page's ways to add the server", () => {
  it("shows the README's setup command", () => {
    const step = readme.slice(readme.indexOf("**1. Add the MCP server to your AI apps:**"), readme.indexOf("**2. Install"));
    expect(codeBlocks(step)).toEqual([SETUP_COMMAND]);
  });

  it("covers the Apps docs/install.md covers, in its order", () => {
    expect(byHand.map(({ intro }) => APP_GUIDES.find(({ app }) => new RegExp(`^For (.*such as )?${app}\\b`).test(intro))?.app)).toEqual(
      APP_GUIDES.map(({ app }) => app),
    );
  });

  it.each(APP_GUIDES.map((guide, i) => ({ ...guide, readme: byHand[i]! })))("gives docs/install.md's text for $app", ({ steps, readme }) => {
    expect(readme.blocks).toContain(steps[0]!.text);
    // JSON that is pasted into an empty file has to be a whole config.
    if (steps[0]!.text.startsWith("{")) expect(() => JSON.parse(steps[0]!.text)).not.toThrow();
  });

  it("never has the user replace what a config file already holds", () => {
    for (const { steps, note } of APP_GUIDES.filter(({ steps }) => steps[0]!.text.startsWith("{"))) {
      expect(steps[0]!.instruction).toMatch(/file/);
      expect(note).toMatch(/keep what it has/);
    }
  });

  it("names docs/install.md's config file for GitHub Copilot in VS Code", () => {
    const file = "~/.copilot/mcp-config.json";
    expect(byHand.at(-1)!.intro).toContain(file);
    expect(APP_GUIDES.at(-1)!.steps[0]!.instruction).toContain(file);
  });

  it("leaves --global out for OpenCode 1.x, as docs/install.md says to", () => {
    const [current, older] = APP_GUIDES.find(({ app }) => app === "OpenCode")!.steps;
    expect(install).toContain("OpenCode 1.x has no `--global`: leave it out there.");
    expect(current!.text).toContain(" --global ");
    expect(older!.text).toBe("opencode mcp add quickbrownfox -- npx -y @dulanh/quickbrownfox");
  });
});
