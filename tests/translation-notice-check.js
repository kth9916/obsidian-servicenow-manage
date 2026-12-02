const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const start = main.indexOf("  startTranslationProgress(total) {");
const end = main.indexOf("  async setDescriptionAutoTranslation(", start);
assert(start >= 0 && end > start);

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; }
  append(...children) { this.children.push(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
}
const notifications = [];
class Notice {
  constructor(fragment, timeout) { this.fragment = fragment; this.timeout = timeout; this.hidden = 0; notifications.push(this); }
  hide() { this.hidden++; }
}
globalThis.document = { createElement: tag => new Element(tag), createDocumentFragment: () => new Element("fragment") };
const Plugin = new Function("Notice", "interfaceLanguage", "protectUrls", "restoreUrls", "packCliTranslationItems", "CODEX_TRANSLATION_MAX_INPUT",
  `return class { ${main.slice(start, end)} }`
)(Notice, value => ["ko", "en", "vi"].includes(value) ? value : "ko", text => ({ masked: text, urls: [] }),
  text => text, items => items.map(item => [item]), 1000);
const show = () => notifications.at(-1).fragment.children[0];
const tick = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  const plugin = new Plugin();
  plugin.settings = { interfaceLanguage: "vi" };
  assert.equal(plugin.startTranslationProgress(0), null);
  const indicator = plugin.startTranslationProgress(2);
  const [heading, bar] = show().children;
  const [, title, count] = heading.children;
  assert.equal(notifications.at(-1).timeout, 0, "notice persists while the provider is busy");
  assert.equal(title.textContent, "Đang dịch…");
  assert.equal(count.attributes["aria-live"], "polite");
  assert.equal(count.textContent, "Đã dịch 0/2 mục");
  assert.equal(bar.value, undefined, "bar moves while awaiting the first real result");
  indicator.advance();
  assert.equal(bar.value, 1);
  assert.equal(count.textContent, "Đã dịch 1/2 mục");
  indicator.close();
  indicator.close();
  assert.equal(notifications.at(-1).hidden, 1);

  plugin.ensureTranslateApi = async () => ({ api: {} });
  plugin.translateWithBudget = async () => { throw new Error("provider error"); };
  await assert.rejects(plugin.translateTextForExport("hello"), /provider error/);
  assert.equal(notifications.at(-1).hidden, 1, "provider failure clears the indicator");
  const before = notifications.length;
  await assert.rejects(plugin.translateTextForExport("hello", "en", { showProgress: false }), /provider error/);
  await plugin.translateTextForExport(" ");
  assert.equal(notifications.length, before, "skip nested progress and empty inputs");

  let release;
  let active = true;
  plugin.translationEngine = () => "codex";
  plugin.getTranslationBudget = () => ({ reserve: async () => {} });
  plugin.ensureTranslateApi = async () => ({ api: { translateBatch: async texts => {
    if (texts[0] === "second") await new Promise(resolve => { release = resolve; });
    return { status_code: 200, translations: texts };
  } } });
  const job = plugin.translateCliItems(["first", "second"], "ko", { isCurrent: () => active });
  await tick();
  assert.equal(show().children[1].value, 1, "confirmed CLI group advances even while the next group waits");
  assert.equal(notifications.at(-1).hidden, 0);
  active = false;
  release();
  await job;
  assert.equal(show().children[1].value, 1, "discarded results are not counted");
  assert.equal(notifications.at(-1).hidden, 1);
  assert.equal(plugin.translationProgressNotices.size, 0);
  console.log("Translation notice: live count, no fake progress, no nested notices, failure/stale cleanup passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
