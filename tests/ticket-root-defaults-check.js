const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8");
const getMethod = (start, next) => source.slice(source.indexOf(start), source.indexOf(next, source.indexOf(start)));
const ctx = vm.createContext({
  ...require("../resources/ticket-properties.js"),
  normalizeTicketId: id => /^(?:CR|SR|INC)\d+$/.test(String(id || "").trim().toUpperCase()) ? id.trim().toUpperCase() : "",
  queueMicrotask, console: { warn: () => {} }
});
vm.runInContext(getMethod("function mergeTicketRootDefaults", "class TodoDetailEntryModal") + "\nthis.Plugin = class {" +
  getMethod("  ticketWithRootDefaults(ticketId, rootFile = null)", "  meetingTicketIdsForFile(file)") +
  getMethod("  async savePluginData()", "  aiWikiFolder()") + "};", ctx);
const tick = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  const a = "CR0000000", b = "INC0000000", c = "SR0000000";
  const files = {
    [a]: { id: a, frontmatter: { short_description: "Note summary", description: "Note details", status: "Open", assigned_person: "Note assignee", target_qa_completion_date: "2026-01-15", evidence: "Unrelated" } },
    [b]: { id: b, frontmatter: { "Short Description": "Incident summary", service_now_priority: "High", lastSyncedAt: "Fake success", entries: ["Fake history"], sysId: "Internal ID" } },
    [c]: { id: c, frontmatter: { purpose: " ", description: null } }
  };
  const plugin = new ctx.Plugin();
  plugin.data = { tickets: { [a]: { ticketId: a, shortDescription: "Saved summary", description: "  ", state: "In Progress", entries: [{ id: 1 }], translations: { saved: true }, lastError: "Keep failure" } } };
  plugin.settings = {};
  plugin.rootTicketFile = id => files[id];
  plugin.rootTicketIdFromFile = file => file.id;
  plugin.app = { metadataCache: { getFileCache: file => ({ frontmatter: file.frontmatter }) } };
  let writes = [], failNext = true;
  plugin.saveData = async value => {
    writes.push(JSON.parse(JSON.stringify(value)));
    if (failNext) { failNext = false; throw new Error("Test write failure"); }
  };

  assert.equal(plugin.ticketWithRootDefaults(b, files[a]), undefined, "reject another ticket as the source");
  const saved = plugin.ticketWithRootDefaults(a);
  assert.equal(saved.shortDescription, "Saved summary");
  assert.equal(saved.description, "Note details");
  assert.equal(saved.state, "In Progress");
  assert.equal(saved.assignedTo, "Note assignee");
  assert.equal(saved.targetQaCompletionDate, "2026-01-15");
  assert.equal(saved.entries[0].id, 1);
  assert.equal(saved.translations.saved, true);
  assert.equal(saved.lastError, "Keep failure");
  assert.equal(saved.evidence, undefined);
  const recovered = plugin.ticketWithRootDefaults(b, files[b]);
  assert.equal(recovered.shortDescription, "Incident summary");
  assert.equal(recovered.serviceNowPriority, "High");
  assert.equal(recovered.entries.length, 0);
  assert.equal(recovered.lastSyncedAt, undefined);
  assert.equal(recovered.sysId, undefined);
  assert.equal(plugin.ticketWithRootDefaults(c), undefined, "no empty cache record");
  await tick();
  assert.equal(writes.length, 1, "recovery writes are batched");
  assert.equal(plugin.ticketRootDefaultsDirty, true, "failed write stays eligible for retry");
  plugin.ticketWithRootDefaults(b);
  await tick();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].tickets[b].shortDescription, "Incident summary");
  plugin.ticketWithRootDefaults(a);
  await tick();
  assert.equal(writes.length, 2, "existing values do not cause another write");

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const order = [];
  plugin.saveData = async value => {
    order.push(value.settings.marker);
    if (value.settings.marker === "first") await gate;
  };
  plugin.settings = { marker: "first" };
  const first = plugin.savePluginData();
  await tick();
  plugin.settings = { marker: "second" };
  const second = plugin.savePluginData();
  await tick();
  assert.deepEqual(order, ["first"], "queued writes cannot overtake an active write");
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first", "second"]);
  console.log("Managed ticket root recovery checks passed: confirmed properties only, preservation, batching, retry and serialized persistence.");
})().catch(error => { console.error(error); process.exitCode = 1; });
