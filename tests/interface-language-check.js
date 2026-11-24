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
const api = new Function("TFile", "parseWikiLink", "normalizeTicketId", "normalizePath",
  range("const INTERFACE_LANGUAGES", "class InterfaceLocaleRenderChild") +
  range("function defaultWorkNotesTemplate(", "function defaultAiPromptTemplate(") +
  "return { interfaceLanguage, interfaceCaption, createInterfaceLocaleSurface, localizedWorkNoteBasename, defaultWorkNotesTemplate, " +
  "plugin: class {" +
  range("  async setInterfaceLanguage(", "  registerView(") +
  range("  async resolveExistingWorkNotes(", "  rootTicketIdFromFile(") +
  range("  async readNewWorkNotesTemplate(", "  async openOrCreateWorkNotes(") +
  "}};"
)(File, value => value?.replace(/^\[\[|\]\]$/g,""), value => /^(?:CR|SR|INC)\d+$/.test(value) ? value : "", value => value);

assert.equal(api.interfaceLanguage("ru"), "ko");
assert.equal(api.interfaceCaption("en", "✅ To-Do 보드"), "✅ To-do board");
assert.equal(api.interfaceCaption("vi", "SR0000001 ServiceNow 워킹노트"), "SR0000001 Ghi chú công việc ServiceNow");
assert.equal(api.interfaceCaption("ko", "저장"), "저장");
assert.equal(api.interfaceCaption("en", "Synthetic user prose"), "Synthetic user prose");
const id = "SR0000001";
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
  matches(selector) { return selector.split(",").some(item => item === this.tag || (item.startsWith("[") && this.attrs.has(item.slice(1, -1)))); }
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
const outside = new Element("button", "저장");
const surface = api.createInterfaceLocaleSurface(root);
surface.setLanguage("en");
assert.equal(save.text.nodeValue, "Save");
assert.equal(search.getAttribute("placeholder"), "Search");
assert.equal(search.value, "저장");
assert.equal(raw.text.nodeValue, "저장");
assert.equal(outside.text.nodeValue, "저장");
const late = new Element("button", "닫기", root);
observer.callback([{ type: "childList", target: root, addedNodes: [late] }]);
assert.equal(late.text.nodeValue, "Close");
surface.setLanguage("vi");
assert.equal(save.text.nodeValue, "Lưu");
assert.equal(late.text.nodeValue, "Đóng");
surface.setLanguage("ko");
assert.equal(save.text.nodeValue, "저장");
assert.equal(search.getAttribute("placeholder"), "검색");
assert(observer.disconnected);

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
