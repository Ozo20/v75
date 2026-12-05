import { readFileSync } from "node:fs";
const [file, localDateTime, expectedKey, expectedStart] = Bun.argv.slice(2);
if (!file || !localDateTime || !expectedKey || !expectedStart) throw new Error("Usage: bun verify-calendar-fixture.ts FILE LOCAL_DATETIME EXPECTED_KEY EXPECTED_START");
const payload=JSON.parse(readFileSync(file,"utf8"));
for(const name of ["market-collector.baseline.ts","market-collector.ts"]){
  const source=readFileSync(new URL("./"+name,import.meta.url),"utf8");
  const start=source.indexOf("function unwrap(");
  const end=source.indexOf("function findValues(",start);
  if(start<0||end<0)throw new Error("Parser source missing");
  const js=new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(start,end));
  const parser=new Function("OSLO","localDate","localDateTime",js+"\nreturn {extractMeetings,selectTarget};")("Europe/Oslo",localDateTime.slice(0,10),localDateTime);
  const meetings=parser.extractMeetings(payload);
  const target=parser.selectTarget(meetings);
  if(meetings.length!==1||target?.raceDayKey!==expectedKey||target?.startTime!==expectedStart||target?.singleTrack!==true||target?.raceNumbers?.length!==7||target?.firstRaceNumber!==2)throw new Error(name+": unexpected target "+JSON.stringify(target));
  console.log("PASS:",name,JSON.stringify({meetings:meetings.length,raceDayKey:target.raceDayKey,startTime:target.startTime,firstRaceNumber:target.firstRaceNumber,raceNumbers:target.raceNumbers}));
}
