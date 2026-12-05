import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
for (const name of ["market","stalltips"]) {
  const source = readFileSync(new URL("./"+name+"-collector.ts",import.meta.url),"utf8");
  const start = source.indexOf("async function retryHttp");
  const end = source.indexOf(name === "market" ? "async function getApi" : "async function fetchDraft",start);
  if(start<0 || end<0) throw new Error("Missing HTTP helper");
  const retry = new Function(new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(start,end))+"\nreturn retryHttp;")();
  test(name+" retries 503 and 429 respecting Retry-After",async()=>{
    const responses=[new Response(null,{status:503}),new Response(null,{status:429,headers:{"Retry-After":"5"}}),new Response("ok")];
    const delays:number[]=[];
    expect((await retry(async()=>responses.shift(),async(ms:number)=>{delays.push(ms)})).status).toBe(200);
    expect(delays).toEqual([1000,5000]);
  });
  test(name+" permanent HTTP failures return immediately",async()=>{
    for(const status of [401,403,404]) {
      let calls=0;
      expect((await retry(async()=>{calls++;return new Response(null,{status})},async()=>{})).status).toBe(status);
      expect(calls).toBe(1);
    }
  });
  test(name+" persistent 503 remains failure",async()=>{
    let calls=0;
    expect((await retry(async()=>{calls++;return new Response(null,{status:503})},async()=>{})).status).toBe(503);
    expect(calls).toBe(3);
  });
  test(name+" timeout recovers",async()=>{
    let calls=0;
    expect((await retry(async()=>{if(++calls===1)throw Object.assign(new Error(),{name:"TimeoutError"});return new Response("ok")},async()=>{})).status).toBe(200);
    expect(calls).toBe(2);
  });
  test(name+" long Retry-After stops immediate retry",async()=>{
    let calls=0;
    expect((await retry(async()=>{calls++;return new Response(null,{status:429,headers:{"Retry-After":"120"}})},async()=>{})).status).toBe(429);
    expect(calls).toBe(1);
  });
}
