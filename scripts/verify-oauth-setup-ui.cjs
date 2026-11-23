const {chromium}=require("playwright"), fs=require("node:fs"), os=require("node:os"), path=require("node:path"), vm=require("node:vm"), assert=require("node:assert/strict"), crypto=require("node:crypto");
const source=fs.readFileSync("main.js","utf8"),css=fs.readFileSync("styles.css","utf8");
const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+a.length));
(async()=>{
  const browser=await chromium.launch({headless:true}),page=await browser.newPage();
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  const out=path.join(os.tmpdir(),"snm-auth-setup-ui");fs.mkdirSync(out,{recursive:true});
  await page.setContent("<main></main>");
  await page.addStyleTag({content:css});
  await page.addStyleTag({content:"body{background:#f7f4ec;margin:16px;font:15px system-ui;--text-muted:#555;--background-secondary:#eae6d8;--interactive-accent:#7352c8;--color-green:#087445;--color-red:#bd3435;--color-blue:#2262aa;--color-orange:#965900}main{max-width:620px;margin:auto}button{padding:6px 10px;font:inherit;white-space:normal}h2{font-size:18px}.test-dialog{margin-top:12px}.mod-cta{background:#7352c8;color:white}"});
  await page.addScriptTag({content:`
    HTMLElement.prototype.createEl=function(tag,o={}){const e=document.createElement(tag);if(o.text!==undefined)e.textContent=o.text;if(o.cls)e.className=o.cls;for(const [k,v] of Object.entries(o.attr||{}))e.setAttribute(k,v);this.append(e);return e};
    HTMLElement.prototype.createDiv=function(o){return this.createEl("div",o)};HTMLElement.prototype.createSpan=function(o){return this.createEl("span",o)};
    HTMLElement.prototype.setText=function(t){this.textContent=t};HTMLElement.prototype.empty=function(){this.replaceChildren()};HTMLElement.prototype.addClass=function(c){this.classList.add(c)};
    class Modal{constructor(){this.modalEl=document.createElement("section");this.modalEl.className="test-dialog";this.titleEl=this.modalEl.createEl("h2");this.contentEl=this.modalEl.createDiv()}open(){document.querySelector("main").append(this.modalEl);this.onOpen?.()}close(){this.modalEl.remove();this.onClose?.()}}
    const GOOGLE_CLIENT_SECRET_KEY="client",GOOGLE_REFRESH_TOKEN_KEY="refresh",GOOGLE_ACCESS_TOKEN_KEY="access";
    ${between("class FirstRunSetupModal extends Modal","function capturePluginSettingsScroll")}
    ${between("function askAtlassianEditing(","function renderAtlassianConnectionSettings")}
    const plugin={settings:{googleClientId:"test-client"},isReadingViewDefault:()=>true,getSecret:()=>"test",permission:false,
      getGooglePermissionInfo(){return {hasDownloadPermission:this.permission,needsReauth:!this.permission,badge:this.permission?"다운로드 권한 보유":"재인증 필요"}},
      connectGoogleDrive(){this.oauthProgress={drive:{kind:"pending",message:"Google Drive 권한을 확인하는 중입니다…"}};this.setupWizardModal.render()}};
    const wizard=new FirstRunSetupModal({},plugin);wizard.step=4;wizard.open();
    window.finishDrive=()=>{plugin.permission=true;plugin.oauthProgress={drive:{kind:"success",message:"Google Drive 인증 완료"}};wizard.render()};
    window.ask=()=>askAtlassianEditing({},value=>window.editChoice=value);
  `});
  await page.getByText("8단계 중 5단계",{exact:true}).waitFor();
  assert.equal(await page.locator("progress").getAttribute("value"),"5");
  assert.equal(await page.getByText("test-client",{exact:false}).count(),0);
  await page.getByRole("button",{name:"다운로드 권한 다시 승인",exact:true}).click();
  await page.getByRole("status").filter({hasText:"확인하는 중"}).waitFor();
  await page.evaluate(()=>window.finishDrive());
  await page.getByRole("status").filter({hasText:"인증 완료"}).waitFor();
  for(const width of [320,480,1024]){
    await page.setViewportSize({width,height:650});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),"wizard has no horizontal overflow");
  }
  await page.setViewportSize({width:480,height:650});await page.screenshot({path:path.join(out,"drive-step.png"),fullPage:true});
  await page.evaluate(()=>window.ask());await page.getByRole("button",{name:"읽기만 연결",exact:true}).click();assert.equal(await page.evaluate(()=>window.editChoice),false);
  await page.evaluate(()=>window.ask());await page.getByRole("button",{name:"Jira 편집도 사용",exact:true}).click();assert.equal(await page.evaluate(()=>window.editChoice),true);
  assert.deepEqual(errors,[]);

  const ctx=vm.createContext({crypto});vm.runInContext(between("// BEGIN OAUTH RETURN UI","// END OAUTH RETURN UI"),ctx);
  let content,headers;ctx.sendOAuthReturn({writeHead(_,h){headers=h},end(html){content=html}},"Google Cloud 사용량","error","프로젝트 목록 조회를 Google이 거부했습니다 (403).");
  await page.route("http://127.0.0.1:42899/**",route=>route.fulfill({status:200,headers,body:content}));
  await page.goto("http://127.0.0.1:42899/oauth/callback?code=synthetic");
  await page.getByRole("heading",{name:"연결 확인 필요",exact:true}).waitFor();
  assert.equal(await page.getByRole("link",{name:"Obsidian으로 돌아가기",exact:true}).getAttribute("href"),"obsidian://snm-auth-return");
  assert.equal(new URL(page.url()).search,"","callback credentials are cleared from the address bar");
  for(const width of [320,480,1024]){
    await page.setViewportSize({width,height:650});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),"return page has no horizontal overflow");
  }
  await page.setViewportSize({width:480,height:650});await page.screenshot({path:path.join(out,"browser-return.png")});
  assert.match(content, /setTimeout\(closeTab,12000\)/, "ordinary callback keeps its close timer");
  ctx.sendOAuthReturn({writeHead(_,h){headers=h},end(html){content=html}}, "Google Cloud 사용량", "error", "Disabled API", 200, {
    service:"cloudresourcemanager.googleapis.com", projectNumber:"123456789"
  });
  await page.goto("http://127.0.0.1:42899/oauth/callback?code=synthetic-guide");
  await page.getByRole("heading",{name:"연결하려면 API를 켜 주세요"}).waitFor();
  assert.equal(new URL(page.url()).search,"","guide also clears callback data from the address bar");
  const consoleLink=page.getByRole("link",{name:"Google Cloud 콘솔 열기"});
  assert.equal(await consoleLink.getAttribute("href"),"https://console.cloud.google.com/apis/library/cloudresourcemanager.googleapis.com?project=123456789");
  assert.equal(await consoleLink.getAttribute("target"),"_blank");
  assert.equal(await page.locator(".setup-guide li").count(),3);
  assert.equal(await page.getByRole("figure").locator("figcaption").count(),1);
  assert.equal(await page.getByRole("link",{name:"Obsidian으로 돌아가기"}).count(),1);
  assert.doesNotMatch(content, /setTimeout\(/, "guide must remain open");
  for(const width of [320,480,1024]){
    await page.setViewportSize({width,height:650});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),"guide has no horizontal overflow at "+width);
  }
  await page.setViewportSize({width:820,height:780});
  await page.screenshot({path:path.join(out,"cloud-setup-guide.png"),fullPage:true});
  await page.emulateMedia({colorScheme:"dark"});
  await page.setViewportSize({width:320,height:650});
  await page.screenshot({path:path.join(out,"cloud-setup-guide-dark-mobile.png"),fullPage:true});
  assert.deepEqual(errors,[]);
  await browser.close();console.log("Setup and OAuth browser checks passed: wizard, return pages, Cloud API recovery guide, dark mode and 320/480/1024px layouts. "+out);
})().catch(e=>{console.error(e);process.exit(1)});
