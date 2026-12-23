const assert = require("node:assert/strict");
const src = require("fs").readFileSync(require("path").join(__dirname, "../main.js"), "utf8");
class TFile {
  constructor(path) { this.path = path; this.parent = {path:path.slice(0,path.lastIndexOf("/"))}; this.extension = "md"; }
}
const methods = "ticketTree ticketLocations ticketGroupPicker groupText ticketFolder rootTicketIdFromPathStructure rootTicketIdFromFile rootTicketFile rootTicketFiles ticketIdFromAssetsPath isManagedMeetingFile createTicketNote createLocatedTicket".split(" ");
methods.push("matchesTicketGroup", "ticketGroupFilter");
const code = methods.map(name => {
  const i = src.search(new RegExp("^  (?:async )?" + name + "\\(", "m"));
  assert(i >= 0, name);
  return src.slice(i, src.indexOf("\n  }", i) + 4);
}).join(",\n");
const p = Function("TFile","normalizePath","normalizeTicketId","Notice","ticketCategory","safeFileName","localIsoDateTime","planTicketPropertyRename","repairTemplatePlaceholders","defaultTicketTemplate","fillTemplate","return ({" + code + "})")(
  TFile,x=>x,x=>x,class {},id=>id.slice(0,2),s=>s.replaceAll("/","_"),()=>"2026-12-24",()=>({text:""}),()=>{},()=>"",()=>"" );
const root = "Space/티켓", files = [], opened = [], made = [];
const tree = {children:[]};
Object.assign(p, {
  settings:{}, ticketsFolder:()=>root, generalMeetingsFolder:()=>"Space/회의록",
  app:{vault:{getMarkdownFiles:()=>files, getAbstractFileByPath:path=>path===root ? tree : null,
    create:async path=>{ const f=new TFile(path); files.push(f);return f; }},
    metadataCache:{getFileCache:f=>({frontmatter:{id:f.path.split("/").at(-2),category:"CR"}})},
    workspace:{getLeaf:()=>({openFile:f=>opened.push(f)})}},
  ensureWorkspaceScaffold:async()=>{},ensureFolder:async path=>made.push(path),
  readTemplate:async()=>"",ticketTemplatePath:()=>"", autoLinking:new Set(),pendingNewTicketFiles:new Set(),
  ensureRootTicketIdentity:async()=>{}, initializeNewTicket:async()=>true,savePluginData:async()=>{}
});
(async()=>{
  assert.equal(p.ticketGroupPicker(null)().group,"");
  const folder = (path,children=[])=>({path:root+"/"+path,name:path.split("/").pop(),children});
  tree.children.push(folder("BKG-M"),folder("EBKG",[folder("EBKG/API")]),folder("CR1",[folder("CR1/assets")]));
  assert.deepEqual(p.ticketTree().groups,["BKG-M","EBKG","EBKG/API"]);
  files.push(new TFile(root+"/CR1/CR1.md"),new TFile(root+"/CR1/assets/CR9/CR9.md"));
  assert.equal(p.ticketFolder("CR1"),root+"/CR1");
  assert.equal(p.rootTicketFiles().length,1);
  await p.createTicketNote("CR2",{group:"EBKG/API",child:"Web",remember:true});
  const base=root+"/EBKG/API/Web/CR2";
  assert.equal(p.settings.lastTicketGroup,"EBKG/API/Web");
  assert.deepEqual(made,[base,base+"/assets",base+"/회의록"]);
  assert.equal(p.ticketFolder("CR2"),base);
  assert(p.matchesTicketGroup("CR2","EBKG"));
  assert(p.matchesTicketGroup("CR2","EBKG/API"));
  assert(!p.matchesTicketGroup("CR2","EBKG/A"));
  assert(!p.matchesTicketGroup("CR2","/"));
  assert(p.matchesTicketGroup("CR1","/"));
  assert(p.matchesTicketGroup("","/"));
  assert(!p.matchesTicketGroup("","EBKG"));
  assert(p.matchesTicketGroup("CR1",""));
  const doc = { createElement: () => ({style:{}, options:[], setAttribute(){},
    appendChild(item){this.options.push(item);}, addEventListener(event, fn){this.change=fn;} }) };
  const host = {ownerDocument:doc, appendChild(){}};
  for (const [locale, label] of [["ko","전체 분류"],["en","All folders"],["vi","Tất cả thư mục"]]) {
    p.settings.interfaceLanguage=locale;
    let changed;
    const select=p.ticketGroupFilter(host,"EBKG/API",value=>{changed=value;});
    assert.equal(select.options[0].textContent,label);
    assert.equal(select.value,"EBKG/API");
    select.value="BKG-M";select.change();
    assert.equal(changed,"BKG-M");
    assert.equal(p.ticketGroupFilter(host,"removed",()=>{}).value,"");
  }
  p.settings.interfaceLanguage="ko";
  assert.equal(p.ticketIdFromAssetsPath(base+"/assets/BS.pdf"),"CR2");
  assert(p.isManagedMeetingFile(new TFile(base+"/회의록/a.md")));
  await p.createTicketNote("CR2",{group:"BKG-M"});
  assert.equal(opened[0],opened[1]);
  assert.equal(files.length,3);
  await assert.rejects(p.createTicketNote("CR3",{group:"../outside"}));
  await assert.rejects(p.createTicketNote("CR3",{child:"CR4"}));
  files[2]=new TFile(root+"/BKG-M/CR2/CR2.md");
  p.ticketIndex=null;
  assert.equal(p.ticketFolder("CR2"),root+"/BKG-M/CR2");
  assert.equal(p.ticketIdFromAssetsPath(base+"/assets/BS.pdf"),"");
  files.push(new TFile(base+"/CR2.md"));
  p.ticketIndex=null;
  assert.equal(p.rootTicketFile("CR2"),null);
  assert.equal(p.rootTicketFiles().length,1);
  await assert.rejects(p.createTicketNote("CR2"),/중복/);
  assert.throws(()=>p.ticketFolder("CR2"),/중복/);
  console.log("PASS ticket groups, nested creation, reuse, moves, duplicate blocking and asset/meeting paths");
})().catch(error=>{console.error(error);process.exitCode=1;});
