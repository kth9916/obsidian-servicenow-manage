const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("main.js","utf8");
const block = source.split("// BEGIN TRANSLATION BUDGET")[1].split("// END TRANSLATION BUDGET")[0];
const ctx = vm.createContext({Date,Intl,Notice: class {}});
vm.runInContext(block+"\nthis.Budget=TranslationBudget;this.retiredKey=RETIRED_TRANSLATION_USAGE_SECRET;",ctx);

const file="home/translation-usage.json";
const marker=file+".initialized";
const local={version:1,month:"2026-11",limit:400000,warningPercent:90,used:75000,baseline:230000,baselineKnown:true,warned:false};
const history={at:12,legacy:0,inFlight:3,recent:[[60,5]]};
function setup(ledger,{storeFailure=false}={}){
  const files=new Map([[file,JSON.stringify(ledger)],[marker,"preserved"]]);
  const secrets=new Map([[ctx.retiredKey,"retired"],["drive-key","preserved"]]);
  let calls=0,writes=0,date=new Date("2026-11-20T00:00:00Z");
  const adapter={exists:async key=>files.has(key),read:async key=>files.get(key),write:async(key,value)=>{
    if(storeFailure)throw Error("not writable");writes++;files.set(key,value);
  }};
  const plugin={manifest:{dir:"home"},app:{vault:{adapter}},getSecret:key=>secrets.get(key),deleteSecret:key=>secrets.delete(key)};
  const build=()=>new ctx.Budget(plugin,()=>date,()=>{});
  const api={translate:async text=>{calls++;return {status_code:200,translation:text};}};
  return {build,api,files,secrets,writes:()=>writes,calls:()=>calls,date:v=>date=new Date(v)};
}

(async()=>{
  let f=setup(local),b=f.build(),s=await b.summary();
  assert.equal(s.total,305000);assert.equal(s.remaining,95000);assert.equal(f.writes(),0);
  assert.equal(f.secrets.has(ctx.retiredKey),false);assert.equal(f.secrets.get("drive-key"),"preserved");
  f=setup({...local,cloud:null,cloudPeak:0,history});b=f.build();s=await b.summary();
  assert.equal(s.total,305000);assert.equal(s.baselineKnown,true);assert.equal(s.retiredCloudUsage,undefined);
  for(const key of ["cloud","cloudPeak","history"])assert.equal(Object.hasOwn(JSON.parse(f.files.get(file)),key),false);
  await b.translate(f.api,"abc","auto","ko");assert.equal((await f.build().summary()).total,305003);
  assert.equal(f.calls(),1);

  const linked={...local,cloud:{project:"sample-translation",clientId:"test.apps.googleusercontent.com"},cloudPeak:355000,history};
  f=setup(linked);b=f.build();s=await b.summary();
  assert.equal(s.used,75000);assert.equal(s.baseline,230000);assert.equal(s.limit,400000);assert.equal(s.warningPercent,90);
  assert.equal(s.retiredCloudUsage,355000);assert.equal(s.baselineKnown,false);
  assert(!f.files.get(file).includes("test.apps.googleusercontent.com"));
  assert.equal(f.files.get(marker),"preserved");assert.equal(f.secrets.has(ctx.retiredKey),false);
  assert.equal((await f.build().summary()).retiredCloudUsage,355000);
  await assert.rejects(b.translate(f.api,"abc","auto","ko"),/초기 사용량/);
  assert.equal(f.calls(),0,"do not assume unknown overlap or silently lower the applied cap");
  await b.setBaseline(280000,"2026-11");
  assert.equal((await b.summary()).total,355000);assert.equal((await b.summary()).retiredCloudUsage,undefined);
  await b.translate(f.api,"abc","auto","ko");assert.equal((await b.summary()).total,355003);

  f=setup(linked);f.date("2026-11-30T15:00:00Z");s=await f.build().summary();
  assert.equal(s.month,"2026-12");assert.equal(s.total,0);assert.equal(s.baselineKnown,true);assert.equal(s.retiredCloudUsage,undefined);
  f=setup(linked,{storeFailure:true});
  await assert.rejects(f.build().translate(f.api,"abc","auto","ko"),/차단/);
  assert.equal(f.calls(),0);assert.equal(f.secrets.has(ctx.retiredKey),true,"do not discard credential on migration write failure");
  assert.equal(f.files.get(file),JSON.stringify(linked));
  assert.doesNotMatch(source,/cloudresourcemanager\.googleapis\.com|monitoring\.googleapis\.com|Google Cloud 사용량 연결/);
  console.log("Translation budget migration passed: local/linked states, no duplicate counting, monthly rollover, private token retirement and fail-closed storage.");
})().catch(error=>{console.error(error);process.exitCode=1;});
