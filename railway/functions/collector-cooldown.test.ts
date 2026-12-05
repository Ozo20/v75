import {test,expect} from "bun:test";
import {readFileSync} from "node:fs";
for(const name of ["market","stalltips"]){
  const source=readFileSync(new URL("./"+name+"-collector.ts",import.meta.url),"utf8");
  const a=source.indexOf("async function persistentHttp");
  const b=source.indexOf(name==="market"?"async function getApi":"async function fetchDraft",a);
  const run=new Function(new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(a,b))+"\nreturn persistentHttp;")();
  function fixture(){
    let now=Date.parse("2026-12-05T08:00:00Z"), calls=0;
    const store=new Map<string,any>();
    const invoke=(status=200,header?:string)=>run(async()=>{calls++;return new Response(null,{status,headers:header?{"Retry-After":header}:{}})},async(k:string)=>store.get(k)??null,async(k:string,v:any)=>{store.set(k,v)},()=>now,()=>{throw new Error("EXIT_0")},async(op:any)=>op());
    return {store,invoke,advance:(ms:number)=>{now+=ms},calls:()=>calls,key:"state/http-cooldown/"+name+".json"};
  }
  test(name+" persists seconds and resumes at exact deadline",async()=>{
    const f=fixture();
    await expect(f.invoke(429,"1800")).rejects.toThrow("EXIT_0");
    expect(f.store.get(f.key).notBefore).toBe("2026-12-05T08:30:00.000Z");
    f.advance(1799999);
    await expect(f.invoke()).rejects.toThrow("EXIT_0");
    expect(f.calls()).toBe(1);
    f.advance(1);
    expect((await f.invoke()).status).toBe(200);
    expect(f.calls()).toBe(2);
  });
  test(name+" persists HTTP-date cooldown",async()=>{
    const f=fixture();
    await expect(f.invoke(503,"Sat, 05 Dec 2026 08:30:00 GMT")).rejects.toThrow("EXIT_0");
    expect(f.store.get(f.key).notBefore).toBe("2026-12-05T08:30:00.000Z");
  });
  test(name+" permanent error remains visible without cooldown",async()=>{
    const f=fixture();
    expect((await f.invoke(403,"1800")).status).toBe(403);
    expect(f.store.size).toBe(0);
  });
  test(name+" malformed stored cooldown fails before network",async()=>{
    const f=fixture();f.store.set(f.key,{notBefore:"invalid"});
    await expect(f.invoke()).rejects.toThrow("Invalid HTTP cooldown state");
    expect(f.calls()).toBe(0);
  });
}
