import { describe, expect, it } from "vitest";
import { addEntry, parseConfig } from "../src/config-json.ts";

const entry = { command: "npx", args: ["-y"] };
const at = ["mcpServers", "qbf"];

describe("adding an entry to a JSON config", () => {
  it("starts a config from an empty file", () => {
    expect(addEntry("", at, entry)).toBe(`{
  "mcpServers": {
    "qbf": {
      "command": "npx",
      "args": [
        "-y"
      ]
    }
  }
}
`);
  });

  it("adds after the other entries, in the file's own indentation", () => {
    const before = '{\n\t"theme": "dark",\n\t"mcpServers": {\n\t\t"other": { "command": "x" }\n\t}\n}\n';

    expect(addEntry(before, at, entry)).toBe(
      '{\n\t"theme": "dark",\n\t"mcpServers": {\n\t\t"other": { "command": "x" },\n' +
        '\t\t"qbf": {\n\t\t\t"command": "npx",\n\t\t\t"args": [\n\t\t\t\t"-y"\n\t\t\t]\n\t\t}\n\t}\n}\n',
    );
  });

  it("keeps each comment with the entry it is about", () => {
    const before = `{
  // My servers
  "mcpServers": {
    /* work */
    "other": { "command": "x" } // needs the VPN
    // "old": {}
  }
}
`;

    expect(addEntry(before, at, "new")).toBe(`{
  // My servers
  "mcpServers": {
    /* work */
    "other": { "command": "x" }, // needs the VPN
    "qbf": "new"
    // "old": {}
  }
}
`);
  });

  it("keeps a trailing comma", () => {
    const before = '{\n  "mcpServers": {\n    "other": {}, // keep\n  },\n}\n';

    expect(addEntry(before, at, "new")).toBe(
      '{\n  "mcpServers": {\n    "other": {}, // keep\n    "qbf": "new",\n  },\n}\n',
    );
  });

  it("keeps Windows line endings", () => {
    const before = '{\r\n  "mcpServers": {\r\n    "other": {}\r\n  }\r\n}\r\n';

    expect(addEntry(before, at, "new")).toBe(
      '{\r\n  "mcpServers": {\r\n    "other": {},\r\n    "qbf": "new"\r\n  }\r\n}\r\n',
    );
  });

  it("fills an empty object, even one that holds a comment", () => {
    expect(addEntry('{\n  "mcpServers": {}\n}', at, "new")).toBe('{\n  "mcpServers": {\n    "qbf": "new"\n  }\n}');
    expect(addEntry("{\n  // nothing yet\n}", ["qbf"], "new")).toBe('{\n  // nothing yet\n  "qbf": "new"\n}');
  });

  it("adds to a config written on one line", () => {
    const after = addEntry('{"a":1,"mcpServers":{"other":{"b":[1]}}}', at, entry)!;

    expect(JSON.parse(after)).toEqual({ a: 1, mcpServers: { other: { b: [1] }, qbf: entry } });
  });

  it.each([
    ["broken JSON", '{ "mcpServers": { '],
    ["something that is not an object", "[1, 2]"],
    ["a list where the servers should be", '{ "mcpServers": [] }'],
    ["null where the servers should be", '{ "mcpServers": null }'],
    ["the same key twice, where an App may read either", '{ "mcpServers": {}, "mcpServers": { "a": 1 } }'],
  ])("gives up on %s", (_, before) => {
    expect(addEntry(before, at, entry)).toBeUndefined();
  });
});

describe("reading a JSON config", () => {
  it("allows comments, trailing commas and an empty file", () => {
    expect(parseConfig('{ /* c */ "a": 1, }')).toEqual({ a: 1 });
    expect(parseConfig(" \n")).toEqual({});
  });

  it("refuses broken JSON and anything but an object", () => {
    expect(parseConfig('{ "a": ')).toBeUndefined();
    expect(parseConfig("null")).toBeUndefined();
    expect(parseConfig('{ "a": 1 } }')).toBeUndefined();
  });
});
