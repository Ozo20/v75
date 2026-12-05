import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./market-collector.ts", import.meta.url), "utf8");
const baseline = readFileSync(new URL("./market-collector.baseline.ts", import.meta.url), "utf8");
const start = source.indexOf("const lastDiscoveryMs");
const end = source.indexOf("let target = state", start);
if (start < 0 || end < 0) throw new Error("Discovery gate missing");
const gate = new Function("state", "capturedAt", "localMinute", "targetNeedsTimezoneUpgrade",
  source.slice(start, end) + "\nreturn discoveryDue;");
const now = "2026-12-05T12:00:00Z";
const empty = (lastDiscoveryAt: string) => ({target:null, meetings:[], lastDiscoveryAt});
test("first startup", () => expect(gate(null,now,5,false)).toBe(true));
test("confirmed empty sleeps even at half hour", () => expect(gate(empty("2026-12-05T07:00:00Z"),now,0,false)).toBe(false));
test("exact six hour boundary", () => expect(gate(empty("2026-12-05T06:00:00Z"),now,5,false)).toBe(true));
test("before boundary", () => expect(gate(empty("2026-12-05T06:00:01Z"),now,5,false)).toBe(false));
test("invalid timestamp", () => expect(gate(empty("invalid"),now,5,false)).toBe(true));
test("future timestamp", () => expect(gate(empty("2026-12-05T13:00:00Z"),now,5,false)).toBe(true));
test("missing meetings is not confirmed empty", () => expect(gate({target:null,lastDiscoveryAt:now},now,5,false)).toBe(true));
test("nonempty meetings without target", () => expect(gate({target:null,meetings:[{}],lastDiscoveryAt:now},now,5,false)).toBe(true));
test("known target retains cadence", () => {
  expect(gate({target:{}},now,0,false)).toBe(true);
  expect(gate({target:{}},now,5,false)).toBe(false);
});
test("timezone upgrade remains immediate", () => expect(gate({target:{}},now,5,true)).toBe(true));
test("all code outside discovery gate remains byte-identical", () => {
  const marker = "// Throttle only confirmed empty discovery results.";
  const originalStart = baseline.indexOf("const discoveryDue =");
  const originalEnd = baseline.indexOf("let target = state",originalStart);
  expect(source.slice(0,source.indexOf(marker))).toBe(baseline.slice(0,originalStart));
  expect(source.slice(end)).toBe(baseline.slice(originalEnd));
});
