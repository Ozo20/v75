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
const empty = (lastDiscoveryAt: string) => ({calendarValidated:true,calendarCoverageComplete:true,target:null, meetings:[], lastDiscoveryAt});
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
test("all code outside approved discovery and read changes remains byte-identical", () => {
  const marker = "// Throttle only confirmed empty discovery results.";
  const originalStart = baseline.indexOf("const discoveryDue =");
  const originalEnd = baseline.indexOf("let target = state",originalStart);
  const normalized = source.slice(0,source.indexOf(marker))
    .replace(/\/\/ Retry only explicitly transient S3 read failures; writes retain existing semantics\.[\s\S]*?(?=async function getJson)/, "")
    .replace("await retryRead(() => s3.send(", "await s3.send(")
    .replace("    ));\n    if (!response.Body)", "    );\n    if (!response.Body)")
    .replace(/\/\/ Bounded retry for read-only HTTP requests; never interpret errors as empty data\.[\s\S]*?(?=async function getApi)/, "")
    .replace("await persistentHttp(() => fetch(", "await fetch(")
    .replace("  }));\n\n  const text", "  });\n\n  const text")
    .replace("    signal: AbortSignal.timeout(15000),\n", "");
  expect(normalized
    .replace(/\/\/ Only explicit date groups establish coverage;[\s\S]*?(?=function selectTarget)/, "")
    .replace("let capturedAt =", "const capturedAt =")
    .replace("let localDate =", "const localDate =")
    .replace("let localDateTime =", "const localDateTime =")
    .replace("let stamp =", "const stamp =")
    .replace('    throw new Error("Unexpected race-day group shape");\n  });\n\n  const meetings: Json[] = [];','    return [];\n  });\n\n  const meetings: Json[] = [];')
    .replace('    if (!raceDay || typeof raceDay.countryIsoCode !== "string" || typeof raceDay.isDomestic !== "boolean" || !Array.isArray(raceDay.pools)) {\n      throw new Error("Incomplete race-day calendar entry");\n    }\n','')
    .replace('throw new Error("Missing domestic race-day identity");','continue;')
    .replace('      if (!pool || typeof pool.product !== "string" || !pool.product) {\n        throw new Error("Invalid domestic pool identity");\n      }\n      if (pool.product !== "V75") continue;', '      if (pool?.product !== "V75") continue;')
    .replace('if (raceNumbers.length !== 7 || new Set(raceNumbers).size !== 7 ||\n          raceNumbers.some(n => !Number.isInteger(n) || n <= 0)) {\n        throw new Error("Invalid domestic V75 race numbers");\n      }','if (raceNumbers.length !== 7) continue;')
  ).toBe(baseline.slice(0,originalStart));
  expect(source.slice(end).replace("  // Missing date coverage is not evidence that a previously known meeting vanished.\n  const priorTarget = state?.target;\n  if (priorTarget && Date.parse(priorTarget.startTime ?? \"\") > capturedMs &&\n      !meetings.some(m => m.raceDayKey === priorTarget.raceDayKey) &&\n      !calendarCoverage(discovery.json, priorTarget.raceDate, priorTarget.raceDate)) {\n    throw new Error(\"Incomplete calendar omits known future target\");\n  }\n\n", "").replace("// Sequential requests ensure a cooldown is persisted before another request starts.\nconst market = await getApi(marketPath);\nconst starts = await getApi(startsPath);\nconst driverChanges = await getApi(driverChangesPath);", "const [\n  market,\n  starts,\n  driverChanges,\n] = await Promise.all([\n  getApi(marketPath),\n  getApi(startsPath),\n  getApi(driverChangesPath),\n]);").replace("    calendarValidated: true,\n", "").replace("  const calendarCoverageComplete = calendarCoverage(discovery.json, fromDate, toDate);\n", "").replace("      calendarCoverageComplete,\n", "").replace("    calendarCoverageComplete,\n", "").replace(/\/\/ Use completion of the entire response batch,[\s\S]*?(?=const marketResult =)/, "")).toBe(baseline.slice(originalEnd));
});

test("legacy empty state requires fresh validation",()=>expect(gate({target:null,meetings:[],lastDiscoveryAt:now},now,5,false)).toBe(true));
const parserStart=source.indexOf("function unwrap(");
const parserEnd=source.indexOf("function findValues(",parserStart);
const parserJs=new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(parserStart,parserEnd));
const parser=new Function("OSLO","localDate","localDateTime",parserJs+"\nreturn {extractMeetings,selectTarget,calendarCoverage};")("Europe/Oslo","2026-12-19","2026-12-19T12:00:00");
test("malformed calendar cannot become empty",()=>{
  for(const payload of [[{}],{success:false},[{raceDays:[{}]}]]) expect(()=>parser.extractMeetings(payload)).toThrow();
});
test("valid empty calendar shapes",()=>{
  expect(parser.extractMeetings([])).toEqual([]);
  expect(parser.extractMeetings({success:true,result:[{raceDays:[]}]})).toEqual([]);
});
test("fourteen day simulated pause then new target",()=>{
  const initial=Date.parse("2026-12-05T12:00:00Z");
  let state:any=null;let checks=0;
  for(let minutes=0;minutes<14*24*60;minutes+=5){
    const iso=new Date(initial+minutes*60000).toISOString();
    if(gate(state,iso,minutes%60,false)){
      checks++;
      state={calendarValidated:true,calendarCoverageComplete:true,target:null,meetings:parser.extractMeetings([]),lastDiscoveryAt:iso};
    }
  }
  expect(checks).toBe(56);
  const iso=new Date(initial+14*86400000).toISOString();
  expect(gate(state,iso,0,false)).toBe(true);
  const meetings=parser.extractMeetings([{raceDayKey:"TEST_2026-12-20",countryIsoCode:"NO",isDomestic:true,pools:[{product:"V75",raceNumbers:[1,2,3,4,5,6,7]}],races:[{raceNumber:1,startTime:"2026-12-20T15:00:00"}]}]);
  const target=parser.selectTarget(meetings);
  expect(target.startTime).toBe("2026-12-20T15:00:00+01:00");
  expect(gate({target,meetings,lastDiscoveryAt:iso,calendarValidated:true},iso,0,false)).toBe(true);
});

test("malformed domestic pools cannot become empty calendar",()=>{
  for(const pool of [null,{}, {product:"V75",raceNumbers:[1,2,3]}, {product:"V75",raceNumbers:[1,2,3,4,5,6,6]}, {product:"V75",raceNumbers:[0,1,2,3,4,5,6]}]){
    expect(()=>parser.extractMeetings([{raceDayKey:"TEST_2026-12-20",countryIsoCode:"NO",isDomestic:true,pools:[pool]}])).toThrow();
  }
});
test("missing domestic race-day identity is rejected",()=>{
  expect(()=>parser.extractMeetings([{raceDays:[{countryIsoCode:"NO",isDomestic:true,pools:[]}]}])).toThrow();
});

test("partial empty calendar checks every thirty minutes",()=>{
  const partial={...empty("2026-12-05T11:30:00Z"),calendarCoverageComplete:false};
  expect(gate(partial,now,0,false)).toBe(true);
  expect(gate({...partial,lastDiscoveryAt:"2026-12-05T11:30:01Z"},now,0,false)).toBe(false);
});
test("legacy validated state without coverage cannot sleep six hours",()=>{
  expect(gate({calendarValidated:true,target:null,meetings:[],lastDiscoveryAt:"2026-12-05T11:00:00Z"},now,0,false)).toBe(true);
});
test("coverage requires every requested date explicitly",()=>{
  const groups=Array.from({length:8},(_,i)=>({date:"2026-12-"+String(5+i).padStart(2,"0")+"T00:00:00",raceDays:[]}));
  expect(parser.calendarCoverage({success:true,result:groups},"2026-12-05","2026-12-12")).toBe(true);
  expect(parser.calendarCoverage({success:true,result:groups.slice(0,1)},"2026-12-05","2026-12-12")).toBe(false);
  expect(parser.calendarCoverage([],"2026-12-05","2026-12-12")).toBe(false);
  expect(parser.calendarCoverage(groups.filter((_,i)=>i!==3),"2026-12-05","2026-12-12")).toBe(false);
});
