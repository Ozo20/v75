import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
for (const name of ["market", "stalltips"]) {
  const source = readFileSync(new URL("./" + name + "-collector.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function retryRead");
  const end = source.indexOf("async function getJson", start);
  if (start < 0 || end < 0) throw new Error("Missing retry helper");
  const js = new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(start,end));
  const retry = new Function(js + "\nreturn retryRead;")();
  test(name + " recovers after two cancellations", async () => {
    let calls = 0; const delays: number[] = [];
    const result = await retry(async () => {
      if (++calls < 3) throw Object.assign(new Error(), {name:"RequestCanceled"});
      return "ok";
    }, async (ms: number) => { delays.push(ms); });
    expect(result).toBe("ok"); expect(calls).toBe(3); expect(delays).toEqual([1000,2000]);
  });
  test(name + " persistent cancellation propagates", async () => {
    let calls = 0;
    await expect(retry(async () => {
      calls++; throw Object.assign(new Error("cancelled"), {name:"RequestCanceled"});
    }, async () => {})).rejects.toThrow("cancelled");
    expect(calls).toBe(3);
  });
  test(name + " permanent errors not retried", async () => {
    for (const code of ["AccessDenied","NoSuchKey","SyntaxError"]) {
      let calls = 0;
      await expect(retry(async () => {
        calls++; throw Object.assign(new Error(code), {name:code});
      }, async () => {})).rejects.toThrow(code);
      expect(calls).toBe(1);
    }
  });
}
