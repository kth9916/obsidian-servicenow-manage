const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const os = require("node:os"), crypto = require("node:crypto"), vm = require("node:vm");
const schema = require("../resources/ticket-properties.js");
const { TICKET_PROPERTY_ALIASES, readTicketProperty, setTicketProperty, planTicketPropertyRename } = schema;
const repo = path.join(__dirname, "..");
const main = fs.readFileSync(path.join(repo, "main.js"), "utf8");
const dashboard = fs.readFileSync(path.join(repo, "resources", "업무현황.md"), "utf8");

(async () => {
  const allLegacy = Object.fromEntries(Object.entries(TICKET_PROPERTY_ALIASES).map(([key, [alias]]) => [alias, `sample ${key}`]));
  const canonical = Object.fromEntries(Object.keys(TICKET_PROPERTY_ALIASES).map(key => [key, `sample ${key}`]));
  for (const key of Object.keys(canonical)) {
    assert.equal(readTicketProperty(allLegacy, key), canonical[key], key);
    assert.equal(readTicketProperty(canonical, key), canonical[key], key);
  }
  const oldDate = { "마지막확인": "2026-01-01" };
  setTicketProperty(oldDate, "last_checked", "2026-01-02");
  assert.deepEqual(oldDate, { last_checked: "2026-01-02" });
  const conflicted = { last_checked: "2026-01-02", "마지막확인": "2026-01-01" };
  setTicketProperty(conflicted, "last_checked", "");
  assert.equal(readTicketProperty(conflicted, "last_checked"), "", "Do not resurrect an alias after an explicit clear");
  assert.equal(conflicted["마지막확인"], "2026-01-01", "Do not discard a conflicting legacy value");

  const signature = vm.runInNewContext(main.match(/function ticketActivityHash\([^\n]*/)[0] + "\n" +
    main.match(/function ticketNoteSignature\([^]*?\n\}/)[0] + "\nticketNoteSignature;", { ...schema, crypto });
  assert.equal(signature("Manual history", canonical), signature("Manual history", allLegacy),
    "A renamed property is not new ticket activity");
  assert.notEqual(signature("Manual history", canonical), signature("Manual history", { ...canonical, deployment_date: "2026-01-03" }));

  const cols = vm.runInNewContext(dashboard.slice(dashboard.indexOf("const columns = ["),
    dashboard.indexOf("const mappedTemplateProperties")) + "\ncolumns;", schema);
  const jiraFrom = dashboard.indexOf("const JIRA_EXPORT_FIELDS = [");
  const jiraTo = dashboard.indexOf("\n];", jiraFrom);
  const jira = vm.runInNewContext(dashboard.slice(jiraFrom, jiraTo + 3) + "\nJIRA_EXPORT_FIELDS;", schema);
  for (const [column, key] of [
    ["lastChecked", "last_checked"], ["scheduledDate", "scheduled_work_date"],
    ["releaseDate", "deployment_date"], ["workingNotes", "work_notes"], ["serviceNow", "service_now_url"],
    ["relatedDocument", "related_documents"], ["testDocument", "test_documents"]
  ]) {
    const legacy = { [TICKET_PROPERTY_ALIASES[key][0]]: "[[Sample target]]" };
    const fresh = { [key]: "[[Sample target]]" };
    assert.equal(cols.find(c => c.key === column).value(fresh), cols.find(c => c.key === column).value(legacy), column);
    assert.equal(jira.find(c => c.key === column).value({}, fresh), jira.find(c => c.key === column).value({}, legacy), column);
  }

  const original = "\uFEFF---\r\nid: CR0000000\r\n\"워킹노트\": '[[Sample Work Notes]]' # keep\r\n'관련 문서':\r\n  - '[[Sample FS]]'\r\n  - '[[Sample DS]]'\r\nBS-한글: '[[Sample BS-한글.pdf]]'\r\ncustom: |\r\n  워킹노트: This is not a property\r\n---\r\n# Work log\r\n워킹노트: Manual body.\r\n";
  const expected = original.replace('"워킹노트":', '"work_notes":').replace("'관련 문서':", "'related_documents':").replace("BS-한글:", "bs_translation:");
  assert.equal(planTicketPropertyRename(original).text, expected, "Keep exact value, newline, BOM and body bytes");
  assert.equal(planTicketPropertyRename(expected).renamed.length, 0, "Safe to preview again");
  const collision = original.replace('id: CR0000000', 'id: CR0000000\r\nwork_notes: "different link"');
  assert.equal(planTicketPropertyRename(collision).conflicts[0].field, "work_notes");
  assert(planTicketPropertyRename(collision).text.includes('"워킹노트":'), "Keep both values for review");
  const { buildMigrationPlan, applyMigration, mergeDashboardCode } = await import("../scripts/migrate-ticket-properties.mjs");
  const tempParent = fs.realpathSync(os.tmpdir());
  const fixture = fs.mkdtempSync(path.join(tempParent, "snm-props-test-"));
  try {
    const vault = path.join(fixture, "vault");
    const target = path.join(vault, "Example", "티켓", "CR0000000", "CR0000000.md");
    const attachment = path.join(path.dirname(target), "CR0000000 워킹노트.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(attachment, original);
    fs.writeFileSync(target, collision);
    const params = { vaultDir: vault, rootName: "Example" };
    const nested = path.join(vault, "Nested", "티켓", "EBKG", "API", "CR0000000", "CR0000000.md");
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, original);
    const grouped = { vaultDir: vault, rootName: "Nested" };
    assert.equal(buildMigrationPlan(grouped).scannedTickets, 1);
    const duplicate = path.join(vault, "Nested", "티켓", "CR0000000", "CR0000000.md");
    fs.mkdirSync(path.dirname(duplicate), { recursive: true });
    fs.writeFileSync(duplicate, original);
    assert.throws(() => buildMigrationPlan(grouped), /Duplicate ticket/);
    const conflict = buildMigrationPlan(params);
    assert.throws(() => applyMigration(conflict, conflict.planHash, path.join(fixture, "refuse")), /conflicting/);
    assert.equal(fs.readFileSync(target, "utf8"), collision);
    fs.writeFileSync(target, original);
    const plan = buildMigrationPlan(params);
    const backup = path.join(fixture, "backup");
    assert.throws(() => applyMigration(plan, "not-the-digest", backup), /digest/);
    assert(!fs.existsSync(backup));
    assert.equal(applyMigration(plan, plan.planHash, backup).applied, 1);
    assert.equal(fs.readFileSync(target, "utf8"), expected);
    assert.equal(fs.readFileSync(attachment, "utf8"), original);
    assert.equal(fs.readFileSync(path.join(backup, path.relative(vault, target)), "utf8"), original);
    assert.equal(buildMigrationPlan(params).files.length, 0);
    const fixtureBlock = "```dataviewjs\nconst field = 'old';\n```";
    const live = "---\ntags: [keep]\n---\n\n" + fixtureBlock + "\nmanual ending\n";
    assert.equal(mergeDashboardCode(live, fixtureBlock, fixtureBlock.replace("'old'", "'new'")), live.replace("'old'", "'new'"));
  } finally {
    if (path.dirname(fixture) === tempParent && path.basename(fixture).startsWith("snm-props-test-") && fs.realpathSync(fixture) === fixture) {
      fs.rmSync(fixture, { recursive: true, force: false });
    }
  }
  console.log("Ticket property migration: canonical and legacy dashboard/Export reads, stable activity, conflict check, exact backup and readback passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
