const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const range = (from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, from);
  return source.slice(start, end);
};
class File { constructor(path) { this.path = path; } }
const api = new Function("TFile", "parseWikiLink", "normalizeTicketId", "normalizePath", "readTicketProperty",
  range("const INTERFACE_LANGUAGES", "class InterfaceLocaleRenderChild") +
  range("function defaultWorkNotesTemplate(", "function defaultAiPromptTemplate(") +
  "return { interfaceLanguage, interfaceCaption, createInterfaceLocaleSurface, watchDashboardInterfaceDialogs, localizedWorkNoteBasename, defaultWorkNotesTemplate, " +
  "plugin: class {" +
  range("  async setInterfaceLanguage(", "  registerView(") +
  range("  async resolveExistingWorkNotes(", "  rootTicketIdFromFile(") +
  range("  async readNewWorkNotesTemplate(", "  async openOrCreateWorkNotes(") +
  "}};"
)(File, value => value?.replace(/^\[\[|\]\]$/g,""), value => /^(?:CR|SR|INC)\d+$/.test(value) ? value : "", value => value,
  require("../resources/ticket-properties.js").readTicketProperty);

assert.equal(api.interfaceLanguage("ru"), "ko");
// Check source-authored, literal UI strings in each shipped renderer, including
// notices and text nodes next to inputs. Do not scan user text or note files.
for (const filename of ["main.js", "resources/업무현황.md", "resources/jira-workspace.js"]) {
  const renderer = fs.readFileSync(path.join(__dirname, "..", filename), "utf8");
  for (const match of renderer.matchAll(/(?:\btext\s*:|\.textContent\s*=|\.set(?:Text|Name|Desc|ButtonText|Placeholder)\(|new Notice\(|\.createTextNode\(|\bplaceholder\s*:)\s*(["'])([^"'\n\\]+)\1/g)) {
    if (!/[가-힣]/.test(match[2])) continue;
    for (const language of ["en", "vi"]) assert.doesNotMatch(api.interfaceCaption(language, match[2]), /[가-힣]/, filename + ": " + match[2]);
  }
}
for (const label of ["완료 태스크 제외", "같은 티켓끼리 하나로 묶기", "구성 항목 (INC)", "보관 이력", "폴더 준비", "최근 기록", "프롬프트 생성 완료 · 09:30 · 확인 사항 1개"]) {
  for (const language of ["en","vi"]) assert.doesNotMatch(api.interfaceCaption(language, label), /[가-힣]/);
}
assert.equal(api.interfaceCaption("en", "✅ To-Do 보드"), "✅ To-do board");
assert.equal(api.interfaceCaption("vi", "SR0000000 ServiceNow 워킹노트"), "SR0000000 Ghi chú công việc ServiceNow");
assert.equal(api.interfaceCaption("ko", "저장"), "저장");
assert.equal(api.interfaceCaption("en", "Synthetic user prose"), "Synthetic user prose");
assert.equal(api.interfaceCaption("en", "ServiceNow Manage 초기 설정 · 시작"), "ServiceNow Manage setup · Start");
assert.equal(api.interfaceCaption("vi", "ServiceNow Manage 초기 설정 · 화면 설정"), "Thiết lập ServiceNow Manage · Cài đặt hiển thị");
assert.equal(api.interfaceCaption("en", "8단계 중 1단계"), "Step 1 of 8");
assert.equal(api.interfaceCaption("vi", "8단계 중 1단계"), "Bước 1 trên 8");
assert.equal(api.interfaceCaption("en", "Dataview · 설치 필요"), "Dataview · Installation required");
assert.equal(api.interfaceCaption("vi", "{{0}}"), "{{0}}");
assert.equal(api.interfaceCaption("en", "2. 필드 선택 및 순서"), "2. Select and order fields");
assert.equal(api.interfaceCaption("vi", "Jira Export 메모 입력"), "Ghi chú Jira Export");
assert.equal(api.interfaceCaption("vi", "Description"), "Mô tả");
assert.equal(api.interfaceCaption("en", "저장 실패 · 고객 작업"), "Save failed · 고객 작업", "dynamic values are not themselves translated");
const id = "SR0000000";
assert.equal(api.localizedWorkNoteBasename(id, "ko"), id + " 워킹노트");
assert.equal(api.localizedWorkNoteBasename(id, "en"), id + " WorkingNote");
assert.equal(api.localizedWorkNoteBasename(id, "vi"), id + " Ghi chú công việc");
assert.match(api.defaultWorkNotesTemplate("en"), /category: Work Notes[\s\S]*# \{\{ticketId\}\} Work notes/);
assert.match(api.defaultWorkNotesTemplate("vi"), /## Ghi chú cá nhân/);

let observer;
class Observer {
  constructor(callback) { this.callback = callback; observer = this; }
  observe(root, options) { this.root = root; this.options = options; }
  disconnect() { this.disconnected = true; }
}
class Element {
  constructor(tag, text = "", parent = null) {
    this.nodeType = 1; this.tag = tag; this.attrs = new Map();
    this.children = []; this.parentElement = parent;
    this.ownerDocument = { defaultView: { MutationObserver: Observer } };
    this.text = { nodeType: 3, nodeValue: text, parentElement: this };
    if (parent) parent.children.push(this);
  }
  get childNodes() { return [this.text, ...this.children]; }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  hasAttribute(key) { return this.attrs.has(key); }
  getAttribute(key) { return this.attrs.get(key); }
  setAttribute(key, value) { this.attrs.set(key, value); }
  matches(selector) { return selector.split(",").some(raw => { const item = raw.trim(); return item === this.tag || (item.startsWith("[") && this.attrs.has(item.slice(1, -1))) || (item.startsWith(".") && this.attrs.get("class")?.split(" ").includes(item.slice(1))); }); }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
}
const root = new Element("div");
const save = new Element("button", "저장", root);
const search = new Element("input", "", root);
search.setAttribute("placeholder", "검색");
search.value = "저장";
const pre = new Element("pre", "", root);
const raw = new Element("p", "저장", pre);
const content = new Element("div", "설정 완료", root);
content.setAttribute("data-no-interface-locale", "");
const duration = new Element("div", "8단계 중 1단계", root);
const outside = new Element("button", "저장");
const surface = api.createInterfaceLocaleSurface(root);
surface.setLanguage("en");
assert.equal(save.text.nodeValue, "Save");
assert.equal(search.getAttribute("placeholder"), "Search");
assert.equal(search.value, "저장");
assert.equal(raw.text.nodeValue, "저장");
assert.equal(content.text.nodeValue, "설정 완료");
assert.equal(duration.text.nodeValue, "Step 1 of 8");
assert.equal(outside.text.nodeValue, "저장");
const late = new Element("button", "닫기", root);
observer.callback([{ type: "childList", target: root, addedNodes: [late] }]);
assert.equal(late.text.nodeValue, "Close");
surface.setLanguage("vi");
assert.equal(save.text.nodeValue, "Lưu");
assert.equal(late.text.nodeValue, "Đóng");
assert.equal(duration.text.nodeValue, "Bước 1 trên 8");
surface.setLanguage("ko");
assert.equal(save.text.nodeValue, "저장");
assert.equal(search.getAttribute("placeholder"), "검색");
assert(observer.disconnected);

const detachedTab = new Element("div");
detachedTab.ownerDocument = { defaultView: null };
const windowObserver = globalThis.MutationObserver;
try {
  globalThis.MutationObserver = Observer;
  const binding = api.createInterfaceLocaleSurface(detachedTab);
  binding.setLanguage("vi");
  const account = new Element("button", "Atlassian 계정 연결", detachedTab);
  observer.callback([{ type: "childList", target: detachedTab, addedNodes: [account] }]);
  assert.equal(account.text.nodeValue, "Kết nối tài khoản Atlassian");
  binding.setLanguage("en");
  assert.equal(account.text.nodeValue, "Connect Atlassian account");
  binding.dispose();
} finally {
  if (windowObserver) globalThis.MutationObserver = windowObserver; else delete globalThis.MutationObserver;
}

const body = new Element("body");
const unrelated = new Element("div", "닫기", body);
const popup = new Element("div", "저장", body);
popup.setAttribute("class", "opus-modal-backdrop");
const mounted = [], released = [];
const dispose = api.watchDashboardInterfaceDialogs({ body, defaultView: { MutationObserver: Observer } }, layer => {
  mounted.push(layer); return () => released.push(layer);
});
assert.deepEqual(mounted, [popup], "only the plugin’s popup is scoped, not other Obsidian dialogs");
const latePopup = new Element("div", "다음", body);
latePopup.setAttribute("class", "opus-jira-weekly-archive-backdrop");
observer.callback([{ addedNodes: [latePopup, unrelated], removedNodes: [] }]);
assert.deepEqual(mounted, [popup, latePopup]);
popup.parentElement = null;
observer.callback([{ addedNodes: [], removedNodes: [popup] }]);
assert.deepEqual(released, [popup]);
dispose();
assert.deepEqual(released, [popup, latePopup]);

(async () => {
  const existing = new File("Work/" + id + " 워킹노트.md");
  const linked = new File("Elsewhere/Personal journal.md");
  const file = { path: "Work/" + id + ".md", basename: id, parent: { path: "Work" } };
  const plugin = Object.assign(new api.plugin(), {
    settings: { interfaceLanguage: "ko", defaultDescriptionLanguage: "vi" },
    async savePluginData() {},
    workNotesTemplatePath() { return "template"; },
    async readTemplate() { return api.defaultWorkNotesTemplate().replace(/\n/g, "\r\n"); },
    app: {
      vault: { getAbstractFileByPath: path => path === existing.path ? existing : null },
      metadataCache: { getFirstLinkpathDest: path => path === "Personal journal" ? linked : null }
    }
  });
  await plugin.setInterfaceLanguage("en");
  assert.equal(plugin.settings.defaultDescriptionLanguage, "vi", "content translation preference stays independent");
  assert.equal(await plugin.resolveExistingWorkNotes(file, { id, "워킹노트": "[[Personal journal]]" }), linked);
  assert.equal(await plugin.resolveExistingWorkNotes(file, { id, "워킹노트": "[[missing]]" }), existing, "legacy names stay discoverable after switching");
  assert.match(await plugin.readNewWorkNotesTemplate(), /## Personal notes/);
  plugin.readTemplate = async () => "# Custom wording\n";
  assert.equal(await plugin.readNewWorkNotesTemplate(), "# Custom wording\n");
  plugin.savePluginData = async () => { throw new Error("failed"); };
  await assert.rejects(plugin.setInterfaceLanguage("vi"), /failed/);
  assert.equal(plugin.settings.interfaceLanguage, "en");
  assert.match(range("  async openOrCreateWorkNotes(", "  async startOAuthServer("), /localizedWorkNoteBasename\(ticketId, this\.settings\.interfaceLanguage\)/);
  assert.match(source, /jiraCommentArchiveBasenames\(ticketId\)/);
  console.log("PASS interface language: three locales, reversible and scoped UI, saved preference, legacy links, new filenames and custom-template preservation.");
})().catch(error => { console.error(error); process.exitCode = 1; });
