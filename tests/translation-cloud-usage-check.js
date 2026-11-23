const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const crypto=require("node:crypto");
const src=fs.readFileSync("main.js","utf8").split("// BEGIN TRANSLATION BUDGET")[1].split("// END TRANSLATION BUDGET")[0];
const returnUI=fs.readFileSync("main.js","utf8").split("// BEGIN OAUTH RETURN UI")[1].split("// END OAUTH RETURN UI")[0];
const project="sample-translation",metric="translate.googleapis.com/general_characters",clientId="123-demo.apps.googleusercontent.com";
const cfg={project,metric,clientId},scope="https://www.googleapis.com/auth/monitoring.read";
const discovery="https://www.googleapis.com/auth/cloud-platform.read-only";
const oauthHost="https://oauth2.googleapis.com",monitorHost="https://monitoring.googleapis.com";
const type="serviceruntime.googleapis.com/quota/rate/net_usage",now=Date.parse("2026-11-20T06:18:37Z");
const response=(counts,labels={})=>({status:200,json:{timeSeries:[{
  metric:{type,labels:{quota_metric:metric}},
  resource:{type:"consumer_quota",labels:{project_id:project,service:"translate.googleapis.com",...labels}},
  metricKind:"DELTA",valueType:"INT64",points:counts.map(n=>({value:{int64Value:String(n)}}))
}]}});
function setup(){
  const files=new Map(),secrets=new Map([["drive-token","untouched"]]),tokens=[],reads=[],calls=[],events=[],returnPages=[];
  const discovered=[],projectRow={projectId:project,projectNumber:"123456",name:"Translation team",lifecycleState:"ACTIVE"};
  const quota={metric,displayName:"v2 and v3 general model characters",consumerQuotaLimits:[{unit:"1/d/{project}"}]};
  let projectError;
  let time=now,cloudResponse=response([40,30]),grant=`${discovery} ${scope}`,quotas=[quota],server,handler,serverClosed=false;
  const api={canTranslate:true,settings:{translation_service:"google_translate"},translate:async text=>{calls.push(text);return {status_code:200,translation:text}}};
  const plugin={manifest:{dir:"test"},app:{vault:{adapter:{exists:async key=>files.has(key),read:async key=>files.get(key),write:async(key,v)=>files.set(key,v)}}},
    getTranslateApi:()=>api,googleOAuthCredentials:()=>({clientId,clientSecret:"mock-secret"}),getSecret:key=>secrets.get(key)||"",
    setSecret:(k,v)=>secrets.set(k,v),deleteSecret:k=>secrets.delete(k)};
  const requestUrl=async o=>{
    const u=new URL(o.url);
    if(u.origin===oauthHost){tokens.push(new URLSearchParams(o.body));return {status:200,json:{scope:grant,access_token:"read-token",refresh_token:"monitor-secret",expires_in:3600}};}
    if(u.origin==="https://cloudresourcemanager.googleapis.com"){
      assert.equal(o.headers.Authorization,"Bearer read-token");assert.equal(o.method,undefined);discovered.push(u);
      if(projectError)return projectError;
      return u.searchParams.has("pageToken")?{status:200,json:{projects:[projectRow]}}:{status:200,json:{projects:[{...projectRow,lifecycleState:"DELETE_REQUESTED"}],nextPageToken:"next"}};
    }
    if(u.origin==="https://serviceusage.googleapis.com"){
      assert.equal(o.headers.Authorization,"Bearer read-token");assert.equal(o.method,undefined);discovered.push(u);
      assert.equal(u.pathname,"/v1beta1/projects/123456/services/translate.googleapis.com/consumerQuotaMetrics");
      return {status:200,json:{metrics:quotas}};
    }
    assert.equal(u.origin,monitorHost);assert.equal(o.headers.Authorization,"Bearer read-token");reads.push(u);
    return cloudResponse;
  };
  const res=()=>({writeHead(status){events.push(status)},end(page){returnPages.push(page)}});
  const http={createServer:fn=>{handler=fn;return server={on(){},listen(port,host,fn){assert.equal(port,0);assert.equal(host,"127.0.0.1");fn()},address:()=>({port:42900}),close(){serverClosed=true}}}};
  const shell={openExternal:async url=>{
    const u=new URL(url),state=u.searchParams.get("state"),redirect=new URL(u.searchParams.get("redirect_uri"));
    assert.equal(u.origin,"https://accounts.google.com");assert.equal(u.searchParams.get("scope"),`${discovery} ${scope}`);assert.equal(u.searchParams.get("code_challenge_method"),"S256");
    handler({method:"GET",headers:{host:redirect.host},url:"/oauth/callback?code=wrong&state=bad"},res());
    handler({method:"GET",headers:{host:redirect.host},url:`/oauth/callback?code=once&state=${state}`,},res());
  }};
  const c=vm.createContext({Date,Intl,crypto,http,shell,requestUrl,URLSearchParams,URL,setTimeout,clearTimeout,Notice:class{}});
  vm.runInContext(returnUI+src+"\nthis.Budget=TranslationBudget;this.read=readTranslationMonitor;this.pick=pickTranslationCloudMetric;this.cloudError=translationCloudReadError;",c);
  const create=()=>new c.Budget(plugin,()=>new Date(time),()=>{}),budget=create();
  return {c,budget,create,api,files,secrets,tokens,reads,calls,events,returnPages,discovered,quota,advance:ms=>time+=ms,move:ms=>time=ms,setResponse:v=>cloudResponse=v,setGrant:v=>grant=v,setQuotas:v=>quotas=v,setProjectError:v=>projectError=v,closed:()=>serverClosed};
}
(async()=>{
  let f=setup(),b=f.budget;
  await b.configure(100,80);
  assert.equal((await b.summary()).baselineKnown,false);
  const monitor=b.getMonitor(),projects=await monitor.beginProjectSelection(b);
  assert.equal(projects.length,1);assert.equal(projects[0].name,"Translation team");
  assert.equal(f.discovered.length,2);assert.equal(f.reads.length,0);
  assert.equal(f.secrets.size,1,"selection credentials are not yet persisted");
  await assert.rejects(monitor.connectProject("guess-project",b),/선택 시간/);
  await monitor.connectProject(project,b);
  assert.equal(monitor.selection,null);assert.equal(f.discovered.length,3);
  assert.equal((await b.summary()).cloud.projectName,"Translation team");
  assert.deepEqual(f.events,[400,200]);assert(f.closed());
  assert.equal(f.tokens[0].get("code"),"once");assert(f.tokens[0].get("code_verifier"));assert(!f.files.get(b.file).includes("monitor-secret"));
  assert.equal(f.secrets.get("drive-token"),"untouched");
  assert.equal(f.reads[0].searchParams.get("interval.startTime"),"2026-10-31T15:00:00.000Z");
  assert.equal(f.reads[0].searchParams.get("interval.endTime"),"2026-11-20T06:12:00.000Z");
  assert(f.reads[0].searchParams.get("filter").includes(`metric.labels.quota_metric = "${metric}"`));
  assert.equal((await b.summary()).total,70);
  await b.translate(f.api,"a".repeat(20),"auto","ko");
  await assert.rejects(b.translate(f.api,"b".repeat(11),"auto","ko"),/월 번역 한도 초과/);
  assert.equal((await b.summary()).total,90);
  assert.equal(f.reads.length,1,"bursts use the verified snapshot");
  assert.equal(f.calls.length,1);
  b.dispose();b=f.create();
  await assert.rejects(b.translate(f.api,"b".repeat(11),"auto","ko"),/월 번역 한도 초과/);
  assert.equal(f.tokens.at(-1).get("grant_type"),"refresh_token");
  f.advance(8*60_000);f.setResponse(response([90]));
  await b.refreshCloud(true);
  assert.equal((await b.summary()).cloudPending,0);
  assert.equal((await b.summary()).total,90,"confirmed request is not counted twice");
  const mixed=await Promise.allSettled([b.translate(f.api,"123456","auto","ko"),b.translate(f.api,"123456","auto","ko")]);
  assert.equal(mixed.filter(r=>r.status==="fulfilled").length,1);
  f.advance(61_000);f.setResponse({status:403,json:{error:{message:"secret must not be shown"}}});
  await assert.rejects(b.translate(f.api,"a","auto","ko"),e=>/Cloud 사용량 조회를 Google이 거부/.test(e.message)&&!/secret/.test(e.message));
  const disabled=f.c.cloudError({status:403,json:{error:{message:"private",details:[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",domain:"googleapis.com",reason:"SERVICE_DISABLED",metadata:{service:"cloudresourcemanager.googleapis.com",consumer:"projects/123",activationUrl:"https://bad.invalid"}}]}}},"프로젝트 목록","cloudresourcemanager.googleapis.com");
  assert.match(disabled.message,/꺼져 있습니다/);assert.equal(disabled.actionUrl,"https://console.cloud.google.com/apis/library/cloudresourcemanager.googleapis.com?project=123");assert(!disabled.message.includes("private"));
  assert.match(disabled.message,/Google 오류 코드: SERVICE_DISABLED/);
  assert.equal(disabled.setup.projectNumber,"123");
  assert.equal(f.calls.length,2);
  await b.disconnectCloud();assert.equal((await b.summary()).baselineKnown,false);
  assert.equal(f.secrets.size,1);
  b.dispose();
  f=setup();b=f.budget;f.setGrant("https://www.googleapis.com/auth/drive.readonly");
  await assert.rejects(b.getMonitor().beginProjectSelection(b),/읽을 권한/);
  assert.equal(f.secrets.size,1);assert.equal(f.reads.length,0);b.dispose();
  const disabledResponse=consumer=>({status:403,json:{error:{message:"Do not echo a raw server message",details:[{
    "@type":"type.googleapis.com/google.rpc.ErrorInfo",domain:"googleapis.com",reason:"SERVICE_DISABLED",
    metadata:{service:"cloudresourcemanager.googleapis.com",consumer,activationUrl:"https://example.invalid/untrusted"}
  }]}}});
  f=setup();b=f.budget;f.setProjectError(disabledResponse("projects/123456"));
  await assert.rejects(b.getMonitor().beginProjectSelection(b),/Cloud Resource Manager API.*꺼져 있습니다/);
  const guide=f.returnPages.at(-1);
  assert.match(guide,/Google Cloud 콘솔 열기/);
  assert.match(guide,/<code>SERVICE_DISABLED<\/code>/);
  assert.match(guide,/console\.cloud\.google\.com\/apis\/library\/cloudresourcemanager\.googleapis\.com\?project=123456/);
  assert.match(guide,/프로젝트 관리자에게 요청/);
  assert.doesNotMatch(guide,/example\.invalid|raw server message|code=once|monitor-secret|setTimeout\(/);
  assert.equal(f.secrets.size,1);assert.equal(f.reads.length,0);b.dispose();
  f=setup();b=f.budget;f.setProjectError(disabledResponse("projects/123\"><img>"));
  await assert.rejects(b.getMonitor().beginProjectSelection(b),/꺼져 있습니다/);
  assert.match(f.returnPages.at(-1),/Google 연결 설정 파일을 만든 프로젝트/);
  assert.doesNotMatch(f.returnPages.at(-1),/project=123|<img>/);
  b.dispose();
  f=setup();b=f.budget;await b.getMonitor().beginProjectSelection(b);
  f.setResponse({status:403,json:{error:{
    status:"PERMISSION_DENIED",message:"Raw private account name and access token",
    details:[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",domain:"monitoring.googleapis.com",reason:"USER_PROJECT_DENIED",
      metadata:{consumer:"projects/987654321",permission:"private-metadata",token:"private-token"}}]
  }}});
  await assert.rejects(b.getMonitor().connectProject(project,b),e=>{
    assert.equal(e.googleErrorCode,"USER_PROJECT_DENIED");assert.match(e.message,/Google 오류 코드: USER_PROJECT_DENIED/);
    assert.doesNotMatch(e.message,/Raw|private|987654321/);return true;
  });
  assert.equal(f.secrets.size,1);assert.equal((await b.summary()).baselineKnown,false);b.dispose();
  const legacy=f.c.cloudError({status:403,json:{error:{status:"PERMISSION_DENIED",errors:[{reason:"forbidden"},{reason:"insufficientPermissions"}]}}},"Cloud 사용량","monitoring.googleapis.com");
  assert.equal(legacy.googleErrorCode,"insufficientPermissions");
  const onlyStatus=f.c.cloudError({status:403,json:{error:{status:"PERMISSION_DENIED",message:"Raw hidden message",
    details:[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",domain:"googleapis.com",reason:"SENTINEL://PRIVATE-CREDENTIAL"}],errors:[{reason:"token/hidden"}]
  }}},"Cloud 사용량","monitoring.googleapis.com");
  assert.equal(onlyStatus.googleErrorCode,"");assert.match(onlyStatus.message,/Google 상태 코드: PERMISSION_DENIED \(세부 코드 없음\)/);
  assert.doesNotMatch(onlyStatus.message,/SENTINEL|hidden|PRIVATE/);
  const noDetails=f.c.cloudError({status:403,get json(){throw Error("Malformed private body")}},"Cloud 사용량","monitoring.googleapis.com");
  assert.match(noDetails.message,/Google이 상세 오류 코드를 반환하지 않았습니다/);assert.doesNotMatch(noDetails.message,/private body/);
  f=setup();
  b=f.budget;await b.setBaseline(19,"2026-11");await b.getMonitor().beginProjectSelection(b);
  f.setQuotas([{...f.quota,displayName:"Custom model characters per day"}]);
  await assert.rejects(b.getMonitor().connectProject(project,b),/일반 번역 문자/);
  assert.equal(f.secrets.size,1);assert.equal((await b.summary()).total,19);assert.equal(f.reads.length,0);
  f.setQuotas([f.quota]);f.setResponse({status:200,json:{}});
  await assert.rejects(b.getMonitor().connectProject(project,b),/이전 사용량은 그대로 유지/);
  assert.equal((await b.summary()).total,19);assert.equal(f.secrets.size,1);
  await b.setBaseline(0,"2026-11");
  await b.getMonitor().connectProject(project,b);
  assert.equal((await b.summary()).total,0,"a verified metric may not have activity yet");
  assert.equal(f.c.pick([{...f.quota,displayName:"General model characters per day"},{...f.quota,displayName:"General model characters per day",metric:"translate.googleapis.com/other"}]),null,"ambiguous quota cannot be guessed");
  assert.equal(f.c.pick([{...f.quota,displayName:"General model characters per month",consumerQuotaLimits:[]}]),null);
  b.dispose();
  await assert.rejects(f.c.read(cfg,"token","2026-11",now,async()=>response([1],{project_id:"foreign-project"})),/일치하지 않습니다/);
  await assert.rejects(f.c.read(cfg,"token","2026-11",now,async()=>({status:200,json:{executionErrors:[{}]}})),/완전하게/);
  const paged=await f.c.read(cfg,"token","2026-11",now,async ({url})=>new URL(url).searchParams.has("pageToken")?response([15]):{status:200,json:{...response([10,20]).json,nextPageToken:"next"}});
  assert.equal(paged.chars,45);
  console.log("Cloud Translation usage: read-only OAuth, project discovery and pick, automatic quota selection, pagination, KST boundary, persisted reservations, concurrency, reconciliation and fail-closed reads passed.");
})().catch(error=>{console.error(error);process.exit(1)});
