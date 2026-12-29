const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getEventListeners } = require("node:events");
const file = process.argv[2] || path.join(__dirname, "../resources/업무현황.md");
const source = fs.readFileSync(file, "utf8").replaceAll("\r", "");
const init = source.slice(source.indexOf("const container = dv.container;"), source.indexOf("// END DASHBOARD LIFETIME"));
const events = source.slice(source.indexOf("function outsideClickHandler("), source.lastIndexOf("renderAll();"));
const start = new Function("dv", "app", "document", "window", "refreshAllTodoItems", "renderAll", `
  const syncAiWikiButton = () => {}, activeView = "todo", settings = {}, searchKeyword = "";
  const ensureVisibleTicketDetails = async () => {};
  ${init}
  ${events}
  return {dashboardRun, dashboardTimeout, clearDashboardTimeout};
`);
const cleanups = [], refs = new Set(), timers = new Set(), document = new EventTarget();
const dv = { container: {}, component: { register: fn => cleanups.push(fn) } };
const app = { workspace: {
  on(name, fn) { const ref = {name, fn}; refs.add(ref); return ref; },
  offref(ref) { assert(refs.delete(ref)); }
} };
const clock = {setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }};
let renders = 0;
const run = () => start(dv, app, document, clock, async () => {}, () => ++renders);
const emit = key => [...refs].find(ref => ref.name.endsWith(key)).fn();
const counts = () => [getEventListeners(document, "click").length, refs.size, timers.size, cleanups.length];
(async () => {
  let last;
  for (let i = 0; i < 1000; ++i) {
    last = run();
    emit("ticket-activity-changed");
    emit("ticket-activity-changed");
    last.dashboardTimeout(() => {}, 180);
    assert.deepEqual(counts(), [1, 6, 2, 1]);
  }
  const pending = emit("todo-workflow-changed");
  run();
  await pending;
  assert.equal(renders, 0, "stale async refresh");
  assert.equal(last.dashboardRun.disposed, true);
  assert.deepEqual(counts(), [1, 6, 0, 1]);
  emit("todo-sort-changed");
  assert.equal(renders, 1);
  emit("ticket-activity-changed");
  cleanups.pop()();
  assert.deepEqual(counts(), [0, 0, 0, 0]);
  run();
  dv.component = { register: fn => cleanups.push(fn) };
  run();
  cleanups.shift()();
  assert.deepEqual(counts(), [1, 6, 0, 1]);
  cleanups.pop()();
  assert.deepEqual(counts(), [0, 0, 0, 0]);
  console.log("1000 renders: 1 click / 6 workspace / 1 cleanup; unload: all zero");
})().catch(e => { console.error(e); process.exitCode = 1; });
