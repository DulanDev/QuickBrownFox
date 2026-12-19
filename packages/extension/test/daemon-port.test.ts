import { DEFAULT_EXTENSION_PORTS } from "@quickbrownfox/protocol";
import { expect, it } from "vitest";
import { checkPort, choosePort, daemonPorts, resetPort } from "../src/daemon-port.ts";
import { fakeStorage } from "./fake-storage.ts";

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

it("looks on the default ports until the user chooses one, and again after a reset", async () => {
  fakeStorage();
  const all = { ports: [8089, 14089, 24089], chosen: false };

  expect(await daemonPorts()).toEqual(all);
  expect(await choosePort("9000")).toEqual({ ok: true, ports: [9000], chosen: true });
  expect(await daemonPorts()).toEqual({ ports: [9000], chosen: true });
  expect(await resetPort()).toEqual({ ok: true, ...all });
  expect(await daemonPorts()).toEqual(all);
});

it("looks on no other port once the user chose one of the default ones", async () => {
  fakeStorage();

  await choosePort("8089");

  expect(await daemonPorts()).toEqual({ ports: [8089], chosen: true });
});

it("keeps the port in use when it refuses another", async () => {
  fakeStorage();
  await choosePort("9000");

  expect(await choosePort("6000")).toMatchObject({ ok: false });
  expect(await daemonPorts()).toEqual({ ports: [9000], chosen: true });
});

it.each(DEFAULT_EXTENSION_PORTS.map((port) => ({ port })))("has a default port $port that Firefox allows and no system gives away", ({ port }) => {
  expect(checkPort(String(port))).toEqual({ ok: true, port });
  // Linux hands out ports for outgoing connections from 32768, other systems from higher.
  expect(port).toBeLessThan(32_768);
});
