const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const dashboard = fs.readFileSync(path.join(root, "resources", "업무현황.md"), "utf8");

const dateRangeRule = dashboard.match(/\.opus-jira-export-date-range\s*\{([^}]+)\}/)?.[1];
if (!dateRangeRule?.includes("repeat(auto-fit, minmax(min(100%, 166px), 1fr))") || !dateRangeRule.includes("align-items: start")) {
  throw new Error("Jira Export dates must stay compact and stack by panel width before clipping date/Now controls");
}

const required = [
  ".opus-jira-export-body { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-auto-rows: max-content; align-content: start; overflow-y: auto; }",
  'const DASHBOARD_RUNTIME_VERSION = "2.11.18";',
  'row.cells[0].prepend(remove)',
  'exportButton.textContent = "Jira 용 Export";',
  "function openJiraExportModal(savedReport = null)",
  "function buildJiraExportPayload(tasks, fields)",
  "function buildJiraCellTextPayload(tasks, fields)",
  "function buildJiraJsonPayload(tasks, fields)",
  "function jiraGroupedTodoDetails(tasks)",
  '[["table", "Jira 표"], ["cellText", "한 셀용 텍스트"], ["json", "JSON"]]',
  'user-select: text !important;',
  'label: "No."',
  'label: "Ticket No."',
  'label: "Description"',
  'label: "Phase"',
  'label: "Status"',
  'pending: "TO DO"',
  '"in-progress": "IN PROGRESS"',
  'done: "DONE"',
  "selectedTaskIds",
  "selectedFieldKeys",
  "fieldOrder",
  "jiraSortKey",
  "jiraSortDirection",
  "opus-jira-sortable-header",
  'key: "memo"',
  "jiraMemoValues",
  "opus-jira-memo-editor",
  'memoButton.textContent = "메모 입력"',
  "function openMemoEditor()",
  "opus-jira-memo-ticket-select",
  "opus-jira-memo-ticket-search",
  'ticketSearch.placeholder = "티켓 번호 또는 Description 검색"',
  "function jiraHtmlCell(value)",
  'basisSelect',
  'startInput.type = "date"',
  'endInput.type = "date"',
  'document.createTextNode("완료 태스크 제외")',
  'document.createTextNode("같은 티켓끼리 하나로 묶기")',
  "function collapseJiraTasksByTicket(tasks)",
  'label: "To-Do (할 일)"',
  'label: "To-Do Details (상세 내용)"',
  'label: "To-Do Result (처리 내용)"',
  'document.createTextNode("선택한 To-Do와 임시 메모를 영어로 번역")',
  "function syncTranslationOption()",
  "async function ensureEnglishTranslations()",
  'plugin.translateTextForExport(source, "en", { showProgress: false })',
  'await plugin.translateCliItems(entries.map(([, source]) => source), "en"',
  "function matchesExportFilters(task)",
  'excludeCompleted && task.status === "done"',
  '"text/html"',
  '"text/plain"',
  "opus-modal-backdrop",
  "Jira 표 복사"
];

for (const marker of required) {
  if (!dashboard.includes(marker)) throw new Error(`Jira Export marker is missing: ${marker}`);
}

if (!dashboard.includes("ticketCheckbox.indeterminate")) {
  throw new Error("Ticket and individual task selection are not synchronized");
}
if (!dashboard.includes('memoButton.classList.toggle("has-memo"')
    || !dashboard.includes("jiraMemoValues.set(selectedKey, textarea.value)")
    || !dashboard.includes('memoButton.addEventListener("click", openMemoEditor)')
    || !dashboard.includes('ticketSelect.addEventListener("change"')) {
  throw new Error("Jira Memo dialog does not update the live export preview");
}
if (!dashboard.includes('memoConfirm.textContent = "확인"') || !dashboard.includes("syncMemoStatus();") || !dashboard.includes("메모 ${memoCount}건")) {
  throw new Error("Jira memo confirmation or visible applied indicator is missing");
}
if (!dashboard.includes("const renderMemoTickets = () =>") || !dashboard.includes("taskSearchText(task).includes(needle)")) {
  throw new Error("Jira Memo ticket filtering is missing");
}
if (!dashboard.includes('html += `<li>${escapeHtml((unordered || ordered)[1])}</li>`')
    || !dashboard.includes('if (unordered) return `* ${unordered[1]}`')) {
  throw new Error("Jira memo Markdown list rendering is missing");
}
if (!dashboard.includes("[fieldOrder[index - 1], fieldOrder[index]]")) {
  throw new Error("Export field reordering is missing");
}
if (!dashboard.includes("pluginTicket?.shortDescription") || !dashboard.includes("page?.short_description")) {
  throw new Error("Description is not populated from the ticket Short Description");
}
if (!dashboard.includes("page?.status")) {
  throw new Error("Phase is not populated from the ServiceNow ticket state");
}
if (!dashboard.includes('row.className = "opus-jira-export-task-row"')) {
  throw new Error("Compact Jira task row is missing");
}
if (!dashboard.includes('more.textContent = "더 보기"')) {
  throw new Error("Jira task expand control is missing");
}
if (!dashboard.includes('ticketToggle.className = "opus-jira-export-ticket-toggle"')
    || !dashboard.includes('taskChildren.className = "opus-jira-export-ticket-tasks"')
    || !dashboard.includes("const expandedTicketIds = new Set()")
    || !dashboard.includes('chevron.textContent = expanded ? "▼" : "▶"')) {
  throw new Error("Collapsible Jira ticket task groups are missing");
}
if (!dashboard.includes(".opus-jira-export-ticket-tasks.is-collapsed")) {
  throw new Error("Collapsed Jira ticket group styling is missing");
}
if (!dashboard.includes("overflow-y: scroll") || !dashboard.includes("scrollbar-gutter: stable")) {
  throw new Error("Dedicated Jira ticket list scrollbar is missing");
}
if (!dashboard.includes("height: auto !important") || !dashboard.includes("overflow: visible !important")) {
  throw new Error("Expanded Jira ticket groups can still be clipped");
}
if (!dashboard.includes("-webkit-line-clamp: 2")) {
  throw new Error("Jira task preview clamp is missing");
}
if (!dashboard.includes('data-jira-field="${escapeAttribute(field.key)}"')) {
  throw new Error("Jira preview field sizing hooks are missing");
}
if (!dashboard.includes('.opus-jira-export-preview [data-jira-field="ticket"]')) {
  throw new Error("Jira preview Ticket No. minimum width is missing");
}
if (!dashboard.includes("width: min(1580px, 98vw)")) throw new Error("Jira Export modal width was not expanded");

const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
if (!main.includes('async translateTextForExport(content, target = "en", { showProgress = true } = {})')
    || !main.includes('this.translateWithBudget(translate.api, masked, "auto", target)')) {
  throw new Error("Jira Export English translation bridge is missing");
}

const collapseStart = dashboard.indexOf("function collapseJiraTasksByTicket(");
const collapseEnd = dashboard.indexOf("\nasync function copyJiraExportPayload", collapseStart);
if (collapseStart < 0 || collapseEnd < 0) throw new Error("Jira ticket grouping function was not found");
const normalizeStart = dashboard.indexOf("function normalizeJiraDetailLines(");
const payloadStart = dashboard.indexOf("function buildJiraExportPayload(", normalizeStart);
if (normalizeStart < 0 || payloadStart < 0) throw new Error("Jira To-Do detail formatter was not found");
const detailHelpers = dashboard.slice(normalizeStart, payloadStart);
const collapse = Function(`${detailHelpers}\n${dashboard.slice(collapseStart, collapseEnd)}; return collapseJiraTasksByTicket;`)();
const grouped = collapse([
  { ticketId: "CR1", status: "done", text: "첫 번째", details: "상세 A", result: "처리 A", dueDate: "2026-08-24" },
  { ticketId: "CR1", status: "in-progress", text: "두 번째", details: "상세 B", result: "처리 B", dueDate: "2026-08-25" },
  { ticketId: "SR1", status: "pending", text: "세 번째", details: "" }
]);
if (grouped.length !== 2) throw new Error("Same-ticket Jira rows were not collapsed");
if (grouped[0].status !== "in-progress" || !grouped[0].text.includes("첫 번째") || !grouped[0].details.includes("상세 B")) {
  throw new Error("Grouped Jira row did not preserve task titles, details, or mixed status");
}
if (!grouped[0].details.includes("1. 첫 번째\n   - 상세 A") || grouped[0].details.includes("• -")) {
  throw new Error("Grouped Jira To-Do details are not separated into clean numbered bullet blocks");
}
if (grouped[0].result !== "처리 A\n처리 B") throw new Error("Grouped Jira row did not preserve To-Do results");

console.log("Jira export checks passed");
