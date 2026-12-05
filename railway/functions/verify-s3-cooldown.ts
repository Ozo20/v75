import {S3Client,GetObjectCommand,PutObjectCommand,DeleteObjectCommand} from "@aws-sdk/client-s3";
import {readFileSync} from "node:fs";
if(Bun.env.V75_S3_PROBE_APPROVED!=="YES") throw new Error("Explicit probe approval required");
function env(n:string){const v=Bun.env[n];if(!v)throw new Error("Missing "+n);return v;}
const bucket=env("V75_S3_BUCKET");
const s3=new S3Client({endpoint:env("V75_S3_ENDPOINT"),region:env("V75_S3_REGION"),credentials:{accessKeyId:env("V75_S3_ACCESS_KEY_ID"),secretAccessKey:env("V75_S3_SECRET_ACCESS_KEY")},forcePathStyle:true});
const prefix="stability-smoke/cooldown/"+crypto.randomUUID()+"/";
const keys:string[]=[];
function check(ok:boolean,label:string){if(!ok)throw new Error("FAIL: "+label);console.log("PASS: "+label);}
async function read(key:string){const r=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key}));return {etag:r.ETag,value:JSON.parse(await r.Body!.transformToString())};}
async function rejected(op:()=>Promise<any>){try{await op();return false;}catch(e:any){if([409,412].includes(e?.$metadata?.httpStatusCode))return true;throw e;}}
try{
 for(const name of ["market","stalltips"]){
  const key=prefix+name+".json";keys.push(key);
  const src=readFileSync(new URL("./"+name+"-collector.ts",import.meta.url),"utf8");
  const a=src.indexOf("async function extendCooldown"),b=src.indexOf("// Persist provider cooldown",a);
  const ra=src.indexOf("async function retryRead"),rb=src.indexOf("async function getJson",ra);
  if(a<0||b<a||ra<0||rb<ra)throw new Error("Missing actual helpers");
  const js=new Bun.Transpiler({loader:"ts"}).transformSync(src.slice(ra,rb)+src.slice(a,b));
  const extend=new Function("s3","bucket","GetObjectCommand","PutObjectCommand",js+"\nreturn extendCooldown;")(s3,bucket,GetObjectCommand,PutObjectCommand);
  const payload=(seconds:number)=>({notBefore:new Date(1800000000000+seconds*1000).toISOString()});
  await extend(key,payload(10));
  const first=await read(key);
  check(!!first.etag&&first.value.notBefore===payload(10).notBefore,name+" conditional create and ETag");
  check(await rejected(()=>s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:JSON.stringify(payload(1)),IfNoneMatch:"*"}))),name+" duplicate create rejected");
  await extend(key,payload(20));
  check(await rejected(()=>s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:JSON.stringify(payload(1)),IfMatch:first.etag}))),name+" stale ETag rejected");
  await Promise.all([extend(key,payload(30)),extend(key,payload(60)),extend(key,payload(40))]);
  await extend(key,payload(5));
  check((await read(key)).value.notBefore===payload(60).notBefore,name+" concurrent maximum preserved");
 }
}finally{
 for(const key of keys){await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));console.log("PASS: isolated test object removed");}
 s3.destroy();
}
console.log("PASS: LIVE S3 COOLDOWN PROBE");
