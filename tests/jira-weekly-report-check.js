const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
const dashboard = fs.readFileSync(path.join(root, "resources", "업무현황.md"), "utf8");
const fn = (source, name) => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?\\n\\}`, "m"))[0];
const method = name => main.match(new RegExp(`^  (?:async )?${name}\\([^]*?\\n  \\}`, "m"))[0].trimStart();
const core = ["normalizeJiraExportFields", "normalizeJiraWeeklyReport"].map(name => fn(main, name)).join("\n") +
  "\nreturn {" + ["getJiraExportFields", "saveJiraExportFields", "jiraWeeklyReportFolder", "saveJiraWeeklyReport", "readJiraWeeklyReport", "listJiraWeeklyReports"].map(method).join(",") + "};";
const newPlugin = () => new Function("crypto", "normalizePath", "PLUGIN_ID", "require", core)(crypto, path.posix.normalize, "servicenow-manage",
  name => name === "node:path" ? path.posix : { promises: { rename: adapter.rename } });
const helperNames = [
  "jiraExportRowKey", "jiraWikiCell", "jiraHtmlCell", "normalizeJiraDetailLines", "buildJiraExportPayload",
  "buildJiraCellTextPayload", "buildJiraJsonPayload", "restoreJiraExportFields", "captureJiraWeeklyRows", "buildSavedJiraReportPayload"
];
const html = s => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const helpers = new Function("escapeHtml", "escapeAttribute", "jiraExportValue",
  helperNames.map(name => fn(dashboard, name)).join("\n") + "\nreturn {" + helperNames.join(",") + "};")
  (html, html, (field, task, index) => task.jiraExportValues?.[field.key] ?? (field.key === "number" ? index + 1 : task[field.key]));

const files = new Map(), folders = new Set();
let rejectRename = false, rejectSettings = false, stored = {};
const adapter = {
  getBasePath: () => ".",
  exists: async file => files.has(file) || folders.has(file),
  mkdir: async folder => { folders.add(folder); },
  write: async (file, data) => { files.set(file, data); },
  rename: async (before, after) => { if (rejectRename) throw Error("rename failed"); files.set(after, files.get(before)); files.delete(before); },
  read: async file => { if (!files.has(file)) throw Error("not found"); return files.get(file); },
  remove: async file => { files.delete(file); },
  list: async folder => ({ files: [...files.keys()].filter(name => path.posix.dirname(name) === folder) })
};
function configured() {
  return Object.assign(newPlugin(), {
    manifest: { dir: ".custom/plugins/servicenow-manage" },
    app: { vault: { configDir: ".obsidian", adapter } }, settings: structuredClone(stored),
    savePluginData: async function () { if (rejectSettings) throw Error("disk full"); stored = structuredClone(this.settings); }
  });
}

async function checkArchiveUi(plugin, report) {
  const copied = [];
  const notices = [];
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.attrs = {}; this.textContent = ""; }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    appendChild(node) { this.append(node); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    setAttribute(key, value) { this.attrs[key] = value; }
    focus() { document.activeElement = this; }
    remove() { this.parent.children = this.parent.children.filter(node => node !== this); }
    walk() { return [this, ...this.children.flatMap(node => node.walk())]; }
    get isConnected() { return document.body.walk().includes(this); }
  }
  const document = { body: new Element("body"), createElement: tag => new Element(tag), addEventListener() {}, removeEventListener() {} };
  let editing;
  const renderArchive = new Function("document", "app", "Notice", "buildSavedJiraReportPayload", "copyJiraExportPayload", "copyJiraCellTextPayload", "openJiraExportModal",
    ["dashboardCaption", "dashboardLocaleTag", "dashboardNotice", "jiraWeeklyPeriod", "openJiraWeeklyReportArchive"].map(name => fn(dashboard, name)).join("\n") + "\nreturn openJiraWeeklyReportArchive;"
  )(document, { plugins: { getPlugin: () => plugin } }, class { constructor(message) { notices.push(message); } },
    helpers.buildSavedJiraReportPayload, payload => copied.push(payload), payload => copied.push(payload), value => { editing = value; });
  const opener = new Element("button");
  document.body.append(opener);
  renderArchive(opener);
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const find = predicate => document.body.walk().find(predicate);
  await turn();
  assert(find(node => node.textContent.includes("원문 + 영어")), "list exposes saved languages before opening");
  await find(node => node.textContent === "열기").listeners.click();
  await turn();
  const preview = find(node => node.className === "opus-jira-export-preview");
  assert(preview.walk().some(node => node.textContent.includes("English B")), "saved preview defaults to pasted language and format");
  find(node => node.textContent === "원문").listeners.click();
  assert(preview.walk().some(node => node.textContent.includes("원문 메모")));
  await find(node => node.textContent === "JSON 복사").listeners.click();
  assert.equal(copied[0].rows[1].Memo, report.original[1][1]);
  assert(notices.some(message => message.includes("2행")));
  find(node => node.textContent === "다시 편집").listeners.click();
  assert.equal(editing.displayLanguage, "original");
  assert.deepEqual(editing.english, report.english);
  renderArchive(opener);
  await turn();
  await find(node => node.textContent === "다시 편집").listeners.click();
  assert.deepEqual(editing, report);
  renderArchive(opener);
  await turn();
  await find(node => node.textContent === "열기").listeners.click();
  find(node => node.textContent === "목록으로").listeners.click();
  await turn();
  assert(find(node => node.textContent === "열기"));
  find(node => node.textContent === "닫기").listeners.click();
  assert.equal(document.activeElement, opener);
}

(async () => {
  const plugin = configured();
  const fields = [{ key: "number", label: "No.", default: true }, { key: "memo", label: "Memo" }, { key: "todo", label: "To-Do", default: true }];
  assert.deepEqual(helpers.restoreJiraExportFields(fields, plugin.getJiraExportFields()), { order: ["number", "memo", "todo"], selected: ["number", "todo"] });
  const writes = [plugin.saveJiraExportFields({ order: ["todo", "memo", "number"], selected: ["todo"] }),
    plugin.saveJiraExportFields({ order: ["memo", "number", "todo"], selected: ["number", "memo", "todo"] })];
  assert.equal(plugin.getJiraExportFields().order[0], "memo", "immediate reopen should see the last click");
  await Promise.all(writes);
  const reopened = configured();
  assert.deepEqual(reopened.getJiraExportFields(), { order: ["memo", "number", "todo"], selected: ["number", "memo", "todo"] });
  assert.deepEqual(helpers.restoreJiraExportFields(fields, { order: ["memo", "obsolete", "memo"], selected: [] }), { order: ["memo", "number", "todo"], selected: [] });
  rejectSettings = true;
  await assert.rejects(() => reopened.saveJiraExportFields({ order: ["todo"], selected: [] }), /disk full/);
  assert.equal(reopened.getJiraExportFields().order[0], "memo");
  rejectSettings = false;

  const draft = [
    { id: "B", memo: "원문 메모\n- 두 번째 줄", todo: "확인 B" },
    { id: "A", memo: "<img src=x onerror=alert(1)>", todo: "확인 A" }
  ];
  const english = [{ id: "A", memo: "<English A>", todo: "Review A" }, { id: "B", memo: "English B", todo: "Review B" }];
  const aligned = helpers.captureJiraWeeklyRows(english, draft, fields);
  assert.deepEqual(aligned.original, [[ "1", draft[1].memo, "확인 A" ], [ "2", draft[0].memo, "확인 B" ]]);
  const period = { start: "2026-11-23", end: "2026-11-27", basis: "activity" };
  assert.equal((await reopened.listJiraWeeklyReports()).items.length, 0, "copy and ordinary opens never save");
  const first = await reopened.saveJiraWeeklyReport({ fields, original: aligned.original, english: aligned.current, displayLanguage: "en", format: "json", period });
  draft[1].memo = "later edits";
  const afterRestart = configured();
  const report = await afterRestart.readJiraWeeklyReport(first.id);
  assert.deepEqual(report.original, aligned.original);
  assert.deepEqual(report.english, aligned.current);
  assert.equal(report.format, "json");
  assert.equal(report.displayLanguage, "en");
  assert.deepEqual(report.period, period);
  const oldTable = helpers.buildSavedJiraReportPayload(report, "table", "original");
  assert(oldTable.html.includes("&lt;img") && !oldTable.html.includes("<img"));
  assert.deepEqual(helpers.buildSavedJiraReportPayload(report, "json", "en").rows.map(row => row.Memo), ["<English A>", "English B"]);
  assert(helpers.buildSavedJiraReportPayload(report, "cellText", "original").text.includes("두 번째 줄"));
  assert.equal(helpers.buildSavedJiraReportPayload(report, "table", "en", 1, 2).rows[0][0], "2");
  await checkArchiveUi(afterRestart, report);
  const originalFile = afterRestart.jiraWeeklyReportFolder() + "/" + report.id + ".json";
  const legacy = JSON.parse(files.get(originalFile));
  delete legacy.revision;
  delete legacy.name;
  files.set(originalFile, JSON.stringify(legacy));
  const existing = await afterRestart.readJiraWeeklyReport(report.id);
  const changed = { ...existing, original: [["1", "Updated", "A"]], english: null };
  rejectRename = true;
  await assert.rejects(() => afterRestart.saveJiraWeeklyReport(changed, existing), /rename failed/);
  assert.deepEqual(await afterRestart.readJiraWeeklyReport(report.id), existing);
  rejectRename = false;
  const updated = await afterRestart.saveJiraWeeklyReport(changed, existing);
  assert.equal(updated.id, report.id);
  assert.deepEqual((await afterRestart.readJiraWeeklyReport(report.id)).original, changed.original);
  await assert.rejects(() => afterRestart.saveJiraWeeklyReport(report, existing), /다른 창/);
  await afterRestart.saveJiraWeeklyReport(report, updated);
  assert.equal((await afterRestart.listJiraWeeklyReports()).items.length, 1);
  const second = await afterRestart.saveJiraWeeklyReport({ name: "Weekly copy", fields, original: [["1", "다른 보고", ""]], english: null, displayLanguage: "en", format: "table" });
  assert.equal((await afterRestart.readJiraWeeklyReport(second.id)).name, "Weekly copy");
  assert.notEqual(first.id, second.id);
  const contents = (await afterRestart.listJiraWeeklyReports(0)).items;
  assert.equal(contents.length, 2);
  assert(contents.some(item => item.id === first.id && item.bilingual && item.rowCount === 2));
  assert.equal((await afterRestart.readJiraWeeklyReport(second.id)).displayLanguage, "original");
  await assert.rejects(() => afterRestart.readJiraWeeklyReport("../data"), /ID/);
  await assert.rejects(() => afterRestart.saveJiraWeeklyReport({ fields, original: [["1"]], english: null }), /형식/);
  rejectRename = true;
  await assert.rejects(() => afterRestart.saveJiraWeeklyReport(report), /rename failed/);
  assert.equal([...files.keys()].filter(name => name.endsWith(".tmp")).length, 0);
  assert.equal((await afterRestart.listJiraWeeklyReports()).items.length, 2);
  files.set(afterRestart.jiraWeeklyReportFolder() + "/" + second.id + ".json", "{");
  const withDamage = await afterRestart.listJiraWeeklyReports();
  assert.equal(withDamage.unreadable, 1);
  assert.equal(withDamage.items[0].id, first.id);
  console.log("Weekly report storage: saved column order/reopen, aligned bilingual drafts, exact copies, safe rendering, validation, failed saves, and corrupted-file isolation.");
})().catch(error => { console.error(error); process.exitCode = 1; });
