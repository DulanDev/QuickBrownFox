import { expect, it } from "vitest";
import { parsePort } from "../src/daemon-port.ts";

it.each([
  ["1024", 1024],
  ["65535", 65535],
  [" 9000 ", 9000],
])("takes %j as a port", (input, port) => {
  expect(parsePort(input)).toBe(port);
});

it.each(["", "1023", "65536", "0", "-9000", "9000.5", "9e3", "0x2328", "9 000", "port", "127.0.0.1:9000", "999999999999999999999"])(
  "refuses %j",
  (input) => {
    expect(parsePort(input)).toBeUndefined();
  },
);
