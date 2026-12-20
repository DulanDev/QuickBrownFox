import { expect, it } from "vitest";
import { namePorts } from "../src/index.ts";

it("names one port, or a list", () => {
  expect(namePorts([8089])).toBe("port 8089");
  expect(namePorts([8089, 14089])).toBe("ports 8089 or 14089");
  expect(namePorts([8089, 14089, 24089])).toBe("ports 8089, 14089 or 24089");
  expect(namePorts([8089, 14089, 24089], "and")).toBe("ports 8089, 14089 and 24089");
});
