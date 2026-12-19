import { afterEach, expect, it, vi } from "vitest";
import { extensionPorts } from "../src/home.ts";

afterEach(() => vi.unstubAllEnvs());

it.each([
  { set: "", ports: [8089, 14089, 24089] },
  { set: "8123", ports: [8123] },
  { set: "8089", ports: [8089] },
  { set: "8123,8124", ports: [8123, 8124] },
])('takes $ports when QUICKBROWNFOX_PORT is "$set"', ({ set, ports }) => {
  vi.stubEnv("QUICKBROWNFOX_PORT", set);

  expect(extensionPorts()).toEqual(ports);
});

it.each(["port", "0", "65536", "8089.5", "8123,"])('refuses QUICKBROWNFOX_PORT "%s"', (set) => {
  vi.stubEnv("QUICKBROWNFOX_PORT", set);

  expect(() => extensionPorts()).toThrow(`QUICKBROWNFOX_PORT must be a port number, not "${set}"`);
});
