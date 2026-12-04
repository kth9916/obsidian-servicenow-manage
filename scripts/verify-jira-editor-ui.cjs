// Offline Chromium fixture using the actual Jira editor and common date control.
const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
(async()=>{
  const browser=await chromium.launch({headless:true}),page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
  try{
    page.on("pageerror",e=>errors.push(e.message));
    await page.setContent('<main class="modal snm-jira-modal"><h2>Jira 업무 정보 수정</h2><div id="status" role="status"></div><section class="snm-jira-scroll" id="body"></section><footer class="snm-jira-footer" id="footer">닫기</footer></main>');
    await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,"../styles.css"),"utf8")});
    await page.addStyleTag({content:'body{margin:0;background:#eee;font:14px "Malgun Gothic",sans-serif;--background-primary:#fff;--background-secondary:#edeaf3;--background-primary-alt:#f6f4f8;--interactive-accent:#7651c8;--background-modifier-border:#ddd;--text-muted:#666;--font-ui-medium:15px;--font-ui-small:13px;--font-ui-smaller:12px} .modal{box-sizing:border-box;background:#fff;position:absolute;inset:12px;max-width:none!important;width:auto!important;height:auto!important;max-height:none!important;display:flex;flex-direction:column;padding:15px;border-radius:12px} #body{flex:1;min-height:0;overflow:auto} button,input,select{box-sizing:border-box;padding:7px;border:1px solid #ccc;border-radius:6px;background:white;color:#222;font:inherit} button{cursor:pointer}.mod-cta{background:#7764db;color:white}button:disabled{opacity:.5}#footer{flex:none;border-top:1px solid #ddd;padding-top:10px}'});
    const source=fs.readFileSync(path.join(__dirname,"../resources/jira-workspace.js"),"utf8");
    const main=fs.readFileSync(path.join(__dirname,"../main.js"),"utf8"),date=main.slice(main.indexOf("function installDateTimeNowControls(")).match(/^[^]*?\r?\n\}/)?.[0];
    await page.addScriptTag({content:[
      'window.Modal=class{};window.MarkdownRenderChild=class{};const localIsoDateTime=()=>"2026-12-04T10:20";',
      'HTMLElement.prototype.createEl=function(tag,o={}){const e=document.createElement(tag);if(o.text)e.textContent=o.text;if(o.cls)e.className=o.cls;if(o.value!==undefined)e.value=o.value;for(const [k,v] of Object.entries(o.attr||{}))e.setAttribute(k,v);this.append(e);return e};',
      'HTMLElement.prototype.createDiv=function(o){return this.createEl("div",o)};HTMLElement.prototype.createSpan=function(o){return this.createEl("span",o)};HTMLElement.prototype.setText=function(t){this.textContent=t};HTMLElement.prototype.empty=function(){this.replaceChildren()};',
      source,date,
      'const root={site:"https://example.atlassian.net",id:"1",key:"EXAMPLE-1",title:"Epic with a long title that can wrap without widening the modal",status:"Planned",pic:"User A",reporter:"User B",start:"2026-12-07",due:"2026-12-11"};',
      'const child={...root,id:"2",key:"EXAMPLE-2",title:"Integration Test",level:-1,status:"Backlog"};',
      'const other={...child,id:"3",key:"EXAMPLE-3",pic:"User C"};',
      'let bundle={root,issues:[root,child,other]},readOnly=false,mode="normal";',
      'const writes=[],loads=[];window.writes=writes;window.loads=loads;',
      'const view=Object.create(JiraWorkspaceModal.prototype);',
      'Object.assign(view,{app:{},tab:"change",ticket:"CR0000000",plugin:{},bundle,body:document.querySelector("#body"),footer:document.querySelector("#footer"),status:document.querySelector("#status"),manager:{connection:{prefs:{site:root.site},hasWriteAccess:()=>!readOnly},',
      'statusChoices:async key=>{loads.push(key);const issue=bundle.issues.find(i=>i.key===key);if(mode==="error")throw Error("fixture connection failure");return {issue,from:{name:issue.status},choices:mode==="empty"?[]:[{id:"21",label:"Development In Progress",to:{name:"Development In Progress"},block:""},{id:"31",label:"Done",to:{name:"Done"},block:"required"}]}},',
      'editSnapshot:async key=>{const issue=bundle.issues.find(i=>i.key===key);return {site:root.site,key,title:issue.title,labels:{assignee:"담당자",reporter:"보고자",duedate:"기한",customfield_10001:"Plan Start Date"},values:{assignee:{accountId:"user-a",displayName:issue.pic},reporter:{accountId:"user-b",displayName:issue.reporter},duedate:issue.due,customfield_10001:issue.start},editable:{assignee:true,reporter:true,duedate:true,customfield_10001:true},metadata:{reporter:{required:true}},startId:"customfield_10001"}},',
      'mentionUsers:async()=>[{accountId:"user-c",displayName:"User C"}],prepareChange:async(t,k,kind,payload)=>({k,kind,payload}),',
      'prepareDetails:async(t,k,s,d)=>[{k,kind:"fields",payload:jiraEditChanges(s,d)}],',
      'applyChange:async review=>{writes.push(review);const update=bundle.issues.find(i=>i.key===review.k);if(review.kind==="status")update.status=review.payload.statusChoice.to.name;else{update.pic="User C";if(review.payload.duedate)update.due=review.payload.duedate;}return {bundle}},read:async()=>bundle},',
      'async action(fn){if(this.busy)return;try{this.busy=true;await fn()}finally{this.busy=false}},draw(){this.body.empty();this.drawChange()}});',
      'window.resetView=(value,ro)=>{mode=value;readOnly=ro;view.changeTarget=null;view.changeQuery="";view.draw()};',
      'installDateTimeNowControls(document);view.draw();'
    ].join("\n")});
    const search=page.getByRole("searchbox",{name:"수정할 Jira 업무 검색"});
    const row=key=>page.locator(".snm-jira-work-row").filter({has:page.getByText(key,{exact:true})});
    const status=key=>row(key).locator(".snm-jira-row-status");
    const detail=key=>row(key).getByRole("button",{name:key+" · 상세 수정",exact:true});
    const save=page.getByRole("button",{name:"Jira에 저장",exact:true});
    assert.equal(await page.locator(".snm-jira-work-row:visible").count(),3);
    assert(await row("EXAMPLE-2").getByText("2026-12-07",{exact:true}).isVisible());
    assert.deepEqual(await page.evaluate(()=>loads),[]);
    await search.fill("example-3 integration");assert.equal(await page.locator(".snm-jira-work-row:visible").count(),1);
    await search.fill("");await status("EXAMPLE-2").click();
    const select=page.getByRole("combobox",{name:"변경할 상태"});
    await select.waitFor();assert(await save.isDisabled());
    assert(await select.locator("option[value='31']").evaluate(e=>e.disabled));
    assert.equal(await page.evaluate(()=>writes.length),0);
    await select.selectOption("21");assert(await save.isEnabled());assert.equal(await page.evaluate(()=>writes.length),0);
    await save.click();await status("EXAMPLE-2").getByText("Development In Progress").waitFor();
    assert.equal(await status("EXAMPLE-3").locator("span").first().textContent(),"Backlog");
    assert.equal(await page.evaluate(()=>writes[0].k),"EXAMPLE-2");
    await detail("EXAMPLE-2").click();
    await page.getByRole("searchbox",{name:"담당자 검색",exact:true}).fill("User");
    await page.getByRole("button",{name:"User C · user-c"}).click();
    await page.locator(".snm-jira-edit-grid input[type=date]").last().fill("2026-12-14");
    await detail("EXAMPLE-3").click();await detail("EXAMPLE-2").click();
    await page.getByText("미저장 변경 2개").waitFor();
    const out=path.resolve(process.argv[2]||path.join(os.tmpdir(),"snm-jira-table-qa"));fs.mkdirSync(out,{recursive:true});
    for(const [width,height] of [[1440,900],[820,650],[480,720],[360,580]]){
      await page.setViewportSize({width,height});await save.scrollIntoViewIfNeeded();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector("#body").scrollWidth<=document.querySelector("#body").clientWidth),"no modal horizontal overflow "+width);
      const r=await save.boundingBox();assert(r.x>=0&&r.x+r.width<=width&&r.y>=0&&r.y+r.height<=height,"row save visible "+width);
      await page.screenshot({path:path.join(out,width+".png")});
    }
    await save.click();await row("EXAMPLE-2").getByText("2026-12-14",{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>writes[1].payload),{assignee:{accountId:"user-c"},duedate:"2026-12-14"});
    await page.evaluate(()=>resetView("empty",false));await status("EXAMPLE-2").click();
    assert(await page.getByText("현재 계정으로 이 업무에서 변경할 수 있는 다른 상태가 없습니다.").isVisible());
    assert.equal(await save.count(),0);
    await page.evaluate(()=>resetView("error",false));await status("EXAMPLE-2").click();await page.getByRole("button",{name:"다시 시도"}).waitFor();
    await page.evaluate(()=>resetView("normal",true));assert.equal(await page.locator(".snm-jira-row-status").count(),0);assert.equal(await page.locator(".snm-jira-work-row:visible").count(),3);
    assert.deepEqual(errors,[]);console.log("Jira table browser checks passed: focusable rows, search, status-only save, blocked transition, independent details draft and safe responsive layout. "+out);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
