const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const range = (from, to) => {
  const start = main.indexOf(from);
  const end = main.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, from);
  return main.slice(start, end);
};
const Methods = new Function("console", "normalizeTicketId",
  range("const DESCRIPTION_TRANSLATION_LANGUAGES", "const DEFAULT_SETTINGS") +
  range("function protectUrls(", "function localIsoDateTime(") +
  "return class {" +
  range("  queueTicketDescriptionTranslation(", "  async runCatchUpSync(") +
  range("  async syncTicketStatus(", "  async syncAllTicketStatuses(") +
  "};"
)({ warn() {} }, value => value);
const a = "CR0000001", b = "SR0000001";
const url = "https://example.com/test?q=1";
const sample = () => ({
  description: "Description only " + url,
  shortDescription: "Not sent during a refresh",
  entries: [{ id: "private-note", type: "Work Note", content: "Not sent automatically" }]
});
function fixture(language = "ko") {
  const calls = [], saves = [], refreshed = [];
  const p = Object.assign(new Methods(), {
    translating: new Set(), statusSyncing: new Set(),
    settings: { defaultDescriptionLanguage: language },
    data: { tickets: { [a]: sample(), [b]: sample() } },
    api: { canTranslate: true },
    async ensureTranslateApi() { return { api: this.api, reason: null }; },
    async translateWithBudget(api, text, source, target) {
      calls.push({ text, source, target });
      return { status_code: 200, translation: "Translated __SNM_URL_0__" };
    },
    async savePluginData() { saves.push(JSON.parse(JSON.stringify(this.data))); },
    refreshViews() {},
    publishWorkNoteTranslation(id) { refreshed.push(id); },
    rootTicketFile() { return {}; },
    async fetchTicketMetadata() { return { state: "Open", description: "New source" }; },
    async updateTicketMetadata() { return true; },
    async applyTicketState() { return { changed: false }; }
  });
  return { p, calls, saves, refreshed };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  for (const target of ["ko", "vi", "en"]) {
    const { p, calls, saves, refreshed } = fixture(target);
    const first = p.queueTicketDescriptionTranslation(a);
    const repeated = p.queueTicketDescriptionTranslation(a);
    assert.equal(first, repeated);
    await first;
    assert.deepEqual(calls, [{ text: "Description only __SNM_URL_0__", source: "auto", target }]);
    assert.equal(p.data.tickets[a].description, sample().description);
    assert.equal(saves.at(-1).tickets[a].translations.description[target], "Translated " + url);
    assert.equal(p.data.tickets[a].entries[0].translations, undefined);
    assert.deepEqual(refreshed, [a]);
    assert.equal(p.queueTicketDescriptionTranslation(a), undefined);
  }
  for (const invalid of ["", "ru", "__proto__"]) {
    const { p, calls } = fixture(invalid);
    await p.queueTicketDescriptionTranslation(a);
    assert.equal(calls.length, 0);
  }
  {
    const { p, calls } = fixture();
    p.data.tickets[a].description = " \n";
    await p.queueTicketDescriptionTranslation(a);
    assert.equal(calls.length, 0);
    const before = sample();
    p.data.tickets[a] = before;
    let finish;
    p.translateWithBudget = async (api, text) => {
      calls.push(text);
      return new Promise(resolve => { finish = resolve; });
    };
    const auto = p.queueTicketDescriptionTranslation(a);
    const joined = p.translateMissingTicketDescription(a, "ko", p.api);
    await tick();
    assert.equal(calls.length, 1, "manual and queued description share a provider call");
    p.data.tickets[a] = { ...before, description: "Description replaced while translating" };
    finish({ status_code: 200, translation: "outdated" });
    assert.equal(await joined, false);
    await auto;
    assert.equal(p.data.tickets[a].translations, undefined);
  }
  {
    const { p, calls } = fixture();
    let active = 0, peak = 0;
    const translate = p.translateWithBudget;
    p.translateWithBudget = async (...args) => {
      peak = Math.max(peak, ++active);
      await tick();
      try { return await translate.call(p, ...args); } finally { active--; }
    };
    void p.queueTicketDescriptionTranslation(a);
    await p.queueTicketDescriptionTranslation(b);
    assert.equal(calls.length, 2);
    assert.equal(peak, 1);
  }
  {
    const { p, calls } = fixture();
    p.ensureTranslateApi = async () => ({ api: null, reason: "missing" });
    await p.queueTicketDescriptionTranslation(a);
    assert.equal(calls.length, 0);
    assert.equal(p.data.tickets[a].translations, undefined);
  }
  {
    const { p, calls } = fixture();
    p.translateWithBudget = async text => {
      calls.push(text);
      throw Object.assign(new Error("budget"), { translationBudgetBlocked: true });
    };
    void p.queueTicketDescriptionTranslation(a);
    await p.queueTicketDescriptionTranslation(b);
    assert.equal(calls.length, 1, "monthly block must stop the automatic queue");
    assert.equal(p.data.tickets[a].translations, undefined);
    assert.equal(p.data.tickets[b].translations, undefined);
  }
  {
    const { p, calls, saves } = fixture();
    p.data.tickets[a].translations = { shortDescription: { ko: "keep" }, description: { ko: "stale" } };
    let finish;
    p.translateWithBudget = async (api, text) => {
      calls.push(text);
      return new Promise(resolve => { finish = resolve; });
    };
    const status = await p.syncTicketStatus(a);
    assert.equal(status.changed, false, "successful sync does not wait for translation");
    assert.equal(saves[0].tickets[a].description, "New source");
    assert.deepEqual(saves[0].tickets[a].translations, { shortDescription: { ko: "keep" } });
    const worker = p.descriptionTranslationWorker;
    await tick();
    assert.deepEqual(calls, ["New source"]);
    finish({ status_code: 200, translation: "new language" });
    await worker;
    assert.equal(p.data.tickets[a].translations.description.ko, "new language");
  }
  {
    const { p } = fixture();
    p.savePluginData = async () => { throw new Error("write failed"); };
    await p.queueTicketDescriptionTranslation(a);
    assert.equal(p.data.tickets[a].translations.description.ko, undefined);
    p.syncDisposed = true;
    assert.equal(p.queueTicketDescriptionTranslation(b), undefined);
  }
  assert.match(range("  async initializeNewTicket(", "  async openOrCreateWorkNotes("), /this\.syncTicket\(normalized/);
  assert.match(range("  async runDailyStatusSyncIfDue(", "  async retryFailedTickets("), /this\.syncAllTickets\(/);
  assert.match(range("  async performTicketSync(", "  async updateWorkNotesFrontMatter("),
    /await this\.savePluginData\(\);\s*this\.refreshViews\(normalized\);\s*this\.queueTicketDescriptionTranslation\?\.\(normalized\)/);
  assert.match(main, /setName\("티켓 설명 기본 번역 언어"\)/);
  console.log("PASS description auto-translation: 3 languages, opt-out, URL/sync preservation, cache reuse, concurrency, quota, and failure isolation.");
})().catch(error => { console.error(error); process.exitCode = 1; });
