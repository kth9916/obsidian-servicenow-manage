const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const range = (from, to) => {
  const start = main.indexOf(from), end = main.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, from);
  return main.slice(start, end);
};
const langs = range("const DESCRIPTION_TRANSLATION_LANGUAGES", "const DEFAULT_SETTINGS");
const notes = [];
class Notice { constructor(text) { notes.push(text); } }
class TicketStatusRenderChild {
  render() { this.renders = (this.renders || 0) + 1; }
}
const Plugin = new Function("Notice", "TicketStatusRenderChild", langs +
  range("function protectUrls(", "function localIsoDateTime(") +
  "return class {" +
  range("  publishWorkNoteTranslation(", "  async runCatchUpSync(") + "};"
)(Notice, TicketStatusRenderChild);
const View = new Function("MarkdownRenderChild", langs +
  range("class WorkNotesRenderChild", "// Each Markdown fragment") + "return WorkNotesRenderChild;"
)(class { constructor(container) { this.containerEl = container; } });

const id = "SR0000000";
function entry(key, day, content = key, translations) {
  return { id: key, time: "2026-01-" + day, type: "Work Note", content, translations };
}
function fixture(ticket) {
  const calls = [], shown = [], saves = [];
  const root = new TicketStatusRenderChild();
  const p = Object.assign(new Plugin(), {
    data: { tickets: { [id]: ticket } }, translating: new Set(), views: new Map(),
    verifyCount: 0,
    async ensureTranslateApi() { this.verifyCount++; return { api: { canTranslate: true }, reason: null }; },
    async translateWithBudget(api, text, source, target) {
      calls.push(text);
      assert.equal(source, "auto");
      assert.equal(target, "ko");
      return { status_code: 200, translation: "한글 " + text };
    },
    async translateMissingTicketDescription(id, target, api) {
      const current = this.data.tickets[id];
      const output = await this.translateWithBudget(api, current.description, "auto", target);
      (current.translations ||= {}).description = { [target]: output.translation };
      return true;
    },
    async savePluginData() { saves.push(JSON.parse(JSON.stringify(this.data))); }
  });
  const oneView = { updateWorkNoteTranslation: (language, row) => shown.push([language, row?.id ?? "summary", row?.translations?.[language]]) };
  p.views.set(id, new Set([oneView, root]));
  return { p, calls, shown, saves, root };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor(options = {}, parent = null) {
    this.options = options; this.parentElement = parent; this.children = [];
    this.renders = 0; this.events = {}; this.style = {}; this.clip = "visible";
    this.rect = { top: 0, bottom: 100 }; this.ownerDocument = parent?.ownerDocument;
    if (parent) parent.children.push(this);
  }
  get isConnected() { return Boolean(this.ownerDocument && (this.root || this.parentElement?.isConnected)); }
  getBoundingClientRect() { return this.rect; }
  createDiv(options) { return new Element(options, this); }
  createEl(tag, options) { const node = this.createDiv(options); node.tag = tag; return node; }
  createSpan(options) { return this.createEl("span", options); }
  addEventListener(type, fn) { this.events[type] = fn; }
  remove() {
    const parent = this.parentElement;
    if (parent) parent.children = parent.children.filter(node => node !== this);
    this.parentElement = null;
  }
  empty() { this.renders++; for (const node of [...this.children]) node.remove(); }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.options.cls?.split(" ").includes(selector.slice(1))) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

(async () => {
  {
    const ticket = { shortDescription:"short", description:"long",
      entries:[entry("cached","01","previous",{ko:"기존"}),entry("old","02"),entry("visible","03"),entry("missing","04")] };
    const {p,calls,shown,saves}=fixture(ticket);
    p.isCliTranslationEngine=()=>true;
    p.translateCliItems=async (input,target,{onBatch})=>{
      calls.push(input); assert.equal(target,"ko");
      assert.deepEqual(input,["visible","short","long","old","missing"]);
      ticket.entries[1].content="updated while translating";
      await onBatch([{index:2,value:"새 긴 설명"},{index:0,value:"화면 항목"},{index:1,value:"짧은 설명"},
        {index:3,value:"obsolete"},{index:4,error:"missing output"}]);
    };
    await p.translateTicket(id,"ko",{priorityEntryIds:["visible"],notify:true});
    assert.equal(calls.length,1,"one set for the uncached work notes and descriptions");
    assert.equal(saves.length,1,"commit the batch to disk once");
    assert.equal(shown.length,3);
    assert.equal(ticket.entries[0].translations.ko,"기존");
    assert.equal(ticket.entries[1].translations,undefined);
    assert.equal(ticket.entries[2].translations.ko,"화면 항목");
    assert.equal(ticket.entries[3].translations,undefined);
    assert.equal(ticket.translations.description.ko,"새 긴 설명");
  }
  {
    const ticket = {
      shortDescription: "short", description: "long",
      entries: [entry("hidden", "01"), entry("off", "02"), entry("live", "03"),
        entry("cached", "04", "cached source", { ko: "기존" }),
        { ...entry("asset", "05"), type: "Attachment", url: "https://example.test/file" }, entry("empty", "06", " ")]
    };
    const { p, calls, shown, saves, root } = fixture(ticket);
    const progress = [];
    p.startTranslationProgress = total => {
      progress.push(total);
      return { advance: () => progress.push("advance"), close: () => progress.push("closed") };
    };
    let release;
    const send = p.translateWithBudget;
    p.translateWithBudget = async (...args) => {
      const [_, text] = args;
      if (text === "short") await new Promise(done => { release = done; });
      return send.call(p, ...args);
    };
    const running = p.translateTicket(id, "ko", {
      priorityEntryIds: ["cached", "live", "live", "asset"], renderedEntryIds: ["cached", "live", "off"]
    });
    await p.translateTicket(id, "ko", { priorityEntryIds: ["off"] });
    await tick();
    assert.deepEqual(calls, ["live"], "visible uncached card beats descriptions, filters and stored chronological order");
    assert.deepEqual(progress, [5, "advance"], "count only uncached text and advance after each result");
    assert.deepEqual(shown, [["ko", "live", "한글 live"]]);
    assert.equal(saves.length, 0, "first card is displayed before any disk batch or later result");
    assert.equal(root.renders, undefined, "card-only updates do not redraw the ticket root");
    assert.equal(p.verifyCount, 1, "the lock is held during provider verification");
    release();
    await running;
    assert.deepEqual(calls, ["live", "short", "long", "off", "hidden"]);
    assert.equal(ticket.entries[3].translations.ko, "기존", "cached translations stay intact");
    assert.equal(saves.at(-1).tickets[id].entries[0].translations.ko, "한글 hidden");
    assert.equal(root.renders, 2, "only description changes repaint the root summary");
    assert.equal(p.translating.size, 0);
    assert.deepEqual(progress, [5, ...Array(5).fill("advance"), "closed"]);
  }
  {
    const { p, calls, shown } = fixture({ entries: [entry("saved", "01", "source", { ko: "기존" })] });
    p.startTranslationProgress = () => assert.fail("fully cached work notes must not open a notice");
    await p.translateTicket(id, "ko", { priorityEntryIds: ["saved"] });
    assert.deepEqual(calls, []);
    assert.deepEqual(shown, []);
    assert.equal(p.verifyCount, 0, "fully cached tickets do not even validate the provider");
  }
  {
    const { p, calls, shown, saves } = fixture({ entries: [entry("first", "01"), entry("limit", "02"), entry("blocked", "03")] });
    const send = p.translateWithBudget;
    p.translateWithBudget = async (...args) => {
      if (args[1] === "limit") throw Object.assign(new Error("limit"), { translationBudgetBlocked: true });
      return send.call(p, ...args);
    };
    await p.translateTicket(id, "ko", { notify: true });
    assert.deepEqual(calls, ["first"]);
    assert.deepEqual(shown, [["ko", "first", "한글 first"]]);
    assert.equal(saves.at(-1).tickets[id].entries[0].translations.ko, "한글 first");
    assert.match(notes.at(-1), /월 번역 한도에서 중단/);
  }
  {
    const old = entry("same-id", "01", "before");
    const { p, shown } = fixture({ entries: [old] });
    let finish;
    p.translateWithBudget = () => new Promise(resolve => { finish = resolve; });
    const inflight = p.translateTicket(id, "ko");
    await tick();
    const fresh = entry("same-id", "01", "after");
    p.data.tickets[id].entries = [fresh];
    finish({ status_code: 200, translation: "old translation" });
    await inflight;
    assert.equal(fresh.translations, undefined, "a refreshed source is not overwritten by a stale result");
    assert.deepEqual(shown, []);
  }
  {
    const pane = new Element();
    pane.root = true;
    pane.ownerDocument = { defaultView: { innerHeight: 800, getComputedStyle: el => ({ overflowY: el.clip }) } };
    pane.clip = "auto";
    pane.rect = { top: 100, bottom: 500 };
    const container = new Element({}, pane);
    const all = [entry("bottom", "01"), entry("visible", "02"), entry("top", "03"), entry("excluded", "04")];
    const requested = [];
    const view = new View(container, { data: { tickets: { [id]: { entries: all } } }, translateTicket: (...args) => requested.push(args) }, id);
    view.state.to = "2026-01-03";
    view.renderEntries(container, all);
    view.workNoteBodies.get("top").card.rect = { top: 20, bottom: 90 };
    view.workNoteBodies.get("visible").card.rect = { top: 450, bottom: 540 };
    view.workNoteBodies.get("bottom").card.rect = { top: 550, bottom: 750 };
    assert.deepEqual(view.workNoteTranslationOptions(), {
      priorityEntryIds: ["visible"], renderedEntryIds: ["top", "visible", "bottom"]
    });
    view.renderFilters(container, all);
    const filters = container.querySelector(".clt-sn-filters");
    const control = filters.children.find(el => el.options.attr?.["aria-label"] === "워크노트 언어");
    const originalResults = container.querySelector(".clt-sn-results");
    control.value = "ko";
    control.events.change();
    assert.equal(view.state.language, "ko");
    assert.equal(container.querySelector(".clt-sn-results"), originalResults, "language change preserves the card list");
    assert.deepEqual(requested[0], [id, "ko", { notify: true, priorityEntryIds: ["visible"], renderedEntryIds: ["top", "visible", "bottom"] }]);
    const row = view.workNoteBodies.get("visible");
    const other = view.workNoteBodies.get("bottom");
    const before = other.body.renders;
    const results = container.querySelector(".clt-sn-results");
    all[1].translations = { ko: "한 건 완료" };
    view.updateWorkNoteTranslation("ko", all[1]);
    assert.equal(container.querySelector(".clt-sn-results"), results);
    assert.equal(view.workNoteBodies.get("visible"), row);
    assert.equal(row.body.children[0].options.text, "한 건 완료");
    assert.equal(other.body.renders, before);
    view.state.language = "original";
    const count = row.body.renders;
    view.updateWorkNoteTranslation("ko", all[1]);
    assert.equal(row.body.renders, count, "results for another language do not repaint the current screen");
  }
  console.log("PASS work notes translation progress: viewport/filter order, immediate card updates, cache, budget, concurrency and stale-source protection.");
})().catch(err => { console.error(err); process.exitCode = 1; });
