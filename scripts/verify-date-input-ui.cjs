// Chromium layout check against the native picker and Obsidian's leading-icon rule.
const {chromium}=require("playwright"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
const main=fs.readFileSync(path.join(__dirname,"../main.js"),"utf8"),style=fs.readFileSync(path.join(__dirname,"../styles.css"),"utf8");
const controller=main.slice(main.indexOf("function installDateTimeNowControls(")).match(/^[^]*?\r?\n\}/)[0];
const out=path.resolve(process.argv[2]||path.join(os.tmpdir(),"snm-date-control-qa"));
const fixture=[
  ['modal snm-jira-modal','Jira issue details','date','2026-11-30'],
  ['modal snm-jira-modal','Jira comment period','date',''],
  ['clt-sn-root','ServiceNow work note period','date','2026-12-04'],
  ['opus-dashboard','To-Do board period','date','2026-12-04'],
  ['opus-modal-backdrop','Jira weekly export','date',''],
  ['clt-sn-ticket-status','Ticket last checked','datetime-local','2026-12-04T11:30'],
  ['modal clt-todo-detail-modal','To-Do due date and time','pair','2026-12-04'],
  ['snm-todo-waiting-editor','To-Do follow-up date','datetime-local','2026-12-07T08:00'],
  ['unrelated','Other Obsidian input','date','2026-12-04']
];
function uaNodes(n){return [n,...[...(n.children||[]),...(n.shadowRoots||[]),...(n.pseudoElements||[])].flatMap(uaNodes)];}
(async()=>{
  const browser=await chromium.launch({headless:true}),page=await browser.newPage({locale:"ko-KR"});
  try{
    await page.setContent('<main>'+fixture.map(([klass,label,kind,value],i)=>'<section class="'+klass+' fixture"><label>'+label+
      (kind==="pair"?'<span class="clt-todo-due-fields"><input id="d'+i+'" type="date" value="'+value+'"><input id="time" type="time" value="11:30"></span>':
       '<input id="d'+i+'" type="'+kind+'" value="'+value+'">')+'</label></section>').join("")+'</main>');
    await page.addStyleTag({content:`
      body{margin:0;font:15px Arial,sans-serif;--size-4-1:4px;--font-ui-smaller:12px;}
      main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:14px;padding:12px}
      .fixture,.fixture.modal{position:static!important;inset:auto!important;width:auto!important;height:auto!important;max-height:none!important;display:block!important;min-width:0;background:#fafafa;border:1px solid #ddd;border-radius:8px;padding:12px;}
      .fixture label{display:flex;flex-direction:column;min-width:0;gap:5px;}
      input,button{box-sizing:border-box;border:1px solid #c6c7cd;border-radius:4px;padding:6px;font:inherit;background:#fff;color:#222;height:34px;}
      input[type="date"]:not([disabled="true"])::-webkit-calendar-picker-indicator,input[type="datetime-local"]:not([disabled="true"])::-webkit-calendar-picker-indicator{position:absolute;left:var(--size-4-1);right:auto;opacity:.5;}
    `});
    await page.addStyleTag({content:style});
    await page.addScriptTag({content:'let testLanguage="ko";const interfaceLocaleTag=l=>({ko:"ko-KR",en:"en-US",vi:"vi-VN"})[l],interfaceCaption=(l,k)=>({"날짜 선택":{ko:k,en:"Choose a date",vi:"Chọn ngày"}}[k]?.[l]||k);const localIsoDateTime=()=>"2026-12-09T13:45";'+controller+';window.enhancer=installDateTimeNowControls(document,()=>testLanguage);window.language=l=>{testLanguage=l;enhancer.refreshLanguage()};'});
    const client=await page.context().newCDPSession(page);await client.send("DOM.enable");
    const ids=[...Array(fixture.length-1)].map((_,i)=>"d"+i).concat("time");
    async function verify(id){
      const loc=page.locator("#"+id);
      assert.equal(await loc.getAttribute("data-snm-native-picker"),"",id);
      const {result}=await client.send("Runtime.evaluate",{expression:'document.getElementById('+JSON.stringify(id)+')'});
      const {node}=await client.send("DOM.describeNode",{objectId:result.objectId,depth:12,pierce:true});
      const nodes=uaNodes(node);
      const icon=nodes.find(el=>el.attributes?.includes("-webkit-calendar-picker-indicator"));
      assert(icon,"native calendar or clock indicator "+id);
      const {model:iconModel}=await client.send("DOM.getBoxModel",{backendNodeId:icon.backendNodeId});
      const {model:field}=await client.send("DOM.getBoxModel",{backendNodeId:node.backendNodeId});
      assert(iconModel.border[0]>field.content[2],"reserved text area before icon "+id);
      assert(iconModel.border[2]<=field.border[2],"picker stays inside input "+id);
      const caption=await loc.evaluate(el=>{const s=getComputedStyle(el,"::before");return {right:s.right,value:el.dataset.snmDateCaption}});
      if(id!=="time"){assert(caption.value,id);assert(parseFloat(caption.right)>=field.border[2]-iconModel.border[0],"caption stops before icon "+id);}
    }
    fs.mkdirSync(out,{recursive:true});
    for(const [language,width] of [["ko",1400],["en",765],["vi",480],["ko",360]]){
      await page.setViewportSize({width,height:900});await page.evaluate(l=>window.language(l),language);
      for(const id of ids)await verify(id);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"no horizontal page overflow "+width);
      await page.screenshot({path:path.join(out,language+"-"+width+".png"),fullPage:true});
    }
    const paired=page.locator("#d6");await paired.locator("..").getByRole("button").click();
    assert.equal(await paired.inputValue(),"2026-12-09");assert.equal(await page.locator("#time").inputValue(),"13:45");
    assert.equal(await page.locator("#d8").getAttribute("data-snm-native-picker"),null);
    await page.evaluate(()=>enhancer());
    assert.equal(await paired.getAttribute("data-snm-native-picker"),null);
    console.log("Native calendar/clock placement checked in Chromium for Jira edit and comments, work notes, board, export, ticket status, To-Do due/follow-up, and 3 languages. "+out);
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
