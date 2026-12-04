const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../resources/jira-workspace.js"),"utf8");
const context=vm.createContext({URL,Modal:class{},MarkdownRenderChild:class{},normalizeTicketId:v=>v});
vm.runInContext(source+";globalThis.Manager=JiraTicketWorkspace;",context);
const key="DEMO-11",ticket="CR0000000",site="https://example.atlassian.net";
const transition={id:"21",name:"Start integration test",to:{name:"In Progress"},hasScreen:false,isAvailable:true,fields:{}};
const make=()=>{
  const writes=[],permits=[],calls=[];
  const issue={key,id:"11",status:"Backlog",statusId:"100",due:"2026-12-12",title:"Integration Test"};
  let states=[transition],canWrite=true,writeResult={status:"In Progress",statusId:"200"};
  const connection={prefs:{site,cloudId:"demo"},hasWriteAccess:()=>canWrite,
    readTool:async(name,args)=>{calls.push({name,args});return states===null?[{unexpected:true}]:[{transitions:states}];},
    authorizeInteractiveWrite:(name,args)=>{const permit={};permits.push({name,args,permit});return permit;},
    writeTool:async(name,args,permit)=>{assert.equal(permit,permits.at(-1).permit);writes.push({name,args});Object.assign(issue,writeResult);return [];}
  };
  const m=new context.Manager({atlassianConnection:connection});
  const bundle={root:{id:"10",key:"DEMO-10",status:"Backlog"},issues:[{...issue,start:"2026-12-08",startReadFailed:false},{id:"13",key:"DEMO-13",status:"Backlog"}]};
  m.read=async()=>bundle;m.save=async()=>{};m.issue=async()=>({...issue});m.refreshAfterWrite=()=>Promise.resolve(bundle);
  return {m,bundle,issue,writes,permits,calls,setStages:s=>states=s,deny:()=>canWrite=false,deliver:v=>writeResult=v};
};
(async()=>{
  {
    const a=make();a.setStages([{...transition,id:"11",to:{name:"Backlog"}},transition,
      {...transition,id:"22",isAvailable:false,to:{name:"Disabled"}},
      {...transition,id:"23",hasScreen:true,fields:{resolution:{required:true}},to:{name:"Done"}},
      {...transition,id:"24",hasScreen:true,fields:undefined,to:{name:"Review"}},
      {...transition,id:"bad",to:{name:"Invalid"}}]);
    const {from,choices}=await a.m.statusChoices(key);
    assert.equal(JSON.stringify(choices.map(t=>[t.id,t.label,t.block])),JSON.stringify([["21","In Progress",""],["23","Done","required"],["24","Review","required"]]));
    assert.equal(a.calls[0].args.expand,"transitions.fields");
    const review=await a.m.prepareChange(ticket,key,"status",{transitionId:"21",statusChoice:{issueId:"11",from,to:choices[0].to}});
    assert.equal(review.expectedStatusId,"");assert.equal(review.expectedStatusName,"In Progress");
    assert.equal(review.after,"In Progress");assert.equal(a.writes.length,0);assert.equal(a.permits.length,0);
    await a.m.applyChange(review);
    assert.equal(a.writes.length,1);assert.equal(a.writes[0].name,"transitionJiraIssue");
    assert.equal(a.writes[0].args.issueIdOrKey,key);assert.equal(a.writes[0].args.transitionId,"21");
    assert.equal(a.bundle.issues[0].status,"In Progress");assert.equal(a.bundle.issues[0].start,"2026-12-08");
    assert.equal(a.bundle.issues[1].status,"Backlog");assert.equal(a.bundle.root.status,"Backlog");
    await assert.rejects(()=>a.m.applyChange(review),/만료/);assert.equal(a.writes.length,1);
  }
  {
    const a=make();a.setStages(null);await assert.rejects(()=>a.m.statusChoices(key),/반환하지/);
    a.setStages([]);assert.equal((await a.m.statusChoices(key)).choices.length,0);
    a.setStages([{...transition,hasScreen:true,fields:{resolution:{required:true}}}]);
    await assert.rejects(()=>a.m.prepareChange(ticket,key,"status",{transitionId:"21"}),/필수 입력/);assert.equal(a.writes.length,0);
  }
  {
    const a=make();const {from,choices}=await a.m.statusChoices(key);
    a.issue.status="Planned";a.issue.statusId="300";
    await assert.rejects(()=>a.m.prepareChange(ticket,key,"status",{transitionId:"21",statusChoice:{issueId:"11",from,to:choices[0].to}}),/바뀌었습니다/);
    const review=await a.m.prepareChange(ticket,key,"status",{transitionId:"21"});
    a.setStages([{...transition,to:{name:"Another status"}}]);await assert.rejects(()=>a.m.applyChange(review),/가능 여부/);assert.equal(a.writes.length,0);
  }
  {
    const a=make();const review=await a.m.prepareChange(ticket,key,"status",{transitionId:"21"});
    a.deliver({status:"Unexpected state",statusId:"300"});
    await assert.rejects(()=>a.m.applyChange(review),/보류/);
    assert.equal(a.writes.length,1);assert.equal(a.bundle.uncertainWrite.key,key);
    await assert.rejects(()=>a.m.applyChange(review),/만료/);assert.equal(a.writes.length,1);
  }
  {
    const a=make();a.setStages([{...transition,to:{id:"200",name:"In Progress"}}]);const review=await a.m.prepareChange(ticket,key,"status",{transitionId:"21"});
    a.deliver({status:"In Progress",statusId:"201"});await assert.rejects(()=>a.m.applyChange(review),/보류/);
    assert.equal(a.writes.length,1,"same title cannot hide a different known status ID");
    a.deny();await assert.rejects(()=>a.m.prepareChange(ticket,key,"status",{transitionId:"21"}));
    assert.equal(a.writes.length,1);
  }
  console.log("Jira workflow transitions: projected response without destination ID, allowed-only choices, extra required fields, no-op/current status, stale selection, confirmed row and single write with readback. No Jira requests.");
})().catch(error=>{console.error(error);process.exitCode=1});
