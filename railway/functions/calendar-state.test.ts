import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
const source=readFileSync(new URL("./market-collector.ts",import.meta.url),"utf8");
const start=source.indexOf("function unwrap(");
const end=source.indexOf("function findValues(",start);
const blockStart=source.indexOf("const stateKey =");
const blockEnd=source.indexOf("if (!target) {",blockStart);
if([start,end,blockStart,blockEnd].some(x=>x<0))throw new Error("Missing source block");
const js=new Bun.Transpiler({loader:"ts"}).transformSync("async function executeDiscovery(){\n"+source.slice(start,end)+"\n"+source.slice(blockStart,blockEnd)+"\nreturn {state,target};\n}");
const run=new (Object.getPrototypeOf(async function(){}).constructor)("getJson","putJson","putText","getApi","sha256","capturedAt","localDate","localDateTime","localMinute","stamp","OSLO","LOOKAHEAD_DAYS",js+"\nreturn await executeDiscovery();");
function fixture(payload:any, fail=false){
  const original={target:null,meetings:[],calendarValidated:true,lastDiscoveryAt:"2026-12-05T06:00:00Z"};
  const storage=new Map<string,any>([["state/upcoming.json",original],["market/historical", "unchanged"]]);
  const writes:string[]=[];
  const execute=()=>run(async(k:string)=>storage.get(k)??null,async(k:string,v:any)=>{writes.push(k);storage.set(k,v)},async(k:string,v:any)=>{writes.push(k);storage.set(k,v)},async()=>{if(fail)throw new Error("API unavailable");return {json:payload,text:JSON.stringify(payload)}},async()=>"testhash","2026-12-05T12:00:00Z","2026-12-05","2026-12-05T13:00:00",0,"test","Europe/Oslo",7);
  return {original,storage,writes,execute};
}
test("successful empty discovery persists validated state and leaves history",async()=>{
  const f=fixture([]);
  await f.execute();
  expect(f.storage.get("state/upcoming.json").calendarValidated).toBe(true);
  expect(f.storage.get("state/upcoming.json").calendarCoverageComplete).toBe(false);
  expect(f.storage.get("state/upcoming.json").lastDiscoveryAt).toBe("2026-12-05T12:00:00Z");
  expect(f.storage.get("market/historical")).toBe("unchanged");
  expect(f.writes.length).toBe(3);
});
test("API failure preserves last valid state without writes",async()=>{
  const f=fixture(null,true);
  await expect(f.execute()).rejects.toThrow("API unavailable");
  expect(f.writes).toEqual([]);
  expect(f.storage.get("state/upcoming.json")).toEqual(f.original);
});
test("malformed response preserves last valid state without writes",async()=>{
  const f=fixture([{}]);
  await expect(f.execute()).rejects.toThrow();
  expect(f.writes).toEqual([]);
  expect(f.storage.get("state/upcoming.json")).toEqual(f.original);
});

test("explicit full date coverage persists in state and manifest",async()=>{
  const groups=Array.from({length:8},(_,i)=>({date:"2026-12-"+String(5+i).padStart(2,"0")+"T00:00:00",raceDays:[]}));
  const f=fixture({success:true,result:groups});
  await f.execute();
  expect(f.storage.get("state/upcoming.json").calendarCoverageComplete).toBe(true);
  expect(f.storage.get("discovery/2026-12-05/test/manifest.json").calendarCoverageComplete).toBe(true);
});

test("partial calendar omitting known future target preserves state",async()=>{
 const f=fixture([]);
 const prior={...f.original,target:{raceDayKey:"TEST_2026-12-06",raceDate:"2026-12-06",startTime:"2026-12-06T19:00:00+01:00"}};
 f.storage.set("state/upcoming.json",prior);
 await expect(f.execute()).rejects.toThrow("Incomplete calendar omits known future target");
 expect(f.writes).toEqual([]);
 expect(f.storage.get("state/upcoming.json")).toEqual(prior);
});
