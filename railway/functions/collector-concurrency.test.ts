import {test,expect} from "bun:test";
import {readFileSync} from "node:fs";
for(const name of ["market","stalltips"]){
 const source=readFileSync(new URL("./"+name+"-collector.ts",import.meta.url),"utf8");
 const a=source.indexOf("async function extendCooldown");
 const b=source.indexOf("// Persist provider cooldown",a);
 const js=new Bun.Transpiler({loader:"ts"}).transformSync(source.slice(a,b));
 function fixture(initial=0,conflict=0){
  let value=initial,version=1,writes=0;
  class Get {constructor(public input:any){}}
  class Put {constructor(public input:any){}}
  const err=(status:number)=>Object.assign(new Error("S3 "+status),{$metadata:{httpStatusCode:status}});
  const s3={send:async(cmd:any)=>{
   if(cmd instanceof Get){
    if(!value)throw err(404);
    const snapshot=value;
    return {ETag:String(version),Body:{transformToString:async()=>JSON.stringify({notBefore:new Date(snapshot).toISOString()})}};
   }
   writes++;
   if(conflict){value=conflict;conflict=0;version++;throw err(412);}
   if(value?cmd.input.IfMatch!==String(version):cmd.input.IfNoneMatch!=="*")throw err(412);
   value=Date.parse(JSON.parse(cmd.input.Body).notBefore);version++;
  }};
  const run=new Function("s3","bucket","GetObjectCommand","PutObjectCommand","retryRead",js+"\nreturn extendCooldown;")(s3,"test",Get,Put,async(op:any)=>op());
  return {save:(ms:number)=>run("test",{notBefore:new Date(ms).toISOString()}),value:()=>value,writes:()=>writes};
 }
 test(name+" creates cooldown conditionally",async()=>{const f=fixture();await f.save(10000);expect(f.value()).toBe(10000);});
 test(name+" shorter cooldown never replaces longer",async()=>{const f=fixture(30000);await f.save(10000);expect(f.value()).toBe(30000);expect(f.writes()).toBe(0);});
 test(name+" conflict with longer deadline preserves winner",async()=>{const f=fixture(10000,30000);await f.save(20000);expect(f.value()).toBe(30000);});
 test(name+" conflict with shorter deadline retries extension",async()=>{const f=fixture(10000,20000);await f.save(30000);expect(f.value()).toBe(30000);expect(f.writes()).toBe(2);});
}
test("market batch requests are sequential",()=>{
 const s=readFileSync(new URL("./market-collector.ts",import.meta.url),"utf8");
 expect(s.includes("const market = await getApi(marketPath);\nconst starts = await getApi(startsPath);\nconst driverChanges = await getApi(driverChangesPath);")).toBe(true);
});
