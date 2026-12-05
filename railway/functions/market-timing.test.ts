import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
const source=readFileSync(new URL("./market-collector.ts",import.meta.url),"utf8");
const a=source.indexOf("// Use completion of the entire response batch,");
const b=source.indexOf("const marketResult =",a);
if(a<0||b<0)throw new Error("Missing timing guard");
const js=new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(a,b));
const run=new Function("Date","now","targetStartTime","target","process","OSLO","capturedAt","localDate","localDateTime","stamp",js+"\nreturn {capturedAt,localDate,localDateTime,stamp};");
function evaluate(receipt:string,start:string|null,initial="2026-12-05T17:59:45Z"){
  class Clock extends Date { constructor(){super(receipt);} }
  return run(Clock,new Date(initial),start,{raceDayKey:"TEST"},{exit:(code:number)=>{throw new Error("EXIT_"+code)}},"Europe/Oslo",initial,"2026-12-05","2026-12-05T18:59:45","old");
}
const start="2026-12-05T19:00:00+01:00";
test("receipt time replaces startup timestamp",()=>{
  expect(evaluate("2026-12-05T17:59:59Z",start)).toEqual({capturedAt:"2026-12-05T17:59:59.000Z",localDate:"2026-12-05",localDateTime:"2026-12-05T18:59:59",stamp:"20261205T175959Z"});
});
test("exact start is rejected",()=>expect(()=>evaluate("2026-12-05T18:00:00Z",start)).toThrow("EXIT_0"));
test("retry crossing start is rejected",()=>expect(()=>evaluate("2026-12-05T18:00:07Z",start)).toThrow("EXIT_0"));
test("unknown or invalid start is rejected",()=>{
  for(const value of [null,"invalid","2026-12-05T19:00:00"])expect(()=>evaluate("2026-12-05T17:59:59Z",value)).toThrow("EXIT_0");
});
test("backward clock is rejected",()=>expect(()=>evaluate("2026-12-05T17:59:44Z",start)).toThrow("EXIT_0"));
test("receipt local date rolls over correctly",()=>{
  expect(evaluate("2026-12-05T23:00:01Z","2026-12-06T19:00:00+01:00","2026-12-05T22:59:59Z").localDate).toBe("2026-12-06");
});
