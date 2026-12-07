const fs = require("fs"), path = require("path"), assert = require("assert");
const source = fs.readFileSync(path.join(__dirname, "..", "resources", "업무현황.md"), "utf8");
const start = source.indexOf("    function matchesExportFilters(task) {");
const end = source.indexOf("    const selectedTasks =", start);
assert(start > 0 && end > start);
const factory = Function("selectedTodoStatuses", "keyword", "excludeCompleted", "startDate", "endDate", "taskDate",
  source.slice(start, end) + "; return matchesExportFilters;");
const tasks = ["pending", "in-progress", "waiting", "done"].map((status, index) => ({ id: index, status, ticketId: "CR0", text: `task ${status}`, dateTime: "2026-10-19" }));
const select = (statuses, keyword = "", exclude = false, from = "", to = "") => tasks.filter(factory(new Set(statuses), keyword, exclude, from, to, task => task.dateTime));
assert.equal(select(tasks.map(task => task.status)).length, 4);
assert.deepEqual(select(["in-progress", "done"]).map(task => task.status), ["in-progress", "done"]);
assert.equal(select([]).length, 0);
assert.deepEqual(select(["in-progress", "done"], "done").map(task => task.status), ["done"]);
assert.deepEqual(select(["in-progress", "done"], "", true).map(task => task.status), ["in-progress"]);
assert.equal(select(["in-progress", "done"], "", false, "2026-10-20").length, 0);
assert.equal(select(["in-progress", "done"], "", false, "", "2026-10-18").length, 0);
assert(source.includes("state.enabled !== false || exportSourceTasks.some(task => task.status === state.key)"));
assert(source.includes('statusSummary.textContent = "To-Do Status · 전체"'));
assert(source.includes("allStatusCheckbox.indeterminate"));
assert(source.includes("selectedTaskIds.has(task.id) && matchesExportFilters(task)"));
const modal = source.slice(source.indexOf("function openJiraExportModal("), source.indexOf("\nfunction todoCalendarDate("));
const initialization = modal.match(/    const exportSourceTasks = .*\r?\n    const selectedTaskIds = .*;/)?.[0];
const filtersAndSelection = modal.slice(modal.indexOf("    function taskDate(task)"), modal.indexOf("    const memoKey ="));
assert(initialization && filtersAndSelection.includes("const selectedTasks ="));
const open = Function("todoItems", initialization + "\n" + `
    const selectedTodoStatuses = new Set(["pending"]);
    const dateBasis = "due", keyword = "", excludeCompleted = false;
    let startDate = "", endDate = "";
    ${filtersAndSelection}
    return {
        setDates(from, to) { startDate = from; endDate = to; },
        choose(id) { selectedTaskIds.add(id); },
        preview() { return selectedTasks().map(task => task.id); }
    };
`);
const reportTasks = ["2026-12-07", "2026-12-08", "2026-12-15"].map((dueDate, id) => ({ id, dueDate, status: "pending" }));
const report = open(reportTasks);
assert.deepEqual(report.preview(), [], "a new export starts with no selected tasks");
report.setDates("2026-12-07", "2026-12-08");
assert.deepEqual(report.preview(), [], "a due-date filter does not select visible tasks");
report.choose(0);
assert.deepEqual(report.preview(), [0]);
report.setDates("", "");
assert.deepEqual(report.preview(), [0], "clearing a date filter keeps just the tasks already selected");
report.choose(2);
assert.deepEqual(report.preview(), [0, 2], "one out-of-period task can be added without adding others");
assert.deepEqual(open(reportTasks).preview(), [], "reopening Export starts a fresh selection");
console.log("Jira Export status filter checks passed: multiple/all/none, keyword/date/completion intersections, shared state names, inactive history and common export pipeline.");
