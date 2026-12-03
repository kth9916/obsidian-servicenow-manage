const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dashboard = fs.readFileSync(path.join(__dirname, "..", "resources", "업무현황.md"), "utf8");
const start = dashboard.indexOf("    async function ensureEnglishTranslations() {");
const end = dashboard.indexOf("    function createExportEditor(", start);
assert(start >= 0 && end > start);

const original = "Đã xác nhận phạm vi kiểm thử.";
const english = "Confirmed the test scope.";
const build = new Function("plugin", "task", `
  let translateTodoToEnglish = true, translationWorking = false;
  const app = { plugins: { getPlugin: () => plugin } };
  const translationBox = { classList: { add() {}, remove() {} } };
  const translationCheckbox = {}, copyButton = {}, translationHelp = {};
  const jiraEnglishCache = new Map(), jiraEnglishEdits = new Map();
  const draftExportTasks = () => [task], renderPreview = () => {};
  const needsTodoTranslation = () => true, backdrop = { isConnected: true };
  const translatableFieldKeys = ["memo"], selectedFieldKeys = new Set(translatableFieldKeys);
  const JIRA_EXPORT_FIELDS = [{ key: "memo" }], jiraExportValue = (field, row) => row[field.key];
  const translationKey = (field, source) => JSON.stringify([field, source]);
  const englishEditKey = () => "unchanged";
  class Notice { constructor(message) { throw Error(message); } }
  const dashboardNotice = message => new Notice(message);
  ${dashboard.slice(start, end)}
  return { run: ensureEnglishTranslations, cache: jiraEnglishCache };
`);

(async () => {
  for (const engine of ["codex", "claude", "translate"]) {
    const sent = [];
    const task = { memo: original };
    const plugin = {
      isCliTranslationEngine: () => engine !== "translate",
      async translateCliItems(input, lang, { onBatch }) {
        assert.notEqual(engine, "translate");
        sent.push([engine, input[0], lang]);
        onBatch([{ index: 0, value: english }]);
      },
      async translateTextForExport(source, lang) {
        assert.equal(engine, "translate");
        sent.push([engine, source, lang]);
        return english;
      },
    };
    const view = build(plugin, task);
    assert.equal(await view.run(), true);
    assert.equal(await view.run(), true);
    assert.deepEqual(sent, [[engine, original, "en"]]);
    assert.equal(task.memo, original, "only the export draft changes");
    assert.equal(view.cache.get(JSON.stringify(["memo", original])), english);
  }
  console.log("Jira Export Memo: Vietnamese input, all three engine routes, cached English output, and preserved original.");
})().catch(error => { console.error(error); process.exitCode = 1; });
