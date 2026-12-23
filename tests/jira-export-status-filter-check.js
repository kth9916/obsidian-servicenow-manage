const fs = require("fs"), path = require("path"), assert = require("assert");
const source = fs.readFileSync(path.join(__dirname, "..", "resources", "업무현황.md"), "utf8");
const start = source.indexOf("    function matchesExportFilters(task) {");
const end = source.indexOf("    const filteredTasks =", start);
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
const modal = source.slice(source.indexOf("function openJiraExportModal("), source.indexOf("\nfunction todoCalendarDate("));
const reset = modal.slice(modal.indexOf('    resetDates.addEventListener("click"'), modal.indexOf('    completedCheckbox.addEventListener("change"'));
const dates = ["2026-12-07", "2026-12-25"].map(value => ({
    value, caption: value, ownerDocument: { defaultView: { Event } },
    dispatchEvent(event) { if (event.type === "input") this.caption = this.value || "empty"; }
}));
const clear = Function("startInput", "endInput", `
    let startDate = startInput.value, endDate = endInput.value, refreshes = 0;
    const renderTasks = () => refreshes++;
    const resetDates = { addEventListener(type, fn) { this.click = fn; } };
    ${reset}
    resetDates.click();
    return [startDate, endDate, refreshes];
`);
assert.deepEqual(clear(...dates), ["", "", 1]);
assert.deepEqual(dates.map(input => [input.value, input.caption]), [["", "empty"], ["", "empty"]]);
const initialization = modal.match(/    const exportSourceTasks = .*\r?\n    const selectedTaskIds = .*;/)?.[0];
const filtersAndSelection = modal.slice(modal.indexOf("    function taskDate(task)"), modal.indexOf("    const memoKey ="));
assert(initialization && filtersAndSelection.includes("const selectedTasks ="));
const open = Function("todoItems", initialization + "\n" + `
    let selectedTodoStatuses = new Set(["pending"]);
    const exportGroup = {value:""};
    const inTicketGroup = (id, group) => !group || group === id;
    const dateBasis = "due";
    let keyword = "", excludeCompleted = false;
    let startDate = "", endDate = "";
    const taskList = { scrollTop: 0 };
    function renderTasks() {}
    function renderPreview() {}
    ${filtersAndSelection}
    return {
        setDates(from, to) { startDate = from; endDate = to; },
        setGroup(value) { exportGroup.value = value; },
        setFilters(query, statuses, exclude) {
            keyword = query; selectedTodoStatuses = new Set(statuses); excludeCompleted = exclude;
        },
        choose(id) { selectedTaskIds.add(id); },
        removePreviewRow,
        setFilteredTaskSelection,
        visible() { return filteredTasks().map(task => task.id); },
        preview() { return selectedTasks().map(task => task.id); }
    };
`);
const reportTasks = ["2026-12-07", "2026-12-08", "2026-12-15"].map((dueDate, id) => ({ id, dueDate, status: "pending" }));
const report = open(reportTasks);
const folders = open(reportTasks.map(task => ({...task, ticketId: task.id === 1 ? "API" : "UI"})));
folders.setGroup("API");
folders.setFilteredTaskSelection(true);
folders.setGroup("UI");
assert.deepEqual(folders.visible(), [0,2]);
assert.deepEqual(folders.preview(), [1]);
folders.setFilteredTaskSelection(true);
assert.deepEqual(folders.preview(), [1,0,2]);
folders.setFilteredTaskSelection(false);
assert.deepEqual(folders.preview(), [1]);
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
const bulk = open([
    ...reportTasks.map((task, index) => ({ ...task, ticketId: "CR0", text: `target task ${index}` })),
    { id: 3, status: "done", dueDate: "2026-12-08", text: "target done task" },
    { id: 4, status: "waiting", dueDate: "2026-12-08", text: "target waiting task" },
    { id: 5, status: "pending", dueDate: "2026-12-08", text: "other task" }
]);
const statuses = ["pending", "done", "waiting"];
const narrow = () => { bulk.setDates("2026-12-07", "2026-12-08"); bulk.setFilters("target", ["pending", "done"], true); };
const widen = () => { bulk.setDates("", ""); bulk.setFilters("", statuses, false); };
bulk.choose(2);
bulk.choose(3);
narrow();
assert.deepEqual(bulk.visible(), [0, 1], "date, search, status, and completed filters determine the scope together");
bulk.setFilteredTaskSelection(true);
assert.deepEqual(bulk.preview(), [2, 3, 0, 1]);
widen();
assert.deepEqual(bulk.preview(), [2, 3, 0, 1], "filtered bulk selection appends without changing earlier selections");
narrow();
bulk.setFilteredTaskSelection(false);
assert.deepEqual(bulk.preview(), [2, 3]);
widen();
assert.deepEqual(bulk.preview(), [2, 3], "clear removes only visible tasks, including when a hidden task belongs to the same ticket");
bulk.setFilters("no results", statuses, false);
assert.deepEqual(bulk.preview(), [2, 3]);
bulk.removePreviewRow({ id: 2 });
bulk.choose(2);
assert.deepEqual(bulk.preview(), [3, 2], "reselecting moves an item to the end");
bulk.setFilteredTaskSelection(false);
bulk.setFilteredTaskSelection(true);
widen();
assert.deepEqual(bulk.preview(), [3, 2], "neither bulk action changes selection when the filtered list is empty");
bulk.removePreviewRow({ jiraExportMembers: [{id: 3}, {id: 2}] });
assert.deepEqual(bulk.preview(), []);
console.log("Jira Export filter checks passed: empty default, combined filters, and bulk selection and clearing limited to matching tasks.");
