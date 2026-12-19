import { expect, it } from "vitest";
import { checkPort } from "../src/daemon-port.ts";

it.each([
  ["1024", 1024],
  ["65535", 65535],
  [" 9000 ", 9000],
])("takes %j as a port", (input, port) => {
  expect(checkPort(input)).toEqual({ ok: true, port });
});

it.each(["", "1023", "65536", "0", "-9000", "9000.5", "9e3", "0x2328", "9 000", "port", "127.0.0.1:9000", "999999999999999999999"])(
  "refuses %j",
  (input) => {
    expect(checkPort(input)).toEqual({ ok: false, reason: "The port must be a whole number from 1024 to 65535." });
  },
);

it.each(["6000", "6667", "10080"])("refuses %s, which Firefox never connects to", (input) => {
  expect(checkPort(input)).toEqual({ ok: false, reason: `Firefox blocks port ${input}. Choose another one.` });
});
