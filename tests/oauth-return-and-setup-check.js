const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), crypto = require("node:crypto");
const source = fs.readFileSync("main.js", "utf8");
const between = (from, to) => { const a=source.indexOf(from), b=source.indexOf(to,a+from.length); assert(a>=0&&b>a); return source.slice(a,b); };
const methods = between("  async connectGoogleDrive() {", "  async googleTokenRequest(params) {") + between("  async exchangeGoogleAuthorizationCode(code, pending) {", "  async validGoogleAccessToken() {") + between("  publishOAuthProgress(service, kind, message) {", "  ticketActivityStorePath()");
const scopes={full:"https://www.googleapis.com/auth/drive.readonly",limited:"https://www.googleapis.com/auth/drive.metadata.readonly"};
const ui = between("// BEGIN OAUTH RETURN UI","// END OAUTH RETURN UI");
const scroll=between("function capturePluginSettingsScroll(containerEl)","class WorkNotesSettingTab");

const fixture = (authorizationScope=scopes.full) => {
  const requests=[],opened=[],notices=[],renders=[],secrets=new Map([["access","previous-access"],["refresh","previous-refresh"]]);
  let server,finishDrive,failSave=false;
  const host={
    crypto,URL,URLSearchParams,Buffer,setTimeout,clearTimeout,localIsoDateTime:()=>"now",GOOGLE_ACCESS_TOKEN_KEY:"access",GOOGLE_REFRESH_TOKEN_KEY:"refresh",
    Notice:class { constructor(message){notices.push(message)} },
    http:{createServer:cb=>server={cb,once(){},close(){this.closed=true},listen(port,address,done){assert.equal(port,42814);assert.equal(address,"127.0.0.1");done()}}},
    shell:{openExternal:async value=>{opened.push(new URL(value))}},
    googleDriveVerificationRequest:async options=>{
      requests.push(options);
      if(options.url.endsWith("/token"))return {status:200,json:{access_token:"new-access",refresh_token:"new-refresh",expires_in:3600,scope:authorizationScope}};
      return new Promise(resolve=>{finishDrive=resolve});
    }
  };
  const c=vm.createContext(host);
  vm.runInContext(ui+scroll+"\nthis.Drive=class {"+methods+"};this.capture=capturePluginSettingsScroll;this.returnPage=sendOAuthReturn;",c);
  const drive=new c.Drive();
  Object.assign(drive,{
    settings:{googleGrantedScopes:scopes.limited,googleDriveContentAccess:false},googleOAuthCredentials:()=>({clientId:"sample-client",clientSecret:"sample-secret"}),
    getSecret:key=>secrets.get(key)||"",setSecret:(key,value)=>secrets.set(key,value),deleteSecret:key=>secrets.delete(key),
    savePluginData:async()=>{if(failSave)throw Error("secret provider output")},
    hasGoogleDriveDownloadScope:value=>value===scopes.full,getGooglePermissionInfo:()=>({hasDownloadPermission:drive.settings.googleDriveContentAccess}),
    setupWizardModal:{step:4,render(){renders.push(drive.oauthProgress.drive.kind)}}
  });
  const call=(state,record,query="code=private-auth-code")=>server.cb({method:"GET",headers:{host:"127.0.0.1:42814"},url:"/oauth/callback?"+query+"&state="+state},{writeHead(status,headers){record.status=status;record.headers=headers},end(html){record.html=html}});
  return {c,drive,secrets,requests,opened,notices,renders,call,finish:v=>finishDrive(v),rejectSave:()=>failSave=true};
};

(async()=>{
  const f=fixture();
  await f.drive.connectGoogleDrive();
  const state=f.opened[0].searchParams.get("state"),bad={};
  await f.call("bad-state",bad);
  assert.equal(bad.status,403);assert.equal(f.requests.length,0);
  const browser={},pending=f.call(state,browser);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.drive.oauthProgress.drive.kind,"pending");
  assert.equal(browser.html,undefined,"browser must not show success before account check");
  assert.equal(f.secrets.get("access"),"previous-access");
  const account = ["example", "example.invalid"].join("@");
  f.finish({status:200,json:{user:{emailAddress:account}}});await pending;
  assert.equal(f.drive.oauthProgress.drive.kind,"success");
  assert.equal(f.secrets.get("access"),"new-access");
  assert.deepEqual(f.renders,["pending","pending","success"]);
  assert.match(browser.html,/연결 확인 완료/);assert.match(browser.html,/obsidian:\/\/snm-auth-return/);
  for(const secret of ["private-auth-code","new-access","new-refresh",account,"sample-secret"])assert(!browser.html.includes(secret));
  assert.match(browser.headers["Content-Security-Policy"],/default-src 'none'/);
  assert.match(browser.html,/window.close\(\)/);

  for(const [kind, scope, response, failSave] of [["next",scopes.limited,{status:200,json:{user:{}}},false],["error",scopes.full,{status:403,json:{}},false],["error",scopes.full,{status:200,json:{user:{}}},true]]){
    const g=fixture(scope);await g.drive.connectGoogleDrive();
    const page={},job=g.call(g.opened[0].searchParams.get("state"),page);
    await new Promise(resolve=>setImmediate(resolve));if(failSave)g.rejectSave();g.finish(response);await job;
    assert.equal(g.drive.oauthProgress.drive.kind,kind);
    assert.doesNotMatch(page.html,/연결 확인 완료/);
    if(kind==="error"){assert.equal(g.secrets.get("refresh"),"previous-refresh");assert.equal(g.drive.settings.googleGrantedScopes,scopes.limited);}
  }
  const canceled=fixture();await canceled.drive.connectGoogleDrive();
  await canceled.call(canceled.opened[0].searchParams.get("state"),{},"error=access_denied");
  assert.equal(canceled.drive.oauthProgress.drive.kind,"error");assert.equal(canceled.requests.length,0);
  const malicious={};f.c.returnPage({writeHead(){},end(html){malicious.html=html}},"<test>","error","<img src=x>");
  assert.match(malicious.html,/&lt;img src=x&gt;/);assert.doesNotMatch(malicious.html,/<img/);

  const outer={scrollTop:740,scrollLeft:0,isConnected:true},inner={scrollTop:120,scrollLeft:5,parentElement:outer,isConnected:true};
  const restore=f.c.capture(inner);outer.scrollTop=0;inner.scrollTop=0;inner.scrollLeft=0;restore();
  assert.equal(outer.scrollTop,740);assert.equal(inner.scrollTop,120);assert.equal(inner.scrollLeft,5);
  const daily=between('      .setName("티켓 상태 하루 1회 자동 갱신")','      .setName("워킹노트 자동 갱신")');
  assert(!daily.includes("this.display()"));assert(daily.includes("statusSyncTime?.setDisabled(!value)"));
  console.log("OAuth return + setup: post-verification Drive outcomes, modal refresh, scope denial, storage rollback, callback validation and nested scroll restoration passed.");
})().catch(error=>{console.error(error);process.exitCode=1});
