(async () => {
/*****************************************************************
 * ServiceNow 업무 현황
 *
 * 기능
 * - 전체 검색
 * - Notion 형태의 동적 필터
 * - 다중 정렬
 * - 표시 필드 선택 및 저장
 * - 컬럼 너비 드래그 조절 및 저장
 * - 행 높이 조절 및 저장
 * - 관련/테스트 문서 내부 링크 아이콘화
 * - 최근/전체 작업 일지 조회
 * - 작업 일지 신규 추가
 * - To-Do 3단계 칸반 보드 및 티켓별 그룹
 *****************************************************************/


// ================================================================
// 1. 초기화
// ================================================================

const container = dv.container;
// BEGIN DASHBOARD LIFETIME
// Dataview reuses a renderer across index revisions. Register just one
// unload callback on it, without retaining the first execution's scope.
const lifetimeKey = Symbol.for("servicenow-manage.dashboard.lifetime");
const renderKey = Symbol.for("servicenow-manage.dashboard.render");
const owner = dv.component || container;
let lifetime = owner[lifetimeKey];
if (!lifetime || lifetime.signal.aborted) {
    lifetime = owner[lifetimeKey] = new AbortController();
    dv.component?.register?.(lifetime.abort.bind(lifetime));
}
owner[renderKey]?.dispose();
container[renderKey]?.dispose();
const dashboardRun = { dispose: disposeDashboard, refs: [], timers: new Set(), disposed: false };
owner[renderKey] = container[renderKey] = dashboardRun;
lifetime.signal.addEventListener("abort", disposeDashboard, { once: true });
function disposeDashboard() {
    if (dashboardRun.disposed) return;
    dashboardRun.disposed = true;
    lifetime.signal.removeEventListener("abort", disposeDashboard);
    document.removeEventListener("click", outsideClickHandler);
    for (const ref of dashboardRun.refs.splice(0)) app.workspace.offref(ref);
    for (const timer of dashboardRun.timers) window.clearTimeout(timer);
    dashboardRun.timers.clear();
    if (owner[renderKey] === dashboardRun) delete owner[renderKey];
    if (container[renderKey] === dashboardRun) delete container[renderKey];
}
function dashboardTimeout(callback, delay) {
    if (dashboardRun.disposed) return;
    const timer = window.setTimeout(() => {
        dashboardRun.timers.delete(timer);
        if (!dashboardRun.disposed) return callback();
    }, delay);
    dashboardRun.timers.add(timer);
    return timer;
}
function clearDashboardTimeout(timer) {
    if (dashboardRun.timers.delete(timer)) window.clearTimeout(timer);
}
function onDashboardEvent(name, callback) {
    dashboardRun.refs.push(app.workspace.on(name, (...args) => {
        if (!dashboardRun.disposed) return callback(...args);
    }));
}
// END DASHBOARD LIFETIME

container.innerHTML = "";
container.classList.add("opus-dashboard");
app.plugins?.getPlugin?.("servicenow-manage")?.bindDashboardInterfaceLocale?.(container, dv.component);

// BEGIN SHARED TICKET PROPERTY ACCESS
// Stored keys are independent of the display language. Aliases are read for
// existing Vaults; new writes use the same English key in every language.
const TICKET_PROPERTY_ALIASES = Object.freeze({
  scheduled_work_date: Object.freeze(["작업예정일"]),
  last_checked: Object.freeze(["마지막확인", "마지막 확인"]),
  related_documents: Object.freeze(["관련 문서"]),
  test_documents: Object.freeze(["테스트 문서"]),
  work_notes: Object.freeze(["워킹노트"]),
  bs_translation: Object.freeze(["BS-한글"]),
  service_now_url: Object.freeze(["서비스나우"]),
  deployment_date: Object.freeze(["배포일", "deployment_finish"]),
  jira_comments: Object.freeze(["Jira 댓글"]),
  report_materials: Object.freeze(["보고자료"])
});
const LEGACY_TICKET_PROPERTY_KEYS = Object.freeze(Object.fromEntries(
  Object.entries(TICKET_PROPERTY_ALIASES).flatMap(([key, aliases]) => aliases.map(alias => [alias, key]))
));

function canonicalTicketProperty(key) {
  return Object.hasOwn(LEGACY_TICKET_PROPERTY_KEYS, key) ? LEGACY_TICKET_PROPERTY_KEYS[key] : key;
}

function ticketPropertyAliases(key) {
  return Object.hasOwn(TICKET_PROPERTY_ALIASES, key) ? TICKET_PROPERTY_ALIASES[key] : [];
}

function readTicketProperty(record, key) {
  const canonical = canonicalTicketProperty(key);
  if (Object.hasOwn(record || {}, canonical)) return record[canonical];
  // An explicitly emptied canonical field must not resurrect a stale alias.
  const aliases = ticketPropertyAliases(canonical);
  const present = aliases.filter(alias => Object.hasOwn(record || {}, alias));
  return present.length ? record[present.find(alias => hasTicketPropertyValue(record[alias])) ?? present[0]] : undefined;
}

function hasTicketPropertyValue(value) {
  return value != null && (typeof value !== "string" || value.trim() !== "")
    && (!Array.isArray(value) || value.length > 0);
}

function setTicketProperty(record, key, value) {
  const canonical = canonicalTicketProperty(key);
  const previous = readTicketProperty(record, canonical);
  record[canonical] = value;
  for (const alias of ticketPropertyAliases(canonical)) {
    if (!Object.hasOwn(record, alias)) continue;
    // An edit may retire the old representation of the very field it edits.
    // Preserve an independently set, conflicting value for manual resolution.
    const legacy = record[alias];
    if (!hasTicketPropertyValue(legacy) || JSON.stringify(legacy) === JSON.stringify(previous)) delete record[alias];
  }
}
// END SHARED TICKET PROPERTY ACCESS

function dashboardCaption(message) {
    return app.plugins?.getPlugin?.("servicenow-manage")?.uiCaption?.(message) ?? message;
}

function dashboardLocaleTag() {
    return app.plugins?.getPlugin?.("servicenow-manage")?.uiLocaleTag?.() || "ko-KR";
}

function dashboardNotice(message, timeout) {
    return new Notice(dashboardCaption(message), timeout);
}

// Layout nodes must not pass through dv.el: even empty Markdown renders a span.
function dashboardElement(tag, text = "", options = {}) {
    const parent = options.container || container;
    const element = (parent.ownerDocument || document).createElement(tag);
    element.textContent = text == null ? "" : String(text);
    if (options.cls) element.className = Array.isArray(options.cls) ? options.cls.join(" ") : options.cls;
    for (const [key, value] of Object.entries(options.attr || {})) element.setAttribute(key, String(value));
    if (options.placeholder != null) element.setAttribute("placeholder", options.placeholder);
    parent.appendChild(element);
    return element;
}


// ================================================================
// 2. 설정
// ================================================================

const SETTINGS_KEY = [
    "opus-dashboard",
    app.vault.getName(),
    dv.current()?.file?.path ?? "default"
].join(":");

const SETTINGS_SCHEMA_VERSION = 17;

const DEFAULT_ROW_HEIGHT = 29;

const ROOT_FOLDER = "__SERVICENOW_ROOT_FOLDER__";

// 플러그인이 관리하는 업무현황 실행 영역의 버전입니다.
const DASHBOARD_RUNTIME_VERSION = "2.11.18";
const DASHBOARD_LAYOUT_REVISION = "2026-12-29-dashboard-lifetime";
const TABLE_EDITABLE_DATE_MIN_WIDTH = 190;
const ticketDateProperties = { releaseDate: "deployment_date", scheduledDate: "scheduled_work_date", lastChecked: "last_checked" };
const editableDateColumns = new Set(Object.keys(ticketDateProperties));
function tableColumnWidth(key, value) {
    const width = Number(value ?? DEFAULT_COLUMN_WIDTHS[key] ?? 100);
    return Math.max(editableDateColumns.has(key) ? TABLE_EDITABLE_DATE_MIN_WIDTH : 36, Number.isFinite(width) ? width : 100);
}

const DEFAULT_COLUMN_WIDTHS = {
    file: 52,
    id: 120,
    status: 205,
    category: 58,
    priority: 82,
    purpose: 120,
    shortDescription: 220,
    serviceNowPriority: 110,
    ticketCreator: 150,
    ticketRequester: 150,
    serviceNowCreated: 145,
    assignmentGroup: 120,
    assignedPerson: 150,
    serviceNowCategory: 260,
    serviceNowUpdated: 145,
    estimatedQaCompletionDate: 160,
    targetQaCompletionDate: 160,
    actualReleaseDate: 145,
    releaseDate: TABLE_EDITABLE_DATE_MIN_WIDTH,
    scheduledDate: TABLE_EDITABLE_DATE_MIN_WIDTH,
    lastChecked: TABLE_EDITABLE_DATE_MIN_WIDTH,
    latestWorkLog: 260,
    todoSummary: 142,
    serviceNow: 92,
    jira: 52,
    workingNotes: 72,
    bs: 46,
    fs: 46,
    ds: 46,
    ut: 52,
    relatedDocument: 82,
    testDocument: 82,
    created: 135,
    updated: 135
};


// ================================================================
// 3. 공통 유틸리티
// ================================================================

function isEmpty(value) {
    return (
        value == null
        || value === ""
        || (
            Array.isArray(value)
            && value.length === 0
        )
    );
}

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function escapeAttribute(value) {
    return escapeHtml(value);
}

function getFileName(path) {
    return String(path ?? "")
        .split("/")
        .pop()
        .replace(/\.md$/i, "");
}

function isExternalUrl(value) {
    return (
        typeof value === "string"
        && /^(https?:\/\/|mailto:|obsidian:\/\/)/i.test(
            value.trim()
        )
    );
}

function normalizeDate(value) {
    if (isEmpty(value)) {
        return "";
    }

    if (typeof value?.toFormat === "function") {
        return value.toFormat("yyyy-MM-dd");
    }

    if (
        value instanceof Date
        && !Number.isNaN(value.getTime())
    ) {
        return value.toISOString().slice(0, 10);
    }

    const text = String(value).trim();
    const ddmmyyyy = text.match(/^(\d{2})-(\d{2})-(\d{4})/);
    if (ddmmyyyy) {
        return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
    }

    const matched = text.match(
        /\d{4}-\d{2}-\d{2}/
    );

    return matched?.[0] ?? text;
}

function normalizeDateTime(value) {
    if (isEmpty(value)) {
        return "";
    }

    if (typeof value?.toFormat === "function") {
        return value.toFormat("yyyy-MM-dd HH:mm");
    }

    if (
        value instanceof Date
        && !Number.isNaN(value.getTime())
    ) {
        return formatDateTime(value);
    }

    const text = String(value).trim();
    const ddmmyyyy = text.match(/^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}:\d{2})(?::\d{2})?)?/);
    if (ddmmyyyy) {
        const timePart = ddmmyyyy[4] ? ` ${ddmmyyyy[4]}` : "";
        return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}${timePart}`;
    }

    const yyyymmdd = text.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2})(?::\d{2})?)?/);
    if (yyyymmdd) {
        const timePart = yyyymmdd[2] ? ` ${yyyymmdd[2]}` : "";
        return `${yyyymmdd[1]}${timePart}`;
    }

    return String(value);
}

function normalizeValue(value) {
    if (isEmpty(value)) {
        return "";
    }

    if (Array.isArray(value)) {
        return value
            .map(normalizeValue)
            .filter(Boolean)
            .join(" ");
    }

    if (
        typeof value === "object"
        && value.dateTime !== undefined
        && value.text !== undefined
    ) {
        return [
            value.dateTime ?? "",
            value.text ?? ""
        ]
            .filter(Boolean)
            .join(" ");
    }

    if (
        typeof value === "object"
        && value.path
    ) {
        return [
            value.path,
            value.display,
            getFileName(value.path)
        ]
            .filter(Boolean)
            .join(" ");
    }

    if (typeof value?.toFormat === "function") {
        return value.toFormat(
            "yyyy-MM-dd HH:mm"
        );
    }

    return String(value);
}

function stripMarkdown(value) {
    return String(value ?? "")
        .replace(/!\[\[([^\]]+)]]/g, "$1")
        .replace(
            /\[\[([^|\]]+)\|([^\]]+)]]/g,
            "$2"
        )
        .replace(/\[\[([^\]]+)]]/g, "$1")
        .replace(
            /\[([^\]]+)]\([^)]+\)/g,
            "$1"
        )
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^[\s>*+-]+/, "")
        .trim();
}

function formatDateTime(date = new Date()) {
    const parts = new Intl.DateTimeFormat(
        "ko-KR",
        {
            timeZone: "Asia/Seoul",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
        }
    ).formatToParts(date);

    const values = Object.fromEntries(
        parts.map(part => [
            part.type,
            part.value
        ])
    );

    return (
        `${values.year}-${values.month}-${values.day} `
        + `${values.hour}:${values.minute}`
    );
}

function createControlId(prefix) {
    createControlId.sequence =
        (createControlId.sequence ?? 0) + 1;

    return [
        prefix,
        Date.now(),
        createControlId.sequence
    ].join("-");
}


// ================================================================
// 4. 컬럼 정의
// ================================================================

const columns = [
    {
        key: "file",
        label: "File",
        value: page => page.file,
        type: "file",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "id",
        label: "티켓 번호",
        value: page => page.id,
        type: "cr",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "status",
        label: "상태",
        value: page => page.status,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "category",
        label: "구분",
        value: page => page.category,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "priority",
        label: "업무 Priority",
        value: page => page.priority,
        type: "editablePriority",
        filterType: "select",
        sortType: "priority"
    },
    {
        key: "purpose",
        label: "Purpose",
        value: page => page.purpose,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    ...[
        ["incident_impact", "영향도"], ["incident_urgency", "긴급도"],
        ["incident_caller", "신고자"], ["incident_configuration_item", "구성 항목"],
        ["incident_business_service", "서비스"], ["incident_subcategory", "세부 분류"],
        ["incident_hold_reason", "보류 사유"], ["incident_opened_at", "접수일"],
        ["incident_resolved_at", "해결일"], ["incident_closed_at", "종료일"],
        ["incident_resolution_code", "해결 코드"], ["incident_resolution_notes", "해결 내용"],
        ["incident_resolved_by", "해결자"]
    ].map(([key, label]) => ({ key, label: `${label} (INC)`, value: page => page[key], type: "text", filterType: "text", sortType: "text" })),
    {
        key: "shortDescription",
        label: "Short Description",
        value: page => page.short_description || page.shortDescription || page.purpose,
        type: "text",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "serviceNowPriority",
        label: "ServiceNow Priority",
        value: page => page.service_now_priority,
        type: "text",
        filterType: "select",
        sortType: "priority"
    },
    {
        key: "ticketCreator",
        label: "Ticket Creator",
        value: page => page.ticket_creator,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "ticketRequester",
        label: "Ticket Requester",
        value: page => page.ticket_requester,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "serviceNowCreated",
        label: "ServiceNow 생성일",
        value: page => page.service_now_created,
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "assignmentGroup",
        label: "Assignment Group",
        value: page => page.assignment_group,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "assignedPerson",
        label: "Assigned Person",
        value: page => page.assigned_person,
        type: "text",
        filterType: "select",
        sortType: "text"
    },
    {
        key: "serviceNowCategory",
        label: "ServiceNow Category",
        value: page => page.service_now_category,
        type: "text",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "serviceNowUpdated",
        label: "ServiceNow 수정일",
        value: page => page.service_now_updated,
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "estimatedQaCompletionDate",
        label: "Estimated QA Completion Date",
        value: page => page.estimated_qa_completion_date || page.estimated_qa_completion || page.estimatedQaCompletionDate || page["Estimated QA Completion Date"],
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "targetQaCompletionDate",
        label: "Target QA Completion Date",
        value: page => page.target_qa_completion_date || page.target_qa_completion || page.targetQaCompletionDate || page["Target QA Completion Date"],
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "actualReleaseDate",
        label: "Actual Release Date",
        value: page => page.actual_release_date || page.actualReleaseDate || page["Actual Release Date"],
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "releaseDate",
        label: "배포일",
        value: page => readTicketProperty(page, "deployment_date") ?? page.release_date ?? page.releaseDate,
        type: "date",
        filterType: "date",
        sortType: "date"
    },
    {
        key: "scheduledDate",
        label: "작업예정일",
        value: page => readTicketProperty(page, "scheduled_work_date"),
        type: "date",
        filterType: "date",
        sortType: "date"
    },
    {
        key: "lastChecked",
        label: "마지막확인",
        value: page => readTicketProperty(page, "last_checked"),
        type: "date",
        filterType: "date",
        sortType: "date"
    },
    {
        key: "latestWorkLog",
        label: "최근 작업일지",
        value: (_page, item) => {
            const log = item?.latestWorkLog;
            if (!log) return "";
            if (log.dateTime && log.text) return `[${log.dateTime}] ${log.text}`;
            return log.text || log.dateTime || "";
        },
        type: "latestWorkLog",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "todoSummary",
        label: "To-Do",
        value: (_page, item) => {
            return activeTodoStatuses().filter(state => state.key !== "done")
                .map(state => `${state.label} ${item?.todos?.filter(todo => todo.status === state.key).length || 0}`).join(" · ");
        },
        type: "todoSummary",
        filterType: "text",
        sortType: "text"
    },
    {
        key: "serviceNow",
        label: "ServiceNow",
        value: page => readTicketProperty(page, "service_now_url"),
        type: "external",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "ServiceNow 열기"
    },
    {
        key: "jira",
        label: "Jira",
        value: page => page.jira,
        type: "external",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "Jira 열기"
    },
    {
        key: "workingNotes",
        label: "워킹노트",
        value: page => readTicketProperty(page, "work_notes"),
        type: "smartLink",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "워킹노트 열기"
    },
    {
        key: "bs",
        label: "BS",
        value: page => page.BS,
        type: "external",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "BS 열기"
    },
    {
        key: "fs",
        label: "FS",
        value: page => page.FS,
        type: "external",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "FS 열기"
    },
    {
        key: "ds",
        label: "DS",
        value: page => page.DS,
        type: "external",
        filterType: "presence",
        sortType: "presence",
        linkTitle: "DS 열기"
    },
    {
        key: "ut",
        label: "UT",
        value: page => page.ut,
        type: "smartLink",
        filterType: "presence",
        sortType: "text",
        linkTitle: "UT 문서 열기"
    },
    {
        key: "relatedDocument",
        label: "관련 문서",
        value: page => readTicketProperty(page, "related_documents"),
        type: "documentIcon",
        filterType: "presence",
        sortType: "text",
        linkTitle: "관련 문서 열기"
    },
    {
        key: "testDocument",
        label: "테스트 문서",
        value: page => readTicketProperty(page, "test_documents"),
        type: "documentIcon",
        filterType: "presence",
        sortType: "text",
        linkTitle: "테스트 문서 열기"
    },
    {
        key: "created",
        label: "생성일",
        value: page => page.created,
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    },
    {
        key: "updated",
        label: "수정일",
        value: page => page.updated,
        type: "dateTime",
        filterType: "date",
        sortType: "dateTime"
    }
];

const mappedTemplateProperties = new Set([
    "id", "category", "status", "purpose", "short_description", "priority", "service_now_priority",
    "ticket_creator", "ticket_requester", "service_now_created", "assignment_group",
    "assigned_person", "service_now_category", "service_now_updated",
    "estimated_qa_completion_date", "target_qa_completion_date", "actual_release_date",
    "deployment_date", "scheduled_work_date",
    "last_checked", "service_now_url", "jira", "BS", "FS", "DS", "ut", "related_documents",
    "test_documents", "work_notes", "created", "updated"
]);
const hiddenTemplateProperties = new Set(["change_complexity", "status_changed", "sla_basis"]);
const templatePath = app.plugins?.getPlugin?.("servicenow-manage")?.ticketTemplatePath?.() || `${ROOT_FOLDER}/Templates/티켓 템플릿.md`;
const ticketTemplateFile = app.vault.getAbstractFileByPath(templatePath);
if (ticketTemplateFile?.extension === "md") {
    try {
        const templateSource = await app.vault.cachedRead(ticketTemplateFile);
        const frontmatter = templateSource.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
        const propertyNames = [...frontmatter.matchAll(/^([^\s:#][^:]*):/gm)]
            .map(match => canonicalTicketProperty(match[1].trim().replace(/^["']|["']$/g, "")))
            .filter(Boolean);
        for (const property of propertyNames) {
            if (mappedTemplateProperties.has(property) || hiddenTemplateProperties.has(property)) continue;
            // Column IDs outlive schema names: saved widths, filters and
            // Jira report field order still refer to these original IDs.
            const oldName = ticketPropertyAliases(property)[0] || property;
            const key = `template:${oldName}`;
            columns.push({
                key,
                label: property === "bs_translation" ? "BS 번역본" : oldName,
                value: page => readTicketProperty(page, property),
                type: "text",
                filterType: "text",
                sortType: "text"
            });
            DEFAULT_COLUMN_WIDTHS[key] = 130;
            mappedTemplateProperties.add(property);
        }
    } catch (error) {
        console.warn("티켓 템플릿의 추가 속성을 읽지 못했습니다.", error);
    }
}

const columnMap = new Map(
    columns.map(column => [
        column.key,
        column
    ])
);


// ================================================================
// 5. 사용자 설정 관리
// ================================================================

function createDefaultSettings() {
    return {
        schemaVersion: SETTINGS_SCHEMA_VERSION,

        visibleColumns: columns.map(
            column => column.key
        ),

        columnOrder: columns.map(
            column => column.key
        ),

        knownColumns: columns.map(
            column => column.key
        ),

        columnWidths: {
            ...DEFAULT_COLUMN_WIDTHS
        },

        rowHeight: DEFAULT_ROW_HEIGHT,

        searchKeyword: "",
        ticketScope: "active",
        ticketGroup: "",

        activeView: "table",

        todoGroupByTicket: true,

        todoDisplayMode: "board",

        todoCalendarView: "month",

        todoCalendarAnchor: "",

        todoSearchKeyword: "",

        todoQuickView: "all",

        todoDateBasis: "due",

        todoDateFrom: "",

        todoDateTo: "",

        todoCollapsedColumns: [],

        showAppliedFilters: true,

        showAppliedSorts: true,

        filters: [],

        sorts: []
    };
}

function loadSettings() {
    const defaults = createDefaultSettings();

    try {
        const raw =
            localStorage.getItem(SETTINGS_KEY);

        if (!raw) {
            return defaults;
        }

        const saved = JSON.parse(raw);

        let visibleColumns =
            Array.isArray(saved.visibleColumns)
                ? saved.visibleColumns.filter(
                    key => columnMap.has(key)
                )
                : defaults.visibleColumns;

        if (
            Number(saved.schemaVersion ?? 1)
                < SETTINGS_SCHEMA_VERSION
            && !visibleColumns.includes("workingNotes")
        ) {
            const jiraIndex =
                visibleColumns.indexOf("jira");

            visibleColumns = [...visibleColumns];
            visibleColumns.splice(
                jiraIndex >= 0
                    ? jiraIndex + 1
                    : visibleColumns.length,
                0,
                "workingNotes"
            );
        }

        if (
            Number(saved.schemaVersion ?? 1) < 4
            && !visibleColumns.includes("bs")
        ) {
            const workNotesIndex =
                visibleColumns.indexOf("workingNotes");

            visibleColumns = [...visibleColumns];
            visibleColumns.splice(
                workNotesIndex >= 0
                    ? workNotesIndex + 1
                    : visibleColumns.length,
                0,
                "bs"
            );
        }

        if (
            Number(saved.schemaVersion ?? 1) < 5
            && !visibleColumns.includes("priority")
        ) {
            const categoryIndex =
                visibleColumns.indexOf("category");

            visibleColumns = [...visibleColumns];
            visibleColumns.splice(
                categoryIndex >= 0
                    ? categoryIndex + 1
                    : visibleColumns.length,
                0,
                "priority"
            );
        }

        if (Number(saved.schemaVersion ?? 1) < 6) {
            const newKeys = [
                "purpose", "serviceNowPriority", "ticketCreator", "ticketRequester",
                "serviceNowCreated", "assignmentGroup", "assignedPerson",
                "serviceNowCategory", "serviceNowUpdated",
                ...columns.filter(column => column.key.startsWith("template:")).map(column => column.key)
            ];
            visibleColumns = [...visibleColumns];
            for (const key of newKeys) {
                if (columnMap.has(key) && !visibleColumns.includes(key)) visibleColumns.push(key);
            }
        } else {
            const previouslyKnown = new Set(Array.isArray(saved.knownColumns) ? saved.knownColumns : []);
            const newlyAvailable = columns.map(column => column.key).filter(key => !previouslyKnown.has(key));
            visibleColumns = [...visibleColumns, ...newlyAvailable.filter(key => !visibleColumns.includes(key))];
        }

        const mergedWidths = {
            ...defaults.columnWidths,
            ...(saved.columnWidths ?? {})
        };

        const rowHeight =
            Number(saved.rowHeight);

        const savedOrder = Array.isArray(saved.columnOrder)
            ? saved.columnOrder.filter(key => columnMap.has(key))
            : visibleColumns;

        const columnOrder = [
            ...savedOrder,
            ...columns
                .map(column => column.key)
                .filter(key => !savedOrder.includes(key))
        ];

        return {
            schemaVersion: SETTINGS_SCHEMA_VERSION,

            knownColumns: columns.map(
                column => column.key
            ),

            visibleColumns:
                visibleColumns.length > 0
                    ? visibleColumns
                    : defaults.visibleColumns,

            columnOrder,

            columnWidths: mergedWidths,

            rowHeight:
                Number.isFinite(rowHeight)
                    ? Math.min(
                        60,
                        Math.max(24, rowHeight)
                    )
                    : defaults.rowHeight,

            searchKeyword:
                typeof saved.searchKeyword === "string"
                    ? saved.searchKeyword
                    : defaults.searchKeyword,

            activeView:
                ["table", "todo", "meeting"].includes(saved.activeView)
                    ? saved.activeView
                    : defaults.activeView,
            ticketScope: ["active", "all", "archived", "dormant"].includes(saved.ticketScope) ? saved.ticketScope : defaults.ticketScope,
            ticketGroup: typeof saved.ticketGroup === "string" ? saved.ticketGroup : "",

            todoGroupByTicket:
                typeof saved.todoGroupByTicket === "boolean"
                    ? saved.todoGroupByTicket
                    : defaults.todoGroupByTicket,

            todoDisplayMode:
                ["board", "calendar"].includes(saved.todoDisplayMode)
                    ? saved.todoDisplayMode
                    : defaults.todoDisplayMode,

            todoCalendarView:
                ["month", "week", "day"].includes(saved.todoCalendarView)
                    ? saved.todoCalendarView
                    : defaults.todoCalendarView,

            todoCalendarAnchor:
                /^\d{4}-\d{2}-\d{2}$/.test(String(saved.todoCalendarAnchor || ""))
                    ? saved.todoCalendarAnchor
                    : defaults.todoCalendarAnchor,

            todoSearchKeyword:
                typeof saved.todoSearchKeyword === "string"
                    ? saved.todoSearchKeyword
                    : defaults.todoSearchKeyword,

            todoQuickView:
                ["all", "open", "pending", "in-progress", "waiting", "follow-up", "today", "overdue", "done"].includes(saved.todoQuickView)
                    ? saved.todoQuickView
                    : defaults.todoQuickView,

            todoDateBasis:
                ["created", "due", "completed", "follow-up"].includes(saved.todoDateBasis)
                    ? saved.todoDateBasis
                    : defaults.todoDateBasis,

            todoDateFrom:
                typeof saved.todoDateFrom === "string"
                    ? saved.todoDateFrom
                    : defaults.todoDateFrom,

            todoDateTo:
                typeof saved.todoDateTo === "string"
                    ? saved.todoDateTo
                    : defaults.todoDateTo,

            todoCollapsedColumns:
                Array.isArray(saved.todoCollapsedColumns)
                    ? saved.todoCollapsedColumns.filter(value => ["pending", "in-progress", "waiting", "done"].includes(value))
                    : defaults.todoCollapsedColumns,

            showAppliedFilters:
                typeof saved.showAppliedFilters === "boolean"
                    ? saved.showAppliedFilters
                    : typeof saved.showAppliedControls === "boolean"
                        ? saved.showAppliedControls
                        : defaults.showAppliedFilters,

            showAppliedSorts:
                typeof saved.showAppliedSorts === "boolean"
                    ? saved.showAppliedSorts
                    : typeof saved.showAppliedControls === "boolean"
                        ? saved.showAppliedControls
                        : defaults.showAppliedSorts,

            filters:
                Array.isArray(saved.filters)
                    ? saved.filters.filter(
                        filter =>
                            columnMap.has(filter?.columnKey)
                            && typeof filter?.operator === "string"
                    )
                    : defaults.filters,

            sorts:
                Array.isArray(saved.sorts)
                    ? saved.sorts.filter(
                        rule =>
                            columnMap.has(rule?.columnKey)
                            && ["asc", "desc"].includes(rule?.direction)
                    )
                    : defaults.sorts
        };
    } catch (error) {
        console.error(
            "[전체 업무 현황] 설정 불러오기 실패",
            error
        );

        return defaults;
    }
}

function saveSettings() {
    try {
        localStorage.setItem(
            SETTINGS_KEY,
            JSON.stringify(settings)
        );
    } catch (error) {
        console.error(
            "[전체 업무 현황] 설정 저장 실패",
            error
        );
    }
}

function getVisibleColumns() {
    const visible = new Set(settings.visibleColumns);
    return settings.columnOrder
        .filter(key => visible.has(key))
        .map(key => columnMap.get(key))
        .filter(Boolean);
}

let settings = loadSettings();


// ================================================================
// 6. 작업 일지 섹션 탐색
// ================================================================

function findWorkLogSection(markdown) {
    const lines = markdown.split(/\r?\n/);

    let headingLineIndex = -1;
    let headingLevel = null;
    let sectionEndLineIndex = lines.length;

    for (
        let index = 0;
        index < lines.length;
        index += 1
    ) {
        const headingMatch =
            lines[index].match(
                /^(#{1,6})\s+(.+)$/
            );

        if (!headingMatch) {
            continue;
        }

        const normalizedHeading =
            headingMatch[2]
                .replace(
                    /[^\p{L}\p{N}]/gu,
                    ""
                )
                .toLowerCase();

        if (
            !normalizedHeading.includes(
                "작업일지"
            )
        ) {
            continue;
        }

        headingLineIndex = index;
        headingLevel =
            headingMatch[1].length;

        break;
    }

    if (headingLineIndex < 0) {
        return null;
    }

    for (
        let index = headingLineIndex + 1;
        index < lines.length;
        index += 1
    ) {
        const headingMatch =
            lines[index].match(
                /^(#{1,6})\s+(.+)$/
            );

        if (
            headingMatch
            && headingMatch[1].length
                <= headingLevel
        ) {
            sectionEndLineIndex = index;
            break;
        }
    }

    return {
        lines,
        headingLineIndex,
        headingLevel,
        sectionEndLineIndex
    };
}


// ================================================================
// 7. 작업 일지 파싱
// ================================================================

function extractWorkLogs(markdown) {
    const workLogPlugin = app.plugins.getPlugin("servicenow-manage");
    if (typeof workLogPlugin?.extractTicketWorkLogs !== "function") return [];
    return workLogPlugin.extractTicketWorkLogs(markdown).map(entry => ({
        ...entry,
        text: stripMarkdown(entry.contentMarkdown)
    }));
}

function getLatestWorkLog(workLogs) {
    if (
        !Array.isArray(workLogs)
        || workLogs.length === 0
    ) {
        return null;
    }

    return [...workLogs]
        .sort((left, right) => {
            const leftDate =
                left.dateTime || "";

            const rightDate =
                right.dateTime || "";

            if (leftDate !== rightDate) {
                return leftDate.localeCompare(
                    rightDate
                );
            }

            return right.index - left.index;
        })
        .at(-1);
}

async function readWorkLogs(page) {
    try {
        const file =
            app.vault.getAbstractFileByPath(
                page.file.path
            );

        if (!file) {
            return [];
        }

        const markdown =
            await app.vault.cachedRead(file);

        return extractWorkLogs(markdown);
    } catch (error) {
        console.error(
            `[전체 업무 현황] 작업 일지 읽기 실패: ${page.file.path}`,
            error
        );

        return [];
    }
}


// ================================================================
// 7-1. To-Do 파싱 및 3단계 상태 저장
// ================================================================

function findTodoSection(markdown) {
    const lines = markdown.split(/\r?\n/);
    let headingLineIndex = -1;
    let headingLevel = null;
    let sectionEndLineIndex = lines.length;

    for (let index = 0; index < lines.length; index += 1) {
        const headingMatch = lines[index].match(/^(#{1,6})\s+(.+)$/);
        if (!headingMatch) continue;
        const normalizedHeading = headingMatch[2]
            .replace(/[^\p{L}\p{N}]/gu, "")
            .toLowerCase();
        if (!normalizedHeading.includes("todo")) continue;
        headingLineIndex = index;
        headingLevel = headingMatch[1].length;
        break;
    }

    if (headingLineIndex < 0) return null;
    for (let index = headingLineIndex + 1; index < lines.length; index += 1) {
        const headingMatch = lines[index].match(/^(#{1,6})\s+(.+)$/);
        if (headingMatch && headingMatch[1].length <= headingLevel) {
            sectionEndLineIndex = index;
            break;
        }
    }
    return { lines, headingLineIndex, headingLevel, sectionEndLineIndex };
}

function extractTodos(markdown, page) {
    const section = findTodoSection(markdown);
    if (!section) return [];
    const todos = [];
    const rawId = String(page?.id || "").trim();
    const isGeneralNote = page?.file?.name === "To-Do" || page?.file?.name === "일반 To-Do" || rawId === "To-Do" || rawId === "일반 To-Do" || rawId === "일반";
    const ticketId = isGeneralNote ? "" : (rawId || (/^(CR|SR|INC)\d+$/i.test(String(page?.file?.name || "")) ? String(page.file.name) : ""));
    const ticketTitle = ticketId ? String(page.file.name || page.id || "") : "티켓 없음";

    for (let lineIndex = section.headingLineIndex + 1; lineIndex < section.sectionEndLineIndex; lineIndex += 1) {
        const match = section.lines[lineIndex].match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.+)$/);
        if (!match) continue;
        const completed = match[2].toLowerCase() === "x";
        const markedProgress = /<!--\s*clt-todo:in-progress\s*-->/i.test(match[3]);
        const markedWaiting = /<!--\s*clt-todo:waiting\s*-->/i.test(match[3]);
        const dueDate = match[3].match(/<!--\s*clt-todo-due:(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)\s*-->/i)?.[1] || "";
        const completedAt = match[3].match(/<!--\s*clt-todo-completed:([^>]+?)\s*-->/i)?.[1]?.trim() || "";
        let details = "";
        try { details = decodeURIComponent(match[3].match(/<!--\s*clt-todo-detail:([^>]*)\s*-->/i)?.[1]?.trim() || ""); }
        catch (_) { details = match[3].match(/<!--\s*clt-todo-detail:([^>]*)\s*-->/i)?.[1]?.trim() || ""; }
        let result = "";
        try { result = decodeURIComponent(match[3].match(/<!--\s*clt-todo-result:([^>]*)\s*-->/i)?.[1]?.trim() || ""); }
        catch (_) { result = match[3].match(/<!--\s*clt-todo-result:([^>]*)\s*-->/i)?.[1]?.trim() || ""; }
        const rawContent = match[3]
            .replace(/\s*<!--\s*clt-todo:(?:pending|in-progress|waiting|done)\s*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-due:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?\s*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-completed:[^>]+-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-detail:[^>]*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-result:[^>]*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-wait:[^>]*-->\s*/gi, " ")
            .trim();
        const dateTime = rawContent.match(/\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/)?.[0] || "";
        const text = stripMarkdown(rawContent)
            .replace(dateTime, "")
            .replace(/^[:\s.,-]+/, "")
            .trim();
        const taskIndex = todos.length;
        todos.push({
            id: `${page.file.path}::${taskIndex}`,
            filePath: page.file.path,
            ticketId,
            ticketTitle,
            taskIndex,
            lineIndex,
            dateTime,
            dueDate,
            completedAt,
            details,
            result,
            text: text || rawContent,
            rawContent,
            ...readTodoWaiting(match[3]),
            status: completed ? "done" : markedWaiting ? "waiting" : markedProgress ? "in-progress" : "pending"
        });
    }
    return todos;
}

function readTodoWaiting(raw) {
  const encoded = String(raw || "").match(/<!--\s*clt-todo-wait:([^>]*)\s*-->/i)?.[1]?.trim();
  try {
    const value = JSON.parse(decodeURIComponent(encoded || "%7B%7D"));
    return { waitingReason: String(value.reason || ""), followUpDate: String(value.followUp || ""),
      waitingSince: String(value.since || "") };
  } catch (_) { return { waitingReason: "", followUpDate: "", waitingSince: "" }; }
}

function todoWaitingChanges(task, changes, status, now) {
  return {
    waitingReason: String(changes.waitingReason ?? task.waitingReason ?? "").trim(),
    followUpDate: String(changes.followUpDate ?? task.followUpDate ?? "").trim(),
    waitingSince: status === "waiting" && (task.status !== "waiting" || !task.waitingSince)
      ? now : String(task.waitingSince || "")
  };
}

function todoWaitingMarker(value) {
  if (!value.waitingReason && !value.followUpDate && !value.waitingSince) return "";
  return ` <!-- clt-todo-wait:${encodeURIComponent(JSON.stringify({
    reason: value.waitingReason || "", followUp: value.followUpDate || "", since: value.waitingSince || ""
  }))} -->`;
}

function todoFollowUpInfo(task, now = new Date()) {
  if (task.status !== "waiting" || !task.followUpDate) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return { needsFollowUp: task.followUpDate <= today,
    label: `${task.followUpDate <= today ? "확인 필요" : "다음 확인"} · ${task.followUpDate}` };
}

function renderTodoWaitingInfo(container, task) {
  if (task.status !== "waiting") return;
  const panel = document.createElement("div");
  panel.className = "snm-todo-waiting-info";
  const info = todoFollowUpInfo(task);
  if (info?.needsFollowUp) panel.classList.add("needs-follow-up");
  const reason = document.createElement("div");
  reason.className = "snm-todo-waiting-reason";
  reason.textContent = `⏸ ${task.waitingReason || "대기 사유를 추가해 주세요."}`;
  panel.appendChild(reason);
  const meta = document.createElement("div");
  meta.className = "snm-todo-waiting-meta";
  const since = String(task.waitingSince || "").slice(0, 10);
  meta.textContent = [since ? `대기 시작 ${since}` : "", info?.label || "다음 확인일 미지정"].filter(Boolean).join(" · ");
  panel.appendChild(meta);
  container.appendChild(panel);
}

function createTodoWaitingEditor(container, statusSelect, task = {}) {
  const panel = document.createElement("div");
  panel.className = "snm-todo-waiting-editor";
  const reasonLabel = document.createElement("label");
  reasonLabel.textContent = "대기 사유 · 선택";
  const reason = document.createElement("textarea");
  reason.placeholder = "예: CLV 답변 대기 / 고객 승인 대기";
  reason.value = task.waitingReason || "";
  reasonLabel.appendChild(reason);
  const dateLabel = document.createElement("label");
  dateLabel.textContent = "다음 확인일 · 선택 (완료 예정일과 별도)";
  const date = document.createElement("input");
  date.type = "date";
  date.value = task.followUpDate || "";
  dateLabel.appendChild(date);
  const note = document.createElement("small");
  note.textContent = "확인일이 오면 ‘확인 필요’로 표시합니다. 진행 재개는 사용자가 상태를 변경합니다.";
  panel.append(reasonLabel, dateLabel, note);
  container.appendChild(panel);
  const toggle = () => { panel.hidden = statusSelect.value !== "waiting"; };
  statusSelect.addEventListener("change", toggle);
  toggle();
  return { values: () => ({ waitingReason: reason.value, followUpDate: date.value }) };
}

async function readTodos(page) {
    try {
        const file = app.vault.getAbstractFileByPath(page.file.path);
        if (!file) return [];
        return extractTodos(await app.vault.cachedRead(file), page);
    } catch (error) {
        console.error(`[전체 업무 현황] To-Do 읽기 실패: ${page.file.path}`, error);
        return [];
    }
}

async function readGeneralTodoTasks() {
    const generalFile = app.vault.getAbstractFileByPath(`${ROOT_FOLDER}/To-Do.md`)
        || app.vault.getAbstractFileByPath(`${ROOT_FOLDER}/일반 To-Do.md`);
    if (generalFile?.extension === "md") {
        try {
            const markdown = await app.vault.cachedRead(generalFile);
            return extractTodos(markdown, { file: generalFile, id: "", category: "TODO" });
        } catch (error) {
            console.error("[업무현황] 일반 To-Do 읽기 실패:", error);
        }
    }
    return [];
}

async function refreshAllTodoItems() {
    const generalTasks = await readGeneralTodoTasks();
    todoItems = [...pages.filter(item => matchesTicketActivityScope(item, settings.todoSearchKeyword || "")).flatMap(item => item.todos || []), ...(["archived", "dormant"].includes(settings.ticketScope) ? [] : generalTasks)];
}

async function touchTodoLastChecked(file) {
    if (!file) return "";
    const today = formatDateTime().slice(0, 10);
    if (app.fileManager?.processFrontMatter) {
        try {
            await app.fileManager.processFrontMatter(file, frontmatter => {
                setTicketProperty(frontmatter, "last_checked", today);
            });
        } catch (_) {}
    }
    const pageItem = typeof pages !== "undefined"
        ? pages.find(item => item.page?.file?.path === file.path)
        : null;
    if (pageItem?.page) pageItem.page.last_checked = today;
    return today;
}

async function updateTodoStatus(task, nextStatus) {
    return updateTodoDetails(task, { status: nextStatus });
}

async function deleteTodo(task) {
    const file = app.vault.getAbstractFileByPath(task.filePath);
    if (!file) throw new Error("To-Do 노트를 찾을 수 없습니다.");
    let deleted = false;
    await app.vault.process(file, markdown => {
        const section = findTodoSection(markdown);
        if (!section) throw new Error("To-Do 섹션을 찾을 수 없습니다.");
        const taskLines = [];
        for (let index = section.headingLineIndex + 1; index < section.sectionEndLineIndex; index += 1) {
            if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(section.lines[index])) taskLines.push(index);
        }
        const targetLine = taskLines[task.taskIndex];
        if (!Number.isInteger(targetLine)) throw new Error("삭제할 할 일 위치가 변경되었습니다. 업무현황을 다시 열어 주세요.");
        section.lines.splice(targetLine, 1);
        deleted = true;
        return section.lines.join("\n");
    });
    if (!deleted) throw new Error("삭제할 To-Do를 찾을 수 없습니다.");
    await touchTodoLastChecked(file);
}

async function updateTodoDetails(task, changes = {}) {
    const nextStatus = changes.status ?? task.status;
    if (!["pending", "in-progress", "waiting", "done"].includes(nextStatus)) return;
    const previousStatus = task.status;
    if (nextStatus !== previousStatus) app.plugins?.getPlugin?.("servicenow-manage")?.assertTodoStatusEnabled?.(nextStatus);
    const waiting = todoWaitingChanges(task, changes, nextStatus, formatDateTime());
    const completionTimestamp = nextStatus === "done"
        ? String(changes.completedAt || task.completedAt || (previousStatus !== "done" ? formatDateTime() : "")).trim()
        : "";
    const file = app.vault.getAbstractFileByPath(task.filePath);
    if (!file) throw new Error("To-Do 노트를 찾을 수 없습니다.");
    await app.vault.process(file, markdown => {
        const section = findTodoSection(markdown);
        if (!section) throw new Error("To-Do 섹션을 찾을 수 없습니다.");
        const taskLines = [];
        for (let index = section.headingLineIndex + 1; index < section.sectionEndLineIndex; index += 1) {
            if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(section.lines[index])) taskLines.push(index);
        }
        const targetLine = taskLines[task.taskIndex];
        if (!Number.isInteger(targetLine)) throw new Error("할 일 위치가 변경되었습니다. 업무현황을 다시 열어 주세요.");
        const match = section.lines[targetLine].match(/^(\s*)([-*+])\s+\[[ xX]\]\s+(.+)$/);
        if (!match) throw new Error("할 일 형식을 확인할 수 없습니다.");
        const cleanContent = match[3]
            .replace(/\s*<!--\s*clt-todo:(?:pending|in-progress|waiting|done)\s*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-due:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?\s*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-completed:[^>]+-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-detail:[^>]*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-result:[^>]*-->\s*/gi, " ")
            .replace(/\s*<!--\s*clt-todo-wait:[^>]*-->\s*/gi, " ")
            .trim();
        const originalDateTime = cleanContent.match(/\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/)?.[0] || task.dateTime || formatDateTime();
        const originalText = stripMarkdown(cleanContent)
            .replace(originalDateTime, "")
            .replace(/^[:\s.,-]+/, "")
            .trim();
        const nextText = String(changes.text ?? originalText).replace(/\r?\n+/g, " ").trim();
        const nextDueDate = String(changes.dueDate ?? task.dueDate ?? "").trim();
        const nextDetails = String(changes.details ?? task.details ?? "").trim();
        const nextResult = String(changes.result ?? task.result ?? "").trim();
        const nextCompletedAt = completionTimestamp;
        const checkbox = nextStatus === "done" ? "x" : " ";
        const statusMarker = ["in-progress", "waiting"].includes(nextStatus) ? ` <!-- clt-todo:${nextStatus} -->` : "";
        const dueMarker = nextDueDate ? ` <!-- clt-todo-due:${nextDueDate} -->` : "";
        const completedMarker = nextCompletedAt ? ` <!-- clt-todo-completed:${nextCompletedAt} -->` : "";
        const detailMarker = nextDetails ? ` <!-- clt-todo-detail:${encodeURIComponent(nextDetails)} -->` : "";
        const resultMarker = nextResult ? ` <!-- clt-todo-result:${encodeURIComponent(nextResult)} -->` : "";
        section.lines[targetLine] = `${match[1]}${match[2]} [${checkbox}] ${originalDateTime} : ${nextText}${statusMarker}${dueMarker}${completedMarker}${detailMarker}${resultMarker}${todoWaitingMarker(waiting)}`;
        return section.lines.join("\n");
    });
    await touchTodoLastChecked(file);
    task.status = nextStatus;
    task.text = String(changes.text ?? task.text).trim();
    task.dueDate = String(changes.dueDate ?? task.dueDate ?? "").trim();
    task.details = String(changes.details ?? task.details ?? "").trim();
    task.result = String(changes.result ?? task.result ?? "").trim();
    task.completedAt = completionTimestamp;
    Object.assign(task, waiting);
}

function appendTodoToMarkdown(markdown, dateTime, content, dueDate = "", status = "pending", details = "", result = "", waitingDetails = {}) {
    const normalizedContent = String(content || "").replace(/\r?\n+/g, " ").trim();
    const checkbox = status === "done" ? "x" : " ";
    const statusMarker = ["in-progress", "waiting"].includes(status) ? ` <!-- clt-todo:${status} -->` : "";
    const dueMarker = dueDate ? ` <!-- clt-todo-due:${dueDate} -->` : "";
    const completedMarker = status === "done" ? ` <!-- clt-todo-completed:${formatDateTime()} -->` : "";
    const detailMarker = String(details || "").trim() ? ` <!-- clt-todo-detail:${encodeURIComponent(String(details).trim())} -->` : "";
    const resultMarker = String(result || "").trim() ? ` <!-- clt-todo-result:${encodeURIComponent(String(result).trim())} -->` : "";
    const newEntry = `- [${checkbox}] ${dateTime} : ${normalizedContent}${statusMarker}${dueMarker}${completedMarker}${detailMarker}${resultMarker}${todoWaitingMarker(todoWaitingChanges({}, waitingDetails, status, dateTime))}`;
    const section = findTodoSection(markdown);
    if (!section) {
        return [markdown.trimEnd(), "", "## ✅ To-Do", "", newEntry, ""].join("\n");
    }
    const lines = [...section.lines];
    let insertionIndex = section.sectionEndLineIndex;
    while (insertionIndex > section.headingLineIndex + 1 && lines[insertionIndex - 1].trim() === "") {
        insertionIndex -= 1;
    }
    lines.splice(insertionIndex, 0, newEntry);
    if (insertionIndex + 1 < lines.length && /^#{1,6}\s+/.test(lines[insertionIndex + 1])) {
        lines.splice(insertionIndex + 1, 0, "");
    }
    return lines.join("\n");
}

async function addTodo(item, content, dueDate = "", status = "pending", details = "", result = "", waitingDetails = {}) {
    const normalizedContent = String(content || "").trim();
    if (!normalizedContent) throw new Error("할 일을 입력해 주세요.");
    let file = null;
    if (item?.page?.file?.path) {
        file = app.vault.getAbstractFileByPath(item.page.file.path);
    } else {
        const generalPath = `${ROOT_FOLDER}/To-Do.md`;
        file = app.vault.getAbstractFileByPath(generalPath);
        if (!file) {
            await app.vault.create(generalPath, "# 📋 일반 To-Do\n\n## ✅ To-Do\n\n");
            file = app.vault.getAbstractFileByPath(generalPath);
        }
    }
    if (!file) throw new Error("To-Do 노트를 찾을 수 없습니다.");
    const dateTime = formatDateTime();
    await app.vault.process(file, markdown => appendTodoToMarkdown(
        markdown,
        dateTime,
        normalizedContent,
        dueDate,
        status,
        details,
        result,
        waitingDetails
    ));
    if (item?.page) {
        const today = await touchTodoLastChecked(file);
        item.page.last_checked = today;
        item.todos = await readTodos(item.page);
    }
    await refreshAllTodoItems();
    return dateTime;
}

function todoDueInfo(task, nowValue = new Date(), locale = typeof dashboardLocaleTag === "function" ? dashboardLocaleTag() : "ko-KR") {
    if (!task?.dueDate) return null;
    const hasTime = task.dueDate.includes("T");
    const now = new Date(nowValue);
    const due = new Date(hasTime ? task.dueDate : `${task.dueDate}T00:00:00`);
    if (Number.isNaN(due.getTime())) return null;
    const startOfDay = value => new Date(value.getFullYear(), value.getMonth(), value.getDate());
    const dayDifference = Math.round((startOfDay(due).getTime() - startOfDay(now).getTime()) / 86400000);
    const timeText = `${String(due.getHours()).padStart(2, "0")}:${String(due.getMinutes()).padStart(2, "0")}`;
    const language = locale.slice(0, 2);
    const dateText = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(due);
    const words = {
        ko: { yesterday: "어제", today: "오늘", tomorrow: "내일", overdue: date => `${date} 마감`,
            due: date => `${date}까지`, late: time => `${time} 지남`, left: time => `${time} 남음` },
        en: { yesterday: "Yesterday", today: "Today", tomorrow: "Tomorrow", overdue: date => `Due ${date}`,
            due: date => `Due ${date}`, late: time => `${time} overdue`, left: time => `${time} left` },
        vi: { yesterday: "Hôm qua", today: "Hôm nay", tomorrow: "Ngày mai", overdue: date => `Hạn ${date}`,
            due: date => `Hạn ${date}`, late: time => `Quá hạn ${time}`, left: time => `Còn ${time}` }
    }[language];
    const calendarText = dayDifference === 0 ? words.today : dayDifference === 1 ? words.tomorrow : dayDifference === -1 ? words.yesterday : dateText;
    const units = (count, unit) => language === "ko"
        ? `${count}${{ day: "일", hour: "시간", minute: "분" }[unit]}`
        : new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(count);
    if (task.status === "done") {
        return { label: `✓ ${calendarText}${hasTime ? ` ${timeText}` : ""}`, tone: "done", difference: dayDifference };
    }
    if (!hasTime) {
        if (dayDifference < 0) {
            const elapsed = Math.abs(dayDifference);
            return { label: `⏰ ${elapsed === 1 ? words.overdue(words.yesterday) : words.late(units(elapsed, "day"))}`, tone: "overdue", difference: dayDifference };
        }
        if (dayDifference === 0) return { label: `⏳ ${words.today}`, tone: "urgent", difference: dayDifference };
        if (dayDifference === 1) return { label: `⌛ ${words.tomorrow}`, tone: "soon", difference: dayDifference };
        return { label: `⌛ ${words.due(dateText)} · ${words.left(units(dayDifference, "day"))}`, tone: dayDifference <= 3 ? "soon" : "future", difference: dayDifference };
    }

    const remainingMinutes = Math.ceil((due.getTime() - now.getTime()) / 60000);
    const relativeTime = minutes => {
        const absolute = Math.abs(minutes);
        if (absolute < 60) return units(Math.max(1, absolute), "minute");
        if (absolute < 2880) return units(Math.ceil(absolute / 60), "hour");
        return units(Math.max(1, Math.abs(dayDifference)), "day");
    };
    if (remainingMinutes < 0) {
        return {
            label: `⏰ ${words.overdue(`${calendarText} ${timeText}`)} · ${words.late(relativeTime(remainingMinutes))}`,
            tone: "overdue",
            difference: dayDifference
        };
    }
    return {
        label: `${dayDifference === 0 ? "⏳" : "⌛"} ${words.due(`${calendarText} ${timeText}`)} · ${words.left(relativeTime(remainingMinutes))}`,
        tone: remainingMinutes <= 1440 ? "urgent" : remainingMinutes <= 4320 ? "soon" : "future",
        difference: dayDifference
    };
}


// ================================================================
// 8. 새 작업 일지 삽입
// ================================================================

function appendWorkLogToMarkdown(
    markdown,
    dateTime,
    content
) {
    const contentLines = String(content || "")
        .trim()
        .split(/\r?\n/);

    const firstLine = contentLines.shift() || "";

    const newEntry = [
        `- ${dateTime} : ${firstLine}`,
        ...contentLines.map(line => `    ${line}`)
    ].join("\n");

    const section =
        findWorkLogSection(markdown);

    if (!section) {
        return [
            markdown.trimEnd(),
            "",
            "## 📝 작업 일지",
            "",
            newEntry,
            ""
        ].join("\n");
    }

    const lines = [...section.lines];

    let insertionIndex =
        section.sectionEndLineIndex;

    while (
        insertionIndex >
            section.headingLineIndex + 1
        && lines[
            insertionIndex - 1
        ].trim() === ""
    ) {
        insertionIndex -= 1;
    }

    lines.splice(
        insertionIndex,
        0,
        newEntry
    );

    const nextLineIndex =
        insertionIndex + 1;

    if (
        nextLineIndex < lines.length
        && lines[nextLineIndex].trim() !== ""
        && /^#{1,6}\s+/.test(
            lines[nextLineIndex]
        )
    ) {
        lines.splice(
            nextLineIndex,
            0,
            ""
        );
    }

    return lines.join("\n");
}

async function addWorkLog(
    item,
    content
) {
    const normalizedContent =
        content.trim();

    if (!normalizedContent) {
        throw new Error(
            "작업 내용을 입력해 주세요."
        );
    }

    const file =
        app.vault.getAbstractFileByPath(
            item.page.file.path
        );

    if (!file) {
        throw new Error(
            "원본 파일을 찾을 수 없습니다."
        );
    }

    const dateTime = formatDateTime();

    await app.vault.process(
        file,
        markdown =>
            appendWorkLogToMarkdown(
                markdown,
                dateTime,
                normalizedContent
            )
    );

    await app.fileManager.processFrontMatter(
        file,
        frontmatter => {
            setTicketProperty(frontmatter, "last_checked", dateTime.slice(0, 10));
        }
    );

    item.page.last_checked = dateTime.slice(0, 10);

    item.workLogs =
        await readWorkLogs(item.page);

    item.latestWorkLog =
        getLatestWorkLog(item.workLogs);

    return dateTime;
}


// ================================================================
// 9. 데이터 조회
// ================================================================

function dashboardActivityPlugin() { return app.plugins?.getPlugin?.("servicenow-manage") || app.plugins?.plugins?.["servicenow-manage"] || null; }
function ticketActivityInfo(item) { return dashboardActivityPlugin()?.getTicketActivity?.(String(item.page.id || item.page.file.name), item.page.status) || { kind: "active", label: "활성", reason: "" }; }
function exactTicketActivityLookup(item, query = "") {
    const ticket = query.trim().toUpperCase();
    if (!/^(CR|SR|INC)\d+$/.test(ticket)) return false;
    const id = String(item.page.id || item.page.file.name);
    if (id.toUpperCase() === ticket) return true;
    return new RegExp(`\\b${ticket}\\b`, "i").test(dashboardActivityPlugin()?.getTicketActivitySearchText?.(id) || "");
}
function matchesTicketActivityScope(item, query = "") {
    if (exactTicketActivityLookup(item, query)) return true;
    return settings.ticketScope === "all" || ticketActivityInfo(item).kind === (settings.ticketScope || "active");
}
async function ensureTicketItemDetails(item) {
    const file = app.vault.getAbstractFileByPath(item.page.file.path);
    if (!file) { item.detailsLoaded = true; item.detailsMtime = -1; return; }
    if (item.detailsLoaded && !item.detailsError && item.detailsMtime === file.stat.mtime) return;
    if (item.detailsLoading) return item.detailsLoading;
    item.detailsLoading = (async () => {
        const plugin = dashboardActivityPlugin();
        const cache = plugin ? (plugin.ticketDashboardDetailCache ||= new Map()) : null;
        const mtime = file.stat.mtime;
        const cached = cache?.get(file.path);
        if (cached?.mtime === mtime) { Object.assign(item, cached.details, { detailsLoaded: true, detailsMtime: mtime }); return; }
        const markdown = plugin?.readTicketNoteSnapshot ? await plugin.readTicketNoteSnapshot(file) : await app.vault.cachedRead(file);
        item.workLogs = extractWorkLogs(markdown);
        item.todos = extractTodos(markdown, item.page);
        item.latestWorkLog = getLatestWorkLog(item.workLogs);
        item.detailsLoaded = true;
        item.detailsError = null;
        item.detailsMtime = mtime;
        if (cache) {
            if (cache.size >= 256 && !cache.has(file.path)) cache.delete(cache.keys().next().value);
            cache.set(file.path, { mtime, details: { workLogs: item.workLogs, todos: item.todos, latestWorkLog: item.latestWorkLog } });
        }
    })().catch(error => {
        item.detailsLoaded = true;
        item.detailsError = error;
        console.warn("[ServiceNow Manage] 티켓 상세 읽기 실패 · 다른 업무는 계속 표시합니다.", item.page.file.path, error);
    }).finally(() => { item.detailsLoading = null; });
    return item.detailsLoading;
}
async function ensureVisibleTicketDetails(query = "") {
    await Promise.all(pages.filter(item => matchesTicketActivityScope(item, query)).map(ensureTicketItemDetails));
}

await dashboardActivityPlugin()?.prepareTicketActivity?.();
if (dashboardRun.disposed) return;
const ticketRoots = dashboardActivityPlugin()?.ticketLocations?.();
function inTicketGroup(id, group = settings.ticketGroup) {
    return !group || dashboardActivityPlugin()?.matchesTicketGroup?.(id, group) === true;
}
const sourcePages = dv.pages('""')
    .where(page => {
        if (!ticketRoots) return true;
        const files = ticketRoots.get(String(page.id || "").trim().toUpperCase());
        return files?.length === 1 && files[0].path === page.file.path;
    })
    .where(page => String(page.file?.path ?? "")
        .toLowerCase()
        .startsWith(`${ROOT_FOLDER}/티켓/`.toLowerCase())
    )
    .where(page => ["CR", "SR", "INC"].includes(
        String(page.category ?? "").toUpperCase()
    ))
    .where(page => /^(CR|SR|INC)\d+$/i.test(
        String(page.id ?? "").trim()
    ))
    .array();

const pages = sourcePages.map(page => ({ page, workLogs: [], todos: [], latestWorkLog: null, detailsLoaded: false }));
await ensureVisibleTicketDetails(settings.activeView === "todo" ? settings.todoSearchKeyword || "" : settings.searchKeyword || "");
if (dashboardRun.disposed) return;


// ================================================================
// 10. 화면 상태
// ================================================================

let searchKeyword = settings.searchKeyword;

let activeView = settings.activeView;

const initialGeneralTasks = await readGeneralTodoTasks();
if (dashboardRun.disposed) return;
let todoItems = [...pages.filter(item => matchesTicketActivityScope(item, settings.todoSearchKeyword || "")).flatMap(item => item.todos || []), ...(["archived", "dormant"].includes(settings.ticketScope) ? [] : initialGeneralTasks)];

let filterMenuOpen = false;
let sortMenuOpen = false;
let fieldMenuOpen = false;

const activeFilters = settings.filters.map(
    filter => ({
        id: createControlId("filter"),
        columnKey: filter.columnKey,
        operator: filter.operator,
        value: Array.isArray(filter.value) ? [...filter.value] : (filter.value ?? "")
    })
);
const activeSorts = settings.sorts.map(
    rule => ({
        id: createControlId("sort"),
        columnKey: rule.columnKey,
        direction: rule.direction
    })
);

function saveActiveSorts() {
    settings.sorts = activeSorts.map(
        rule => ({
            columnKey: rule.columnKey,
            direction: rule.direction
        })
    );
    saveSettings();
}

function saveActiveFilters() {
    settings.filters = activeFilters.map(
        filter => ({
            columnKey: filter.columnKey,
            operator: filter.operator,
            value: Array.isArray(filter.value) ? [...filter.value] : (filter.value ?? "")
        })
    );
    saveSettings();
}

const operators = {
    text: [
        {
            value: "contains",
            label: "포함"
        },
        {
            value: "equals",
            label: "같음"
        },
        {
            value: "notContains",
            label: "포함하지 않음"
        },
        {
            value: "empty",
            label: "비어 있음"
        },
        {
            value: "notEmpty",
            label: "비어 있지 않음"
        }
    ],

    select: [
        {
            value: "equals",
            label: "같음"
        },
        {
            value: "notEquals",
            label: "같지 않음"
        },
        {
            value: "empty",
            label: "비어 있음"
        },
        {
            value: "notEmpty",
            label: "비어 있지 않음"
        }
    ],

    presence: [
        {
            value: "notEmpty",
            label: "있음"
        },
        {
            value: "empty",
            label: "없음"
        }
    ],

    date: [
        {
            value: "equals",
            label: "해당 날짜"
        },
        {
            value: "before",
            label: "이전"
        },
        {
            value: "after",
            label: "이후"
        },
        {
            value: "empty",
            label: "비어 있음"
        },
        {
            value: "notEmpty",
            label: "비어 있지 않음"
        }
    ]
};


// ================================================================
// 11. CSS
// ================================================================

const style =
    document.createElement("style");

style.textContent = `
.opus-dashboard {
    position: relative;
    width: 100%;
    min-height: min(620px, calc(100vh - 180px));
    font-size: 13px;
}

.opus-view-tabs {
    display: inline-flex;
    gap: 3px;
    margin: 0 0 12px;
    padding: 3px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 8px;
    background: var(--background-secondary);
}

.opus-view-tab {
    min-height: 30px;
    padding: 4px 12px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 12.5px;
}

.opus-view-tab.active {
    background: var(--background-primary);
    color: var(--text-normal);
    box-shadow: 0 1px 3px rgb(0 0 0 / 12%);
    font-weight: 600;
}

.opus-hidden {
    display: none !important;
}

/* ------------------------------------------------
 * 상단 툴바
 * ------------------------------------------------ */

.opus-toolbar {
    position: relative;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 8px;
}

.opus-title-area {
    display: flex;
    align-items: baseline;
    gap: 7px;
}

.opus-title {
    margin: 0 !important;
    font-size: 1.25rem;
    white-space: nowrap;
}

.opus-summary {
    color: var(--text-muted);
    font-size: 0.78rem;
    white-space: nowrap;
}

.opus-actions {
    display: flex;
    align-items: center;
    gap: 4px;
}

.opus-search {
    width: 230px;
    height: 31px;
    box-sizing: border-box;
    padding: 4px 9px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 5px;
    background:
        var(--background-primary);
    color: var(--text-normal);
    font-size: 12.5px;
}

.opus-icon-button {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 31px;
    height: 31px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 15px;
}

.opus-icon-button:hover,
.opus-icon-button.active {
    background:
        var(--background-modifier-hover);
    color: var(--text-normal);
}

.opus-icon-button.active {
    color: var(--interactive-accent);
}


/* ------------------------------------------------
 * 팝업 공통
 * ------------------------------------------------ */

.opus-popup-panel {
    position: absolute;
    top: 38px;
    z-index: 200;
    padding: 8px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 9px;
    background:
        var(--background-primary);
    box-shadow: var(--shadow-l);
}

.opus-filter-panel {
    right: 0;
    width: min(760px, calc(100vw - 70px));
    max-height: min(560px, 72vh);
    overflow-y: auto;
}

.opus-sort-panel {
    right: 35px;
    width: min(760px, calc(100vw - 70px));
    max-height: min(560px, 72vh);
    overflow-y: auto;
}

/*
 * 필드 메뉴는 세로 스크롤 방식이 아니라
 * 화면을 넓게 사용하는 방식으로 변경
 */
.opus-field-panel {
    right: 0;
    width: min(940px, calc(100vw - 40px));
    max-height: none;
    overflow: visible;
}

.opus-field-panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 2px 4px 6px;
    border-bottom: 1px solid var(--background-modifier-border);
    margin-bottom: 6px;
}

.opus-field-panel-header .opus-popup-title {
    padding: 0;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-normal);
}

.opus-field-reorder-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 2px 8px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 5px;
    background: var(--background-secondary);
    color: var(--text-muted);
    font-size: 11px;
    cursor: pointer;
    transition: all 120ms ease;
}

.opus-field-reorder-toggle:hover {
    border-color: var(--interactive-accent);
    color: var(--text-normal);
}

.opus-field-reorder-toggle.active {
    border-color: var(--interactive-accent);
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    font-weight: 600;
}

.opus-popup-title {
    padding: 6px 8px;
    color: var(--text-muted);
    font-size: 0.76rem;
}

.opus-popup-field-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 5px;
}

.opus-filter-display-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding: 11px 8px 5px;
    border-top: 1px solid var(--background-modifier-border);
    color: var(--text-muted);
    font-size: 12px;
    cursor: pointer;
}

.opus-popup-field {
    display: flex;
    align-items: center;
    width: 100%;
    min-width: 0;
    min-height: 34px;
    padding: 7px 9px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-secondary);
    color: var(--text-normal);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.opus-popup-field:hover {
    background:
        var(--background-modifier-hover);
}

.opus-popup-field.disabled {
    color: var(--text-faint);
    background: var(--background-secondary-alt);
    opacity: 0.58;
    cursor: default;
}


/* ------------------------------------------------
 * 표시 필드 설정
 * ------------------------------------------------ */

.opus-field-list {
    display: grid;
    grid-template-columns:
        repeat(4, minmax(0, 1fr));
    gap: 4px;
    margin: 3px 0 8px;
}

@media (max-width: 900px) {
    .opus-field-list {
        grid-template-columns: repeat(3, minmax(0, 1fr));
    }
}

@media (max-width: 600px) {
    .opus-field-list {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

.opus-field-option {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    min-height: 28px;
    padding: 2px 6px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    background: var(--background-secondary);
    user-select: none;
    transition: border-color 100ms ease, background-color 100ms ease;
    box-sizing: border-box;
}

.opus-field-option:hover {
    border-color: var(--background-modifier-border-hover);
    background: var(--background-secondary-alt);
}

.opus-field-option.dragging {
    opacity: 0.4;
    border: 1px dashed var(--interactive-accent);
}

.opus-field-option.drag-over {
    border-color: var(--interactive-accent);
    background: color-mix(in srgb, var(--interactive-accent) 12%, var(--background-secondary));
    box-shadow: 0 0 0 1px var(--interactive-accent);
}

.opus-field-drag-handle {
    flex: 0 0 auto;
    color: var(--text-muted);
    font-size: 11px;
    cursor: grab;
    padding: 0 1px;
}

.opus-field-drag-handle:active {
    cursor: grabbing;
}

.opus-field-order-badge {
    flex: 0 0 auto;
    min-width: 16px;
    height: 16px;
    line-height: 16px;
    border-radius: 999px;
    background: var(--background-modifier-form-field);
    color: var(--text-muted);
    font-size: 9.5px;
    font-weight: 600;
    text-align: center;
}

.opus-field-label {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1 1 auto;
    cursor: pointer;
    margin: 0;
}

.opus-field-label input[type="checkbox"] {
    flex: 0 0 auto;
    margin: 0;
    cursor: pointer;
}

.opus-field-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    font-weight: 500;
}

.opus-field-order-buttons {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
    margin-left: auto;
}

.opus-field-move-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 1px solid var(--background-modifier-border);
    border-radius: 3px;
    background: var(--background-primary);
    color: var(--text-muted);
    font-size: 8px;
    cursor: pointer;
    line-height: 1;
}

.opus-field-move-btn:hover:not(:disabled) {
    border-color: var(--interactive-accent);
    background: var(--interactive-accent);
    color: var(--text-on-accent);
}

.opus-field-move-btn:disabled {
    opacity: 0.25;
    cursor: default;
}

.opus-table th[draggable="true"] .opus-header-content {
    cursor: grab;
}

.opus-table th.dragging {
    opacity: 0.45;
}

.opus-table th.drag-over {
    box-shadow: inset 3px 0 0 var(--interactive-accent);
}

.opus-resize-handle {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 7px;
    cursor: col-resize;
    z-index: 10;
    user-select: none;
}

.opus-resize-handle:hover,
.opus-resize-handle.resizing {
    background-color: var(--interactive-accent);
    opacity: 0.85;
}

.opus-row-height-section {
    padding: 9px 8px;
    border-top: 1px solid
        var(--background-modifier-border);
}

.opus-row-height-header {
    display: flex;
    justify-content: space-between;
    margin-bottom: 5px;
    color: var(--text-muted);
    font-size: 12px;
}

.opus-row-height-slider {
    width: 100%;
}

.opus-field-actions {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    padding: 8px;
    border-top: 1px solid
        var(--background-modifier-border);
}

.opus-field-actions-left,
.opus-field-actions-right {
    display: flex;
    gap: 5px;
}

.opus-small-button {
    height: 28px;
    padding: 3px 8px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 5px;
    background:
        var(--interactive-normal);
    color: var(--text-normal);
    cursor: pointer;
    font-size: 12px;
}

.opus-small-button:hover {
    background:
        var(--interactive-hover);
}

.opus-small-button.primary {
    background:
        var(--interactive-accent);
    color: var(--text-on-accent);
}


/* ------------------------------------------------
 * 활성 필터 및 정렬
 * ------------------------------------------------ */

.opus-control-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
}

.opus-control-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 3px 5px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 6px;
    background:
        var(--background-secondary);
}

.opus-filter-chip {
    border-left: 3px solid
        var(--interactive-accent);
}

.opus-sort-chip {
    border-left: 3px solid
        var(--text-accent);
}

.opus-control-chip-label {
    padding-left: 2px;
    color: var(--interactive-accent);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
}

.opus-sort-chip
.opus-control-chip-label {
    color: var(--text-accent);
}

.opus-control-chip select,
.opus-control-chip input {
    height: 25px;
    max-width: 165px;
    box-sizing: border-box;
    padding: 2px 5px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 4px;
    background:
        var(--background-primary);
    color: var(--text-normal);
    font-size: 12px;
}

.opus-filter-multi-select {
    position: relative;
}

.opus-filter-multi-select > summary {
    min-width: 92px;
    height: 25px;
    box-sizing: border-box;
    padding: 3px 24px 2px 7px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 4px;
    background: var(--background-primary);
    cursor: pointer;
    font-size: 12px;
    list-style: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.opus-filter-multi-select > summary::-webkit-details-marker {
    display: none;
}

.opus-filter-multi-select > summary::after {
    content: "⌄";
    position: absolute;
    right: 7px;
    color: var(--text-muted);
}

.opus-filter-multi-options {
    position: absolute;
    z-index: 10020;
    top: calc(100% + 4px);
    left: 0;
    display: grid;
    gap: 2px;
    min-width: 210px;
    max-height: 260px;
    overflow-y: auto;
    padding: 7px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    box-shadow: var(--shadow-s);
}

.opus-filter-multi-options label {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 27px;
    padding: 3px 5px;
    border-radius: 4px;
    cursor: pointer;
    white-space: nowrap;
}

.opus-filter-multi-options label:hover {
    background: var(--background-modifier-hover);
}

.opus-filter-multi-options input {
    width: auto;
    height: auto;
    margin: 0;
}

.opus-control-remove {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 21px;
    height: 21px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
}

.opus-control-remove:hover {
    background:
        var(--background-modifier-hover);
    color: var(--text-normal);
}


/* ------------------------------------------------
 * 테이블
 * ------------------------------------------------ */

.opus-table-scroll {
    display: block;
    width: 100%;
    overflow-x: auto;
    overflow-y: visible;
    padding-bottom: 5px;
}

.opus-table {
    display: table;
    width: max-content !important;
    min-width: 0 !important;
    max-width: none !important;
    margin: 0 !important;
    border-collapse: collapse !important;
    border-spacing: 0 !important;
    table-layout: fixed !important;
    border: 1px solid
        var(--background-modifier-border);
    font-size: 13px;
    line-height: 1.15;
}

.opus-table tr {
    height:
        var(--opus-row-height) !important;
}

.opus-table th,
.opus-table td {
    position: relative;
    height:
        var(--opus-row-height) !important;
    max-height:
        var(--opus-row-height) !important;
    padding: 3px 6px !important;
    box-sizing: border-box;
    border-right: 1px solid
        var(--background-modifier-border);
    border-bottom: 1px solid
        var(--background-modifier-border);
    vertical-align: middle;
    white-space: nowrap !important;
    overflow: hidden;
    text-overflow: ellipsis;
    word-break: keep-all !important;
}

.opus-table th:last-child,
.opus-table td:last-child {
    border-right: 0;
}

.opus-table tbody
tr:last-child td {
    border-bottom: 0;
}

.opus-table th {
    position: sticky;
    top: 0;
    z-index: 3;
    background:
        var(--background-secondary);
    color: var(--text-normal);
    font-weight: 600;
    text-align: left;
    user-select: none;
}

.opus-table tbody tr:hover {
    background:
        var(--background-modifier-hover);
}

/* ------------------------------------------------
 * To-Do 칸반 보드
 * ------------------------------------------------ */

.opus-todo-board-area {
    width: 100%;
}

.opus-meeting-overview-toolbar { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.opus-meeting-overview-toolbar input[type="search"] { flex: 1 1 260px; min-width: 220px; }
.opus-meeting-overview-actions { display: flex; gap: 7px; margin-left: auto; }
.opus-meeting-kind-filter { position: relative; }
.opus-meeting-kind-filter > summary { background: var(--interactive-normal); border: var(--input-border-width) solid var(--background-modifier-border); border-radius: var(--button-radius); box-shadow: var(--input-shadow); cursor: pointer; list-style: none; padding: 6px 10px; white-space: nowrap; }
.opus-meeting-kind-filter-menu { background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 10px; box-shadow: var(--shadow-s); display: grid; gap: 8px; min-width: 180px; padding: 10px; position: absolute; right: 0; top: calc(100% + 5px); z-index: 30; }
.opus-meeting-kind-filter-menu label { align-items: center; display: flex; gap: 7px; white-space: nowrap; }
.opus-meeting-overview-list { display: grid; gap: 14px; }
.opus-meeting-ticket-group { background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 12px; padding: 12px; }
.opus-meeting-ticket-title { font-weight: 750; margin-bottom: 9px; }
.opus-meeting-overview-card { align-items: center; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 9px; display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) auto; margin-top: 7px; min-height: 60px; padding: 10px 12px; }
.opus-meeting-overview-card-link { align-items: center; color: inherit; display: grid; gap: 12px; grid-template-columns: minmax(145px, .55fr) minmax(140px, .65fr) minmax(0, 2fr); min-width: 0; text-decoration: none; }
.opus-meeting-overview-card-link > :last-child { overflow-wrap: anywhere; }
.opus-meeting-card-actions { display: flex; align-items: center; flex-wrap: nowrap; justify-content: flex-end; gap: 8px; }
.opus-meeting-card-actions > button { height: 30px; margin: 0; padding: 0 10px; position: static; white-space: nowrap; }
.opus-meeting-overview-delete { color: var(--text-error); }
.opus-meeting-overview-date { color: var(--interactive-accent); font-family: var(--font-monospace); font-weight: 700; white-space: nowrap; }
.opus-meeting-overview-kind { background: var(--background-modifier-hover); border-radius: 999px; font-size: var(--font-ui-smaller); padding: 3px 8px; width: fit-content; white-space: nowrap; }
.opus-jira-sortable-header { cursor: pointer; padding-right: 22px !important; position: relative; user-select: none; }
.opus-jira-sortable-header:hover { background: var(--background-modifier-hover); }
.opus-jira-sortable-header[data-sort-direction="asc"]::after { content: " ↑"; color: var(--interactive-accent); }
.opus-jira-sortable-header[data-sort-direction="desc"]::after { content: " ↓"; color: var(--interactive-accent); }
.opus-jira-export-preview-actions { align-items: center; display: flex; gap: 7px; }
.opus-jira-export-memo-button.has-memo { border-color: var(--interactive-accent); color: var(--interactive-accent); }
.opus-jira-memo-backdrop { z-index: 10030; }
.opus-jira-memo-dialog { display: flex; flex-direction: column; max-height: min(520px, 86vh); width: min(620px, 94vw); }
.opus-jira-memo-body { display: grid; gap: 12px; min-height: 0; padding: 14px; }
.opus-jira-memo-ticket-search { width: 100%; }
.opus-jira-memo-ticket-select { min-height: 34px; width: 100%; }
.opus-jira-memo-editor { display: flex; flex-direction: column; min-height: 0; }
.opus-jira-memo-editor-label { color: var(--text-muted); font-size: var(--font-ui-smaller); margin-bottom: 7px; }
.opus-jira-memo-editor textarea { flex: 1; min-height: 180px; resize: vertical; width: 100%; }
.opus-jira-memo-help { color: var(--text-muted); font-size: var(--font-ui-smaller); margin-top: 8px; }
.opus-jira-memo-status { color: var(--text-muted); font-size: var(--font-ui-smaller); margin-top: 8px; }
.opus-jira-memo-actions { display: flex; justify-content: flex-end; padding: 10px 14px; flex-shrink: 0; border-top: 1px solid var(--background-modifier-border); }
.opus-ticket-activity-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; width: 100%; }
.opus-ticket-activity-summary { color: var(--text-muted); font-size: 12px; }
.opus-ticket-activity-tag { font-size: 10px; color: var(--text-muted); border: 1px solid var(--background-modifier-border); border-radius: 5px; padding: 1px 4px; margin-left: 5px; }

.opus-todo-board-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
    padding: 8px 10px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 8px;
    background: var(--background-secondary-alt);
}

.opus-todo-board-guide {
    color: var(--text-muted);
    font-size: 11.5px;
}

.opus-todo-board-filters {
    display: flex;
    flex: 1 1 360px;
    flex-wrap: wrap;
    align-items: center;
    gap: 7px;
}

.opus-todo-search {
    width: min(320px, 34vw);
    min-width: 180px;
    min-height: 31px;
    padding: 5px 9px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    color: var(--text-normal);
}

.opus-todo-quick-view {
    min-height: 31px;
    padding: 4px 8px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    color: var(--text-normal);
}

.opus-todo-board-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

.opus-todo-display-switch {
    display: inline-flex;
    padding: 2px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-secondary);
}

.opus-todo-display-switch button {
    min-height: 26px;
    padding: 3px 9px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    box-shadow: none;
    color: var(--text-muted);
    font-size: 11.5px;
}

.opus-todo-display-switch button.active {
    background: var(--interactive-accent);
    color: var(--text-on-accent);
}

.opus-todo-date-filter {
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.opus-todo-date-filter select,
.opus-todo-date-filter input {
    min-height: 31px;
    box-sizing: border-box;
}

.opus-todo-date-filter input {
    width: 128px;
}

.opus-todo-date-separator {
    color: var(--text-muted);
    font-size: 11px;
}

.opus-todo-date-clear {
    min-height: 29px;
    padding: 3px 7px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    background: var(--background-primary);
    color: var(--text-muted);
    cursor: pointer;
}

.opus-todo-add-button {
    min-height: 30px;
    padding: 4px 11px;
    border: 1px solid var(--interactive-accent);
    border-radius: 7px;
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
}

.opus-todo-add-button:hover {
    filter: brightness(1.06);
}

.opus-todo-export-button {
    min-height: 30px;
    padding: 4px 11px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    color: var(--text-normal);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
}

.opus-todo-export-button:hover {
    border-color: var(--interactive-accent);
    color: var(--interactive-accent);
}

.opus-todo-group-toggle {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    cursor: pointer;
    user-select: none;
}

.opus-todo-board {
    display: grid;
    grid-template-columns: repeat(var(--snm-todo-column-count, 4), minmax(220px, 1fr));
    gap: 10px;
    min-height: 0;
    overflow-x: auto;
    padding-bottom: 8px;
}

.opus-todo-board:has(.opus-todo-column:not(.is-collapsed)) {
    min-height: 430px;
}

.opus-todo-calendar-shell {
    overflow: hidden;
    border: 1px solid var(--background-modifier-border);
    border-radius: 10px;
    background: var(--background-primary);
}

.opus-todo-calendar-header {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--background-modifier-border);
    background: var(--background-secondary);
}

.opus-todo-calendar-header > strong {
    font-size: 15px;
    text-align: center;
}

.opus-todo-calendar-header > select {
    justify-self: end;
    min-height: 29px;
    min-width: 74px;
}

.opus-todo-calendar-navigation {
    display: flex;
    align-items: center;
    gap: 4px;
}

.opus-todo-calendar-navigation button {
    min-width: 30px;
    min-height: 29px;
    padding: 3px 8px;
}

.opus-todo-calendar {
    display: grid;
    grid-template-columns: repeat(7, minmax(120px, 1fr));
    min-width: 840px;
    overflow-x: auto;
}

.opus-todo-calendar-day,
.opus-todo-calendar-weekday {
    border-bottom: 1px solid var(--background-modifier-border);
    border-right: 1px solid var(--background-modifier-border);
}

.opus-todo-calendar-weekday {
    padding: 6px 8px;
    background: var(--background-secondary-alt);
    color: var(--text-muted);
    font-size: 11px;
    font-weight: 700;
    text-align: center;
}

.opus-todo-calendar-weekday.day-0,
.opus-todo-calendar-day:nth-child(7n + 8) .opus-todo-calendar-day-label {
    color: var(--color-red);
}

.opus-todo-calendar-day {
    min-height: 116px;
    padding: 7px;
    background: var(--background-primary);
}

.opus-todo-calendar.view-week .opus-todo-calendar-day {
    min-height: 480px;
}

.opus-todo-calendar-day.is-outside {
    background: var(--background-secondary-alt);
    color: var(--text-faint);
}

.opus-todo-calendar-day.is-today {
    box-shadow: inset 0 0 0 2px var(--interactive-accent);
}

.opus-todo-calendar-day-label {
    margin-bottom: 5px;
    color: var(--text-muted);
    font-size: 11px;
    font-weight: 700;
}

.opus-todo-calendar-item {
    display: block;
    width: 100%;
    height: auto;
    margin: 4px 0;
    padding: 5px 6px;
    border: 1px solid var(--background-modifier-border);
    border-left: 3px solid var(--text-muted);
    border-radius: 6px;
    background: var(--background-secondary);
    box-shadow: none;
    color: var(--text-normal);
    text-align: left;
    white-space: normal;
}

.opus-todo-calendar-item.status-pending { border-left-color: var(--text-muted); }
.opus-todo-calendar-item.status-waiting { border-left-color: var(--text-warning, #b7791f); }
.opus-todo-column[data-todo-status="waiting"] { border-top: 3px solid var(--text-warning, #b7791f); }
.opus-ticket-todo-status-filters { flex-wrap: wrap; }
.opus-todo-calendar-item.status-in-progress { border-left-color: var(--interactive-accent); }
.opus-todo-calendar-item.status-done { border-left-color: var(--color-green); opacity: 0.78; }

.opus-todo-calendar-item span,
.opus-todo-calendar-item strong,
.opus-todo-calendar-item small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
}

.opus-todo-calendar-item span {
    color: var(--interactive-accent);
    font-size: 9.5px;
    font-weight: 700;
}

.opus-todo-calendar-item strong {
    margin-top: 2px;
    font-size: 10.5px;
    line-height: 1.35;
}

.opus-todo-calendar-item small {
    float: right;
    color: var(--text-faint);
    font-size: 9px;
}

.opus-todo-calendar-empty {
    color: var(--text-faint);
    font-size: 10px;
}

.opus-todo-calendar-day:has(.opus-todo-calendar-item) .opus-todo-calendar-empty {
    display: none;
}

.opus-todo-calendar.view-day {
    grid-template-columns: 1fr;
    min-width: 0;
}

.opus-todo-calendar.view-day .opus-todo-calendar-day {
    min-height: 480px;
}

.opus-todo-column {
    min-width: 240px;
    min-height: 410px;
    padding: 9px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 10px;
    background: var(--background-secondary);
    transition: border-color 120ms ease, background 120ms ease;
}

.opus-todo-column.is-collapsed {
    min-height: 0;
    align-self: start;
}

.opus-todo-column.is-collapsed > :not(.opus-todo-column-header) {
    display: none !important;
}

.opus-todo-column.drag-over {
    border-color: var(--interactive-accent);
    background: var(--background-modifier-hover);
}

.opus-todo-column-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 9px;
    padding: 2px 3px 8px;
    border-bottom: 1px solid var(--background-modifier-border);
    font-weight: 700;
}

.opus-todo-column-toggle {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 0;
    border: 0 !important;
    background: transparent !important;
    background-image: none !important;
    color: var(--text-normal);
    cursor: pointer;
    font: inherit;
    box-shadow: none !important;
    appearance: none;
}

.opus-todo-column-toggle:hover {
    background: transparent !important;
    box-shadow: none !important;
    color: var(--interactive-accent);
}

.opus-todo-column-chevron {
    width: 12px;
    color: var(--text-muted);
    font-size: 11px;
}

.opus-todo-count {
    min-width: 23px;
    padding: 2px 6px;
    border-radius: 999px;
    background: var(--background-primary);
    color: var(--text-muted);
    text-align: center;
    font-size: 11px;
}

.opus-todo-load-more {
    display: block;
    width: 100%;
    margin-top: 9px;
    padding: 8px 10px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 8px;
    background: var(--interactive-normal);
    color: var(--text-muted);
    cursor: pointer;
    font-size: 11.5px;
    font-weight: 600;
    text-align: center;
}

.opus-todo-load-more:hover {
    border-color: var(--interactive-accent);
    background: var(--interactive-hover);
    color: var(--text-normal);
}

.opus-todo-column-add {
    display: block;
    width: 100%;
    min-height: 36px;
    margin-top: 9px;
    padding: 8px 10px;
    border: 1px dashed var(--background-modifier-border);
    border-radius: 8px;
    background: transparent;
    box-shadow: none;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 11.5px;
    font-weight: 600;
    text-align: center;
}

.opus-todo-column-add:hover {
    border-color: var(--interactive-accent);
    background: var(--background-modifier-hover);
    color: var(--interactive-accent);
}

.opus-todo-ticket-group + .opus-todo-ticket-group {
    margin-top: 12px;
}

.opus-todo-ticket-heading {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 3px 2px 6px;
    color: var(--text-muted);
    font-size: 11.5px;
    font-weight: 700;
}

.opus-todo-card {
    margin-bottom: 7px;
    padding: 9px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 8px;
    background: var(--background-primary);
    box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
    cursor: grab;
}

.opus-todo-card:hover {
    border-color: var(--interactive-accent);
    box-shadow: 0 3px 10px rgb(0 0 0 / 10%);
}

.opus-todo-card:active, .opus-todo-card.dragging {
    cursor: grabbing;
}

.opus-todo-card.dragging {
    opacity: 0.48;
}

.opus-todo-card.overdue {
    border-color: var(--color-red);
    box-shadow: inset 3px 0 0 var(--color-red), 0 1px 2px rgb(0 0 0 / 8%);
}

.opus-todo-card.urgent {
    border-color: var(--color-orange);
    box-shadow: inset 3px 0 0 var(--color-orange), 0 1px 2px rgb(0 0 0 / 8%);
}

.opus-todo-card.soon {
    border-color: var(--color-yellow);
    box-shadow: inset 3px 0 0 var(--color-yellow), 0 1px 2px rgb(0 0 0 / 8%);
}

.opus-todo-card.done {
    border-color: color-mix(in srgb, var(--color-green) 58%, var(--background-modifier-border));
    box-shadow: inset 3px 0 0 var(--color-green), 0 1px 2px rgb(0 0 0 / 8%);
}

.opus-todo-card-ticket {
    margin-bottom: 5px;
    color: var(--interactive-accent);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
}

.opus-todo-card-text {
    margin-bottom: 7px;
    overflow-wrap: anywhere;
    line-height: 1.45;
}

.opus-todo-card-detail {
    color: var(--text-muted);
    display: -webkit-box;
    font-size: 11.5px;
    line-height: 1.4;
    margin: -2px 0 8px;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
}

.opus-todo-card-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
}

.opus-todo-card-date {
    color: var(--text-faint);
    font-size: 10.5px;
}

.opus-todo-card-timing {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
}

.opus-todo-due-badge {
    display: inline-flex;
    align-items: center;
    min-height: 22px;
    padding: 2px 7px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 999px;
    background: var(--background-secondary);
    color: var(--text-muted);
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
}

.opus-todo-due-badge.overdue {
    border-color: color-mix(in srgb, var(--color-red) 45%, transparent);
    background: color-mix(in srgb, var(--color-red) 12%, var(--background-primary));
    color: var(--color-red);
}

.opus-todo-due-badge.urgent {
    border-color: color-mix(in srgb, var(--color-orange) 45%, transparent);
    background: color-mix(in srgb, var(--color-orange) 10%, var(--background-primary));
    color: var(--color-orange);
}

.opus-todo-due-badge.soon {
    border-color: color-mix(in srgb, var(--color-yellow) 55%, transparent);
    background: color-mix(in srgb, var(--color-yellow) 10%, var(--background-primary));
    color: color-mix(in srgb, var(--color-yellow) 72%, var(--text-normal));
}

.opus-todo-due-badge.done {
    color: var(--text-faint);
    text-decoration: line-through;
}

.opus-todo-completed-badge {
    display: inline-flex;
    align-items: center;
    min-height: 22px;
    padding: 2px 7px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-green) 10%, var(--background-secondary));
    color: var(--color-green);
    font-size: 10.5px;
    white-space: nowrap;
}

.opus-todo-detail-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px;
}

.opus-todo-detail-item {
    padding: 9px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-secondary);
}

.opus-todo-detail-item > span {
    display: block;
    margin-bottom: 3px;
    color: var(--text-faint);
    font-size: 10.5px;
}

.opus-todo-detail-item > strong {
    display: block;
    overflow-wrap: anywhere;
    font-size: 12px;
}

.opus-todo-detail-description {
    min-height: 76px;
    padding: 11px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    line-height: 1.55;
    overflow-wrap: anywhere;
}

@media (max-width: 760px) {
    .opus-todo-board-toolbar,
    .opus-todo-board-filters,
    .opus-todo-board-actions {
        align-items: stretch;
        flex-direction: column;
    }

    .opus-todo-search {
        width: 100%;
    }

    .opus-todo-date-filter {
        display: grid;
        grid-template-columns: 1fr 1fr;
    }

    .opus-todo-date-filter select,
    .opus-todo-date-filter .opus-todo-date-clear {
        grid-column: 1 / -1;
    }

    .opus-todo-date-separator {
        display: none;
    }

    .opus-todo-detail-grid {
        grid-template-columns: 1fr;
    }

    .opus-ticket-todo-layout {
        grid-template-columns: 1fr;
        max-height: 72vh;
    }

    .opus-ticket-todo-list-pane {
        border-bottom: 1px solid var(--background-modifier-border);
        border-right: 0;
        max-height: 230px;
    }
}

.opus-todo-summary-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
}

.opus-todo-summary-counts {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    font-size: 11px;
    white-space: nowrap;
}

.opus-todo-summary-cell.empty .opus-todo-summary-counts {
    color: var(--text-faint);
}

.opus-todo-summary-add {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 22px;
    height: 22px;
    flex: 0 0 22px;
    padding: 0;
    border: 1px solid var(--background-modifier-border);
    border-radius: 50%;
    background: var(--background-secondary);
    color: var(--interactive-accent);
    cursor: pointer;
    font-size: 14px;
    line-height: 1;
}

.opus-todo-summary-list {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 22px;
    height: 22px;
    flex: 0 0 22px;
    padding: 0;
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    background: var(--background-secondary);
    color: var(--text-muted);
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
}

.opus-todo-summary-add:hover,
.opus-todo-summary-list:hover {
    border-color: var(--interactive-accent);
    background: var(--background-modifier-hover);
    color: var(--interactive-accent);
}

.opus-ticket-todo-modal {
    width: min(920px, 96vw);
    max-height: min(720px, 90vh);
}

.opus-ticket-todo-layout {
    display: grid;
    grid-template-columns: minmax(240px, 320px) minmax(0, 1fr);
    min-height: 380px;
    max-height: min(600px, 75vh);
}

.opus-ticket-todo-list-pane {
    border-right: 1px solid var(--background-modifier-border);
    overflow-y: auto;
    padding: 10px;
}

.opus-ticket-todo-list-summary {
    color: var(--text-muted);
    font-size: 12px;
    margin: 0 3px 9px;
}

.opus-ticket-todo-status-filters {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin: 0 0 9px;
}

.opus-ticket-todo-status-filter {
    background: var(--background-primary);
    border: 1px solid var(--background-modifier-border);
    border-radius: 999px;
    font-size: 11px;
    height: 28px;
    padding: 0 9px;
}

.opus-ticket-todo-status-filter.active {
    background: var(--interactive-accent);
    border-color: var(--interactive-accent);
    color: var(--text-on-accent);
}

.opus-todo-card-result {
    border-top: 1px solid var(--background-modifier-border);
    margin-top: 8px;
    padding-top: 7px;
}

.opus-todo-card-result > strong {
    color: var(--text-muted);
    display: block;
    font-size: 11px;
    margin-bottom: 3px;
}

.opus-ticket-todo-list-item {
    background: transparent;
    border: 1px solid transparent;
    border-radius: 8px;
    box-shadow: none;
    color: var(--text-normal);
    cursor: pointer;
    display: block;
    height: auto;
    margin: 3px 0;
    padding: 9px;
    text-align: left;
    width: 100%;
}

.opus-ticket-todo-list-item:hover {
    background: var(--background-modifier-hover);
}

.opus-ticket-todo-list-item.selected {
    background: color-mix(in srgb, var(--interactive-accent) 10%, var(--background-primary));
    border-color: var(--interactive-accent);
}

.opus-ticket-todo-list-heading {
    align-items: center;
    display: flex;
    gap: 6px;
}

.opus-ticket-todo-list-text {
    display: -webkit-box;
    font-size: 13px;
    line-height: 1.35;
    margin-top: 5px;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
}

.opus-ticket-todo-list-date {
    color: var(--text-muted);
    font-size: 11px;
    margin-left: auto;
}

.opus-ticket-todo-detail-pane {
    min-width: 0;
    overflow-y: auto;
    padding: 16px;
}

.opus-ticket-todo-detail-empty {
    align-items: center;
    color: var(--text-muted);
    display: flex;
    height: 100%;
    justify-content: center;
}

.opus-ticket-todo-detail-text {
    background: var(--background-secondary);
    border: 1px solid var(--background-modifier-border);
    border-radius: 9px;
    line-height: 1.55;
    overflow-wrap: anywhere;
    padding: 12px;
    user-select: text;
    white-space: pre-wrap;
}

.opus-ticket-todo-detail-text a {
    overflow-wrap: anywhere;
    user-select: text;
}

.opus-ticket-todo-detail-secondary {
    background: var(--background-secondary);
    color: var(--text-muted);
    margin-top: 10px;
}

.opus-ticket-todo-detail-secondary > strong {
    color: var(--text-normal);
    display: block;
    margin-bottom: 6px;
}

.opus-ticket-todo-detail-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    justify-content: flex-end;
    margin-top: 14px;
}

.opus-todo-create-modal {
    width: min(520px, 94vw);
}

.opus-note-modal.opus-jira-export-modal {
    width: min(1580px, 98vw);
    max-width: 98vw;
    height: min(900px, 94vh);
    max-height: 94vh;
    user-select: text;
}

.opus-jira-export-modal :is(p, span, small, h4, th, td, pre) {
    user-select: text !important;
}

.opus-jira-export-body {
    display: grid;
    grid-template-columns: minmax(330px, 1fr) minmax(250px, 0.75fr) minmax(520px, 1.65fr);
    gap: 12px;
    padding: 14px 16px;
    flex: 1;
    min-height: 0;
    overflow: hidden;
}

.opus-jira-export-panel {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    padding: 12px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 9px;
    background: var(--background-secondary-alt);
}

.opus-jira-export-panel h4 {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-normal);
    flex-shrink: 0;
}

.opus-jira-export-preview-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
}

.opus-jira-export-preview-heading h4 {
    margin: 0;
}

.opus-jira-export-preview-heading select {
    min-height: 29px;
    padding: 3px 8px;
}

.opus-jira-export-search {
    width: 100%;
    min-height: 32px;
    box-sizing: border-box;
    margin-bottom: 8px;
    flex-shrink: 0;
}

.opus-jira-export-filters {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-bottom: 9px;
    flex-shrink: 0;
}

.opus-jira-export-filters label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    color: var(--text-muted);
    font-size: 11px;
}

.opus-jira-export-date-range {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 166px), 1fr));
    align-items: start;
    gap: 7px;
}

.opus-jira-export-date-range > label { min-width: 0; }
.opus-jira-export-period { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; }
.opus-jira-export-period > label { flex: 1 1 145px; min-width: 0; }
.opus-jira-export-sort { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
.opus-jira-export-sort select { max-width: 100%; min-width: 0; }

.opus-jira-export-filters select,
.opus-jira-export-filters input[type="date"] {
    width: 100%;
    min-height: 30px;
    height: 30px;
    padding: 2px 6px;
    box-sizing: border-box;
}

.opus-jira-export-filters .opus-jira-export-completed-toggle {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    color: var(--text-normal);
    font-size: 12px;
    cursor: pointer;
}

.opus-jira-export-status-filter {
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    padding: 6px 8px;
    font-size: 12px;
}

.opus-jira-export-status-filter summary { cursor: pointer; }
.opus-jira-export-status-options { display: grid; gap: 6px; padding-top: 8px; }
.opus-jira-export-filters .opus-jira-export-status-options label {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    color: var(--text-normal);
    font-size: 12px;
    cursor: pointer;
}

.opus-jira-export-task-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
    flex-shrink: 0;
}

.opus-jira-export-task-actions small {
    margin-inline-end: auto;
    color: var(--text-muted);
}

.opus-jira-export-task-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: scroll;
    scrollbar-gutter: stable;
    padding-right: 8px;
}

.opus-jira-export-ticket {
    display: block;
    flex: 0 0 auto;
    height: auto !important;
    max-height: none !important;
    min-width: 0;
    overflow: visible !important;
    padding: 7px 8px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    background: var(--background-primary);
}

.opus-jira-export-ticket-header,
.opus-jira-export-task {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.opus-jira-export-ticket-header {
    font-weight: 600;
    font-size: 12.5px;
}

.opus-jira-export-ticket-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
    padding: 2px 0;
    border: 0 !important;
    background: transparent !important;
    box-shadow: none !important;
    color: var(--text-normal);
    cursor: pointer;
    font: inherit;
    text-align: left;
}

.opus-jira-export-ticket-toggle:hover {
    background: transparent !important;
    box-shadow: none !important;
    color: var(--interactive-accent);
}

.opus-jira-export-ticket-chevron {
    width: 12px;
    color: var(--text-muted);
    font-size: 10px;
}

.opus-jira-export-ticket-tasks {
    display: flex;
    flex-direction: column;
    height: auto;
    max-height: none;
    min-width: 0;
    overflow: visible;
}

.opus-jira-export-ticket-tasks.is-collapsed {
    display: none;
}

.opus-jira-export-task {
    margin: 0;
    color: var(--text-muted);
    font-size: 11.5px;
}

.opus-jira-export-task-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 5px;
    margin: 5px 0 0 20px;
    min-width: 0;
}

.opus-jira-export-task input {
    flex: 0 0 auto;
}

.opus-jira-export-task-text {
    display: -webkit-box;
    min-width: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    word-break: break-word;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
}

.opus-jira-export-task-row.expanded .opus-jira-export-task-text {
    display: block;
    overflow: visible;
    -webkit-line-clamp: unset;
}

.opus-jira-export-task-more {
    padding: 1px 4px;
    border: 0 !important;
    background: transparent !important;
    color: var(--interactive-accent);
    cursor: pointer;
    font-size: 10.5px;
    white-space: nowrap;
    box-shadow: none !important;
}

.opus-jira-export-task-more:hover {
    background: transparent !important;
    box-shadow: none !important;
    text-decoration: underline;
}

.opus-jira-export-fields {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-right: 4px;
}

.opus-jira-export-translation {
    background: var(--background-secondary);
    border: 1px solid var(--background-modifier-border);
    border-radius: 8px;
    color: var(--text-normal);
    display: grid;
    gap: 3px;
    margin: 0 0 10px;
    padding: 9px 10px;
}

.opus-jira-export-translation label {
    align-items: center;
    display: flex;
    font-weight: 600;
    gap: 7px;
}

.opus-jira-export-translation small {
    color: var(--text-muted);
    line-height: 1.35;
    padding-left: 23px;
}

.opus-jira-export-translation.is-working small {
    color: var(--interactive-accent);
}

.opus-jira-export-field {
    display: grid;
    grid-template-columns: auto 1fr auto auto;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 6px;
    background: var(--background-primary);
    font-size: 12px;
}

.opus-jira-export-field button {
    min-width: 24px;
    height: 22px;
    padding: 0 4px;
    font-size: 11px;
    line-height: 1;
}

.opus-jira-export-preview {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    user-select: text;
}

.opus-jira-export-cell-text {
    margin: 0;
    padding: 14px;
    color: var(--text-normal);
    font-family: var(--font-text);
    font-size: 12px;
    line-height: 1.6;
    overflow-wrap: anywhere;
    user-select: text !important;
    white-space: pre-wrap;
}

.opus-jira-export-preview-heading { flex-wrap: wrap; }
.opus-jira-export-preview-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 6px; }
.opus-jira-weekly-archive { width: min(1040px, 94vw); max-height: 90vh; }
.opus-jira-weekly-body { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px; overflow: auto; min-height: 0; }
.opus-jira-weekly-body > p { margin: 0 0 4px; color: var(--text-muted); }
.opus-jira-weekly-list-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 12px; padding: 10px; border: 1px solid var(--background-modifier-border); border-radius: 8px; }
.opus-jira-weekly-list-row small { color: var(--text-muted); overflow-wrap: anywhere; }
.opus-jira-weekly-toolbar, .opus-jira-weekly-footer { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.opus-jira-weekly-toolbar [aria-pressed="true"] { background: var(--interactive-accent); color: var(--text-on-accent); }
.opus-jira-weekly-body .opus-jira-export-preview { max-height: 62vh; }
.opus-jira-edit-help { color: var(--text-muted); flex: 0 0 auto; font-size: 11px; line-height: 1.5; margin: 4px 0 9px; }
.opus-jira-export-preview td.is-editable { cursor: text; }
.opus-jira-export-preview td.is-editable:hover:not(:has(.opus-jira-remove-row:hover)),
.opus-jira-export-preview td.is-editable:focus-visible { outline: 1px solid var(--interactive-accent); outline-offset: -2px; }
.opus-jira-export-preview td.is-edited { background: color-mix(in srgb, var(--interactive-accent) 9%, var(--background-primary)); box-shadow: inset 3px 0 var(--interactive-accent); }
.opus-jira-export-ticket-toggle > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.opus-modal-backdrop.opus-jira-edit-backdrop { z-index: 11030; }
.opus-jira-edit-dialog { max-height: 90vh; overflow: hidden; width: min(900px, 96vw); }
.opus-jira-edit-dialog.opus-weekly-save { width: min(440px, 94vw); height: auto; overflow-wrap: anywhere; }
.opus-jira-edit-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: 10px; min-height: 0; overflow: auto; padding: 16px; }
.opus-jira-edit-body > input,
.opus-jira-edit-body > select,
.opus-jira-edit-body > label { flex: 0 0 auto; min-width: 0; width: 100%; }
.opus-jira-edit-body > label { display: flex; flex-direction: column; gap: 5px; }
.opus-jira-edit-body select { max-width: 100%; min-width: 0; width: 100%; }
.opus-jira-field-input { box-sizing: border-box; flex: 1 1 180px; font-family: var(--font-text); line-height: 1.5; max-height: 45vh; min-height: 120px; resize: vertical; width: 100%; }
.opus-jira-json-dialog { height: min(760px, 90vh); }
.opus-jira-json-input { box-sizing: border-box; flex: 1 1 240px; font-family: var(--font-monospace); font-size: 12px; line-height: 1.5; min-height: 120px; resize: none; tab-size: 2; width: 100%; }
.opus-jira-edit-message { color: var(--text-error); flex: 0 0 auto; font-size: 12px; max-height: 100px; overflow: auto; padding: 0 16px 10px; }
.opus-jira-edit-message:empty { display: none; }
.opus-jira-edit-actions { align-items: center; border-top: 1px solid var(--background-modifier-border); display: flex; flex: 0 0 auto; flex-wrap: wrap; gap: 8px; justify-content: flex-end; padding: 12px 16px; }
.opus-jira-edit-actions > button { flex: 0 0 auto; height: auto; min-height: 32px; white-space: nowrap; }

.opus-jira-export-preview table {
    width: max-content;
    min-width: 100%;
    border-collapse: collapse;
    font-size: 11px;
}

.opus-jira-export-preview table.has-row-actions {
    margin-inline-start: 36px;
    min-width: calc(100% - 36px);
    overflow: visible;
}
.opus-jira-export-preview .has-row-actions > tbody > tr > td:first-child {
    position: relative;
    overflow: visible;
    height: 34px;
    box-sizing: border-box;
}
.opus-jira-export-preview .has-row-actions > tbody > tr > td:first-child::before {
    content: "";
    position: absolute;
    inset: 0 auto -1px -36px;
    width: 36px;
    border-bottom: 1px solid var(--background-modifier-border);
    background: var(--background-secondary);
    pointer-events: none;
}
.opus-jira-export-preview .has-row-actions tr:is(:hover, :focus-within) > td {
    background: color-mix(in srgb, var(--interactive-accent) 9%, var(--background-primary));
}
.opus-jira-export-preview .has-row-actions tr:has(.opus-jira-remove-row:is(:hover, :focus-visible)) > td,
.opus-jira-export-preview .has-row-actions tr:has(.opus-jira-remove-row:is(:hover, :focus-visible)) > td:first-child::before {
    background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
}
.opus-jira-export-preview td.is-ticketless {
    color: var(--text-muted);
    font-weight: 500;
}
.opus-jira-export-preview button.opus-jira-remove-row {
    position: absolute;
    left: -29px;
    top: 50%;
    transform: translateY(-50%);
    box-sizing: border-box;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    min-width: 0;
    min-height: 0;
    padding: 0;
    margin: 0;
    background: var(--background-primary);
    box-shadow: none;
    border: 1px solid var(--background-modifier-border);
    border-radius: 50%;
    color: var(--text-muted);
    cursor: pointer;
}
.opus-jira-export-preview button.opus-jira-remove-row::before {
    content: "";
    width: 10px;
    height: 2px;
    border-radius: 1px;
    background: currentColor;
}
.opus-jira-export-preview button.opus-jira-remove-row:is(:hover, :focus-visible) {
    color: var(--background-primary);
    background: var(--text-error);
    border-color: var(--text-error);
}

.opus-jira-export-preview th,
.opus-jira-export-preview td {
    padding: 5px 7px;
    border: 1px solid var(--background-modifier-border);
    text-align: left;
    vertical-align: top;
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: normal;
}

.opus-jira-export-preview [data-jira-field="no"],
.opus-jira-export-preview [data-jira-field="ticket"] {
    white-space: nowrap;
}

.opus-jira-export-preview [data-jira-field="no"] {
    min-width: 42px;
}

.opus-jira-export-preview [data-jira-field="ticket"] {
    min-width: 92px;
}

.opus-jira-export-preview [data-jira-field="description"] {
    min-width: 280px;
    max-width: 360px;
}

.opus-jira-export-preview [data-jira-field="phase"] {
    min-width: 120px;
    max-width: 180px;
}

.opus-jira-export-preview [data-jira-field="status"] {
    min-width: 90px;
    white-space: nowrap;
}

.opus-jira-export-preview [data-jira-field="todo"],
.opus-jira-export-preview [data-jira-field="todoDetails"] {
    min-width: 240px;
    max-width: 380px;
}

.opus-jira-export-preview th {
    background: var(--background-secondary);
    position: sticky;
    top: 0;
    font-weight: 600;
    z-index: 1;
}

.opus-jira-export-preview td ul,
.opus-jira-export-preview td ol {
    margin: 2px 0;
    padding-inline-start: 1.35em;
}

.opus-jira-export-preview td li { margin: 1px 0; }

.opus-jira-export-empty {
    padding: 24px;
    color: var(--text-muted);
    text-align: center;
    font-size: 12.5px;
}

@media (max-width: 900px) {
    .opus-jira-export-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
    }
    .opus-note-modal.opus-jira-export-modal {
        height: auto;
        max-height: 94vh;
    }
    .opus-jira-export-task-list,
    .opus-jira-export-fields,
    .opus-jira-export-preview {
        max-height: 240px;
    }
}

.opus-todo-create-body {
    display: flex;
    flex-direction: column;
    gap: 13px;
    padding: 16px;
}

.opus-todo-form-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.opus-todo-form-field > span {
    color: var(--text-muted);
    font-size: 11.5px;
    font-weight: 600;
}

.opus-todo-form-field select,
.opus-todo-form-field input,
.opus-todo-form-field textarea {
    width: 100%;
    box-sizing: border-box;
    border: 1px solid var(--background-modifier-border);
    border-radius: 7px;
    background: var(--background-primary);
    color: var(--text-normal);
    font-family: inherit;
}

.opus-todo-form-field select,
.opus-todo-form-field input {
    min-height: 35px;
    padding: 5px 8px;
}

.opus-todo-form-field textarea {
    min-height: 105px;
    padding: 9px;
    resize: vertical;
    line-height: 1.5;
}

.opus-todo-form-required {
    color: var(--color-red);
}

.opus-todo-create-actions {
    display: flex;
    justify-content: flex-end;
    gap: 7px;
    padding: 11px 16px;
    border-top: 1px solid var(--background-modifier-border);
}

.opus-todo-status-select {
    height: 25px;
    max-width: 92px;
    padding: 1px 4px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 5px;
    background: var(--background-primary);
    color: var(--text-normal);
    font-size: 11px;
}

.opus-todo-empty {
    padding: 28px 10px;
    color: var(--text-muted);
    text-align: center;
    font-size: 12px;
}

.opus-cell-content {
    display: block;
    width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.opus-inline-date {
    box-sizing: border-box;
    width: 100%;
    min-width: 88px;
    height: 24px;
    padding: 1px 3px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-normal);
    font-size: 12px;
}

.opus-inline-date:hover,
.opus-inline-date:focus {
    border-color: var(--interactive-accent);
    background: var(--background-primary);
}

.opus-last-checked-control {
    align-items: center;
    display: flex;
    gap: 3px;
    width: 100%;
}

.opus-last-checked-control .opus-inline-date {
    min-width: 0;
}

.opus-last-checked-today {
    align-items: center;
    border: 1px solid var(--background-modifier-border);
    border-radius: 5px;
    display: inline-flex;
    flex: 0 0 24px;
    height: 24px;
    justify-content: center;
    padding: 0;
}

.opus-last-checked-today:hover {
    border-color: var(--interactive-accent);
    color: var(--interactive-accent);
}

.opus-inline-priority {
    box-sizing: border-box;
    width: 100%;
    height: 24px;
    padding: 1px 3px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-normal);
    font-size: 12px;
}

.opus-inline-priority:hover,
.opus-inline-priority:focus {
    border-color: var(--interactive-accent);
    background: var(--background-primary);
}

.opus-link-header,
.opus-link-cell,
.opus-document-header,
.opus-document-cell {
    text-align: center !important;
}


/* ------------------------------------------------
 * 외부 링크 아이콘
 * ------------------------------------------------ */

.opus-external-link {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    text-decoration: none !important;
    font-size: 11px;
    line-height: 1;
}

.opus-external-link:hover {
    background:
        var(--background-modifier-hover);
}


/* ------------------------------------------------
 * 내부 문서 아이콘
 * ------------------------------------------------ */

.opus-document-links {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    width: 100%;
}

.opus-internal-document-link {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 21px;
    height: 21px;
    border-radius: 4px;
    text-decoration: none !important;
    font-size: 12px;
    line-height: 1;
}

.opus-internal-document-link:hover {
    background:
        var(--background-modifier-hover);
}


/* ------------------------------------------------
 * 컬럼 리사이즈
 * ------------------------------------------------ */

.opus-resize-handle {
    position: absolute;
    top: 0;
    right: -3px;
    z-index: 10;
    width: 7px;
    height: 100%;
    cursor: col-resize;
}

.opus-resize-handle:hover::after,
.opus-resize-handle.resizing::after {
    content: "";
    position: absolute;
    top: 0;
    left: 3px;
    width: 2px;
    height: 100%;
    background:
        var(--interactive-accent);
}


/* ------------------------------------------------
 * 헤더 정렬 표시
 * ------------------------------------------------ */

.opus-header-content {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow: hidden;
}

.opus-header-label {
    overflow: hidden;
    text-overflow: ellipsis;
}

.opus-header-sort-badge {
    display: inline-flex;
    flex: 0 0 auto;
    justify-content: center;
    align-items: center;
    min-width: 16px;
    height: 16px;
    padding: 0 3px;
    border-radius: 4px;
    background:
        var(--background-modifier-hover);
    color: var(--text-accent);
    font-size: 10px;
}

.opus-header-sort-priority {
    margin-left: 1px;
    color: var(--text-muted);
    font-size: 9px;
}


/* ------------------------------------------------
 * CR 작업 일지 버튼
 * ------------------------------------------------ */

.opus-cr-cell {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
}

.opus-cr-value {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.opus-work-log-button {
    display: inline-flex;
    flex: 0 0 auto;
    justify-content: center;
    align-items: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-muted);
    font-size: 11px;
    cursor: pointer;
}

.opus-work-log-button:hover {
    background:
        var(--background-modifier-hover);
    color: var(--text-normal);
}

.opus-work-log-button.empty {
    opacity: 0.28;
}

.opus-latest-worklog-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.opus-latest-worklog-date {
    display: inline-block;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--background-modifier-form-field);
    color: var(--text-muted);
    font-size: 11px;
    font-family: var(--font-monospace);
    flex-shrink: 0;
}

.opus-latest-worklog-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}


/* ------------------------------------------------
 * 결과 없음
 * ------------------------------------------------ */

.opus-empty-result {
    display: inline-block;
    padding: 24px;
    color: var(--text-muted);
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 5px;
}


/* ------------------------------------------------
 * 작업 일지 팝업
 * ------------------------------------------------ */

.opus-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10000;
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 20px;
    background:
        rgba(0, 0, 0, 0.52);
}

.opus-note-modal {
    display: flex;
    flex-direction: column;
    width: min(640px, 94vw);
    max-height: min(760px, 90vh);
    overflow: hidden;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 11px;
    background:
        var(--background-primary);
    box-shadow: var(--shadow-l);
}

.markdown-preview-sizer:has(.opus-dashboard),
.markdown-preview-section:has(.opus-dashboard) {
    max-width: none !important;
    width: 100% !important;
}

.opus-worklog-ticket-summary {
    flex: 0 1 auto;
    max-height: min(400px, 46vh);
    margin: 12px 14px 4px;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 14px 16px;
    border: 1px solid var(--background-modifier-border);
    border-radius: 10px;
    background: var(--background-secondary);
    white-space: pre-wrap;
}

.opus-worklog-ticket-summary-label {
    margin-bottom: 5px;
    color: var(--text-muted);
    font-size: 0.72rem;
    letter-spacing: 0.04em;
}

.opus-worklog-ticket-description {
    margin-top: 10px;
    border-top: 1px solid var(--background-modifier-border);
    padding-top: 8px;
}

.opus-worklog-ticket-description summary {
    cursor: pointer;
    font-weight: 600;
}

.opus-worklog-ticket-description > div {
    max-height: min(260px, 30vh);
    margin-top: 8px;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-right: 6px;
    line-height: 1.55;
}

.opus-worklog-ticket-status {
    margin-top: 10px;
    color: var(--text-muted);
    font-size: 0.86rem;
}

.opus-note-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 11px 14px;
    border-bottom: 1px solid
        var(--background-modifier-border);
}

.opus-note-title {
    margin: 0 !important;
    font-size: 15px;
}

.opus-note-close {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    width: 27px;
    height: 27px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
}

.opus-note-close:hover {
    background:
        var(--background-modifier-hover);
}

.opus-note-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 9px 13px;
    border-bottom: 1px solid
        var(--background-modifier-border);
}

.opus-note-view-options {
    display: flex;
    align-items: center;
    gap: 6px;
}

.opus-note-view-button {
    height: 28px;
    padding: 4px 9px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 6px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 12px;
}

.opus-note-view-button.active {
    background:
        var(--interactive-accent);
    color: var(--text-on-accent);
    border-color:
        var(--interactive-accent);
}

.opus-work-log-sort.hidden {
    display: none;
}

.opus-note-body {
    flex: 1 1 auto;
    min-height: 110px;
    overflow-y: auto;
    padding: 14px;
}

.opus-work-log-list {
    display: flex;
    flex-direction: column;
    gap: 9px;
}

.opus-work-log-entry {
    padding: 10px 11px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 7px;
    background:
        var(--background-secondary);
}

.opus-work-log-heading {
    align-items: center;
    display: flex;
    justify-content: space-between;
    gap: 8px;
}

.opus-work-log-date {
    display: block;
    margin-bottom: 5px;
    color:
        var(--interactive-accent);
    font-size: 12px;
    font-weight: 600;
}

.opus-work-log-delete {
    width: 24px;
    height: 24px;
    min-width: 24px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    line-height: 1;
}

.opus-work-log-delete:hover,
.opus-work-log-delete.is-confirming {
    width: auto;
    padding: 0 7px;
    color: var(--text-on-accent);
    background: var(--color-red);
}

.opus-work-log-text.markdown-rendered {
    white-space: normal;
}

.opus-work-log-text.markdown-rendered > :first-child { margin-top: 0; }
.opus-work-log-text.markdown-rendered > :last-child { margin-bottom: 0; }
.opus-work-log-text.markdown-rendered ul,
.opus-work-log-text.markdown-rendered ol {
    margin-block: 0.25em;
    padding-inline-start: 1.45em;
}

.opus-work-log-text {
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: keep-all;
    overflow-wrap: break-word;
}

.opus-work-log-text .internal-link {
    color: var(--link-color);
    cursor: pointer;
    font-weight: 600;
    text-decoration-line:
        var(--link-decoration);
}

.opus-work-log-text .internal-link:hover {
    color: var(--link-color-hover);
    text-decoration-line:
        var(--link-decoration-hover);
}

.opus-no-work-log {
    padding: 24px;
    color: var(--text-muted);
    text-align: center;
}

.opus-add-log-area {
    padding: 12px 14px;
    border-top: 1px solid
        var(--background-modifier-border);
    background:
        var(--background-secondary);
}

.opus-add-log-area.hidden {
    display: none;
}

.opus-add-log-time {
    margin-bottom: 7px;
    color: var(--text-muted);
    font-size: 12px;
}

.opus-add-log-input {
    width: 100%;
    min-height: 78px;
    box-sizing: border-box;
    resize: vertical;
    padding: 8px 9px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 6px;
    background:
        var(--background-primary);
    color: var(--text-normal);
    font-family: inherit;
    font-size: 13px;
    line-height: 1.5;
}

.opus-add-log-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 8px;
}

.opus-note-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 7px;
    padding: 9px 12px;
    border-top: 1px solid
        var(--background-modifier-border);
}

.opus-note-footer-left,
.opus-note-footer-right {
    display: flex;
    gap: 6px;
}

.opus-note-action-button {
    height: 29px;
    padding: 4px 10px;
    border: 1px solid
        var(--background-modifier-border);
    border-radius: 5px;
    background:
        var(--interactive-normal);
    color: var(--text-normal);
    cursor: pointer;
    font-size: 12px;
}

.opus-note-action-button:hover {
    background:
        var(--interactive-hover);
}

.opus-note-action-button.primary {
    background:
        var(--interactive-accent);
    color: var(--text-on-accent);
}

.opus-note-action-button.danger {
    margin-right: auto;
    color: var(--text-error);
    border-color: color-mix(in srgb, var(--text-error) 40%, var(--background-modifier-border));
}

.opus-note-action-button:disabled {
    opacity: 0.5;
    cursor: default;
}


/* ------------------------------------------------
 * 반응형
 * ------------------------------------------------ */

@media (max-width: 900px) {
.opus-popup-field-grid {
        grid-template-columns:
            repeat(3, minmax(0, 1fr));
    }

    .opus-field-list {
        grid-template-columns:
            repeat(2, minmax(0, 1fr));
    }
}

@media (max-width: 650px) {
    .opus-toolbar {
        align-items: stretch;
        flex-direction: column;
    }

    .opus-actions {
        width: 100%;
    }

    .opus-search {
        flex: 1 1 auto;
        width: auto;
    }

    .opus-filter-panel,
    .opus-sort-panel,
    .opus-field-panel {
        top: 77px;
        left: 0;
        right: auto;
    }

    /*
     * 아주 작은 화면에서만 제한적으로 스크롤 허용
     */
    .opus-field-panel {
        width: calc(100vw - 40px);
        max-height: 70vh;
        overflow-y: auto;
    }

    .opus-field-list {
        grid-template-columns: 1fr;
    }

    .opus-popup-field-grid {
        grid-template-columns:
            repeat(2, minmax(0, 1fr));
    }
}

@media (max-width: 430px) {
    .opus-popup-field-grid {
        grid-template-columns: 1fr;
    }
}

/* Responsive action groups follow the pane/popup, not the monitor size. */
.opus-dashboard { container: snm-dashboard / inline-size; min-width: 0; }
.opus-dashboard .opus-toolbar { display: flex; flex-direction: column; align-items: stretch; gap: 10px; width: 100%; }
.opus-title-area { flex-wrap: wrap; justify-content: flex-start; min-width: 0; }
.opus-dashboard .opus-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 8px; min-width: 0; width: 100%; }
.opus-actions > button, .opus-actions > input { margin: 0; }
.opus-actions .opus-search { flex: 0 1 300px; width: 300px; min-width: 160px; }
.opus-actions > .opus-small-button, .opus-actions > .opus-table-tools { flex: 0 0 auto; }
.opus-table-tools { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; }
.opus-table-tools > .opus-icon-button { background: var(--interactive-normal); border-color: var(--background-modifier-border); box-shadow: var(--input-shadow); }
.opus-table-tools > .opus-icon-button:is(:hover, .active) { background: var(--background-modifier-hover); color: var(--interactive-accent); }
.opus-toolbar .opus-popup-panel { top: calc(100% + 6px); left: 0; right: auto; max-width: 100%; }
.opus-view-tabs { flex-wrap: wrap; max-width: 100%; }
.opus-meeting-overview-toolbar { display: flex; flex-wrap: wrap; justify-content: flex-start; }
.opus-meeting-overview-toolbar input[type="search"] { min-width: 0; width: 100%; }
.opus-meeting-overview-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: 0; min-width: 0; }
.opus-meeting-overview-actions > button { flex: 0 0 auto; margin: 0; white-space: nowrap; }
.opus-todo-board-toolbar { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 12px; }
.opus-todo-board-filters, .opus-todo-board-actions { min-width: 0; }
.opus-todo-board-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 10px 16px; width: 100%; }
.opus-todo-manage-actions, .opus-todo-create-group, .opus-todo-view-options { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.opus-todo-board-actions button { flex: 0 0 auto; width: auto; margin: 0; min-height: 32px; white-space: nowrap; }
.opus-todo-manage-actions .snm-todo-sort-control > select { width: 200px; }
.opus-todo-view-options { flex-wrap: nowrap; margin-left: auto; }
.opus-todo-view-options .opus-todo-group-toggle { margin: 0; }
.opus-todo-view-options .opus-todo-group-toggle:has(input:disabled) { opacity: .55; }
.opus-todo-view-select { width: 100px; min-height: 32px; }
.opus-todo-board-filters { display: grid; grid-template-columns: minmax(160px, 1fr) 100px minmax(600px, 660px); gap: 8px; align-items: center; }
.opus-todo-board-filters > * { min-width: 0; max-width: 100%; }
.opus-todo-search { flex: 1 1 220px; width: auto; min-width: 0; }
.opus-todo-board-guide { grid-column: 1 / -1; margin: 0; }
.opus-todo-date-filter { display: grid; grid-template-columns: 116px minmax(166px, 1fr) 12px minmax(166px, 1fr) 96px; align-items: center; gap: 6px; width: 100%; max-width: 100%; }
.opus-todo-date-filter > select, .opus-todo-date-filter > button { width: 100%; margin: 0; padding-inline: 6px; }
.opus-todo-date-clear { white-space: nowrap; }
.opus-todo-date-filter input { width: 100%; min-width: 130px; }
.opus-todo-date-filter > .snm-now-field { width: 100%; min-width: 166px; }
.opus-todo-date-filter .snm-now-field > input { min-width: 130px; }
.opus-todo-date-separator { text-align: center; }
.opus-table .snm-now-field { min-width: 166px; width: 100%; }
.opus-table .snm-now-field > .opus-inline-date { flex: 1 1 130px; min-width: 130px; width: 130px; }
.opus-note-header, .opus-note-toolbar, .opus-note-footer, .opus-todo-create-actions, .opus-ticket-todo-detail-actions { flex-wrap: wrap; gap: 8px; flex-shrink: 0; }
.opus-note-title { min-width: 0; overflow-wrap: anywhere; }
.opus-note-close { flex-shrink: 0; }
.opus-todo-create-body, .opus-jira-memo-body { overflow-y: auto; min-height: 0; }
.opus-jira-export-body { grid-template-columns: minmax(0, 1fr) minmax(0, .75fr) minmax(0, 1.65fr); overflow: auto; }
.opus-jira-export-body > * { min-width: 0; }
.opus-ticket-todo-layout { grid-template-columns: minmax(230px, .7fr) minmax(0, 1.3fr); max-height: 76vh; }
.opus-jira-export-preview-actions { flex-wrap: wrap; }

@container snm-dashboard (max-width: 1000px) {
    .opus-todo-board-filters { grid-template-columns: minmax(0, 1fr) 100px; }
    .opus-todo-date-filter { grid-column: 1 / -1; }
}
@container snm-dashboard (max-width: 680px) {
    .opus-todo-date-filter { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .opus-todo-date-filter > select { grid-column: 1 / -1; }
    .opus-todo-date-filter > .opus-todo-date-clear { grid-column: 2; }
    .opus-todo-date-separator { display: none; }
    .opus-meeting-overview-card-link { grid-template-columns: minmax(0, 1fr); gap: 6px; }
}
@container snm-dashboard (max-width: 1100px) {
    .opus-popup-panel { min-width: 0; max-width: 100%; }
    .opus-field-list { grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); }
}
@container snm-dashboard (max-width: 560px) {
    .opus-dashboard .opus-actions { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .opus-actions > .opus-small-button { grid-column: 1; grid-row: 1; justify-self: start; }
    .opus-actions > .opus-table-tools { grid-column: 2; grid-row: 1; }
    .opus-actions > .opus-search { grid-column: 1 / -1; grid-row: 2; width: 100%; min-width: 0; }
    .opus-todo-manage-actions { display: grid; grid-template-columns: auto minmax(0, 1fr); width: 100%; }
    .opus-todo-manage-actions .snm-todo-sort-control { grid-column: 2; grid-row: 1; }
    .opus-todo-manage-actions .snm-todo-sort-control > select { width: 100%; }
    .opus-todo-inactive-toggle { grid-column: 1 / -1; }
    .opus-todo-create-group, .opus-todo-view-options { width: 100%; }
    .opus-todo-create-group { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .opus-todo-create-group > button { width: 100%; }
    .opus-todo-view-options { justify-content: flex-end; }
    .opus-meeting-overview-toolbar { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
    .opus-meeting-overview-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
    .opus-meeting-overview-actions { grid-column: 1 / -1; }
    .opus-title, .opus-summary { white-space: normal; }
    .opus-meeting-overview-card { grid-template-columns: minmax(0, 1fr); }
}
@container snm-dashboard (max-width: 400px) {
    .opus-todo-date-filter { grid-template-columns: minmax(0, 1fr); }
    .opus-todo-date-filter > .opus-todo-date-clear { grid-column: 1; }
}
@container snm-popup (max-width: 1150px) {
    .opus-jira-export-body { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-auto-rows: max-content; align-content: start; overflow-y: auto; }
    .opus-jira-export-body > :last-child { grid-column: 1 / -1; min-height: 320px; }
    .opus-jira-export-task-list, .opus-jira-export-fields { max-height: 260px; }
    .opus-jira-export-preview { min-height: 280px; max-height: none; }
}
@container snm-popup (max-width: 680px) {
    .opus-jira-export-body { grid-template-columns: minmax(0, 1fr); grid-auto-rows: max-content; align-content: start; }
    .opus-jira-export-body > :last-child { grid-column: auto; }
    .opus-jira-export-panel { overflow: visible; }
    .opus-jira-export-modal > :last-child { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .opus-jira-export-modal > :last-child > :not(button) { grid-column: 1 / -1; }
    .opus-jira-export-modal > :last-child > button { width: 100%; min-width: 0; margin: 0; height: auto; min-height: 34px; white-space: normal; }
    .opus-note-toolbar { align-items: stretch; }
    .opus-note-view-options { flex-wrap: wrap; }
}
`;

container.appendChild(style);


// ================================================================
// 12. 화면 레이아웃
// ================================================================

const viewTabs = dashboardElement(
    "div",
    "",
    { container }
);

viewTabs.classList.add("opus-view-tabs");

const tableViewButton = dashboardElement(
    "button",
    "📋 업무 목록",
    { container: viewTabs }
);

tableViewButton.classList.add("opus-view-tab");

const todoViewButton = dashboardElement(
    "button",
    "✅ To-Do 보드",
    { container: viewTabs }
);

todoViewButton.classList.add("opus-view-tab");

const meetingViewButton = dashboardElement("button", "🗓️ 회의록", { container: viewTabs });
meetingViewButton.classList.add("opus-view-tab");
const aiWikiViewButton = dashboardElement("button", "📚 AI Wiki", { container: viewTabs });
aiWikiViewButton.classList.add("opus-view-tab");
aiWikiViewButton.setAttribute("data-snm-ai-wiki", "dashboard");
const syncAiWikiButton = () => { aiWikiViewButton.hidden = dashboardActivityPlugin()?.settings?.aiWikiEnabled !== true; };
syncAiWikiButton();
aiWikiViewButton.addEventListener("click", () => dashboardActivityPlugin()?.openAiWiki?.());

const toolbar = dashboardElement(
    "div",
    "",
    { container }
);

toolbar.classList.add("opus-toolbar");

const titleArea = dashboardElement(
    "div",
    "",
    { container: toolbar }
);

titleArea.classList.add(
    "opus-title-area"
);

const title = dashboardElement(
    "h3",
    "📋 전체 업무 현황",
    { container: titleArea }
);

title.classList.add("opus-title");

const summary = dashboardElement(
    "span",
    "",
    { container: titleArea }
);

summary.classList.add("opus-summary");

const actions = dashboardElement(
    "div",
    "",
    { container: toolbar }
);

actions.classList.add("opus-actions");

const statusRefreshButton = dashboardElement(
    "button",
    "↻ 상태 전체 갱신",
    { container: actions }
);

statusRefreshButton.classList.add(
    "opus-small-button"
);

statusRefreshButton.title =
    "ServiceNow에서 모든 CR/SR/INC 원본 노트의 상태를 갱신";

const searchInput = dashboardElement(
    "input",
    "",
    {
        container: actions,
        placeholder: "🔍 전체 검색..."
    }
);

searchInput.classList.add(
    "opus-search"
);

searchInput.value = searchKeyword;
const ticketActivityToolbar = dashboardElement("div", "", { container });
ticketActivityToolbar.classList.add("opus-ticket-activity-toolbar");
const dashboardGroup = dashboardActivityPlugin()?.ticketGroupFilter?.(ticketActivityToolbar, settings.ticketGroup, value => {
    settings.ticketGroup = value;
    saveSettings();
    renderAll();
});
settings.ticketGroup = dashboardGroup?.value || "";
const ticketActivitySelect = document.createElement("select");
ticketActivitySelect.setAttribute("aria-label", "업무 범위");
for (const [value, label] of [["active", "활성 업무"], ["all", "전체 · 보관/휴면 포함"], ["archived", "보관 이력"], ["dormant", "휴면 업무"]]) {
    const option = document.createElement("option"); option.value = value; option.textContent = label; ticketActivitySelect.appendChild(option);
}
ticketActivitySelect.value = settings.ticketScope || "active";
const ticketActivityConfigure = document.createElement("button");
ticketActivityConfigure.textContent = "활성·휴면·보관 전역 설정";
ticketActivityConfigure.title = "이 Vault의 모든 티켓에 같은 기준을 적용합니다.";
ticketActivityConfigure.addEventListener("click", () => dashboardActivityPlugin()?.openTicketLifecycleSettings?.());
const ticketActivitySummary = document.createElement("span");
ticketActivitySummary.className = "opus-ticket-activity-summary";
ticketActivitySummary.title = "정확한 티켓 번호 검색은 범위·표 필터와 무관하게 해당 티켓과 연관 이력을 찾습니다. 검색만으로 활성화되지 않으며 원본 노트를 직접 열면 활성화됩니다. 보관 범위를 선택해도 표의 기존 필터는 적용됩니다.";
ticketActivityToolbar.append(ticketActivitySelect, ticketActivityConfigure, ticketActivitySummary);
function renderTicketActivitySummary() {
    const counts = { active: 0, archived: 0, dormant: 0 };
    pages.forEach(item => { if (inTicketGroup(item.page.id)) counts[ticketActivityInfo(item).kind] += 1; });
    ticketActivitySummary.textContent = `활성 ${counts.active} · 보관 ${counts.archived} · 휴면 ${counts.dormant} · 번호 직접 검색은 전체 이력 포함`;
}
ticketActivitySelect.addEventListener("change", async () => {
    settings.ticketScope = ticketActivitySelect.value;
    saveSettings(); ticketActivitySelect.disabled = true;
    try { await ensureVisibleTicketDetails(); await refreshAllTodoItems(); renderAll(); }
    catch (error) { dashboardNotice(`업무 이력 읽기 실패: ${error.message || error}`); }
    finally { ticketActivitySelect.disabled = false; }
});

const tableTools = dashboardElement("div", "", { container: actions });
tableTools.classList.add("opus-table-tools");

const sortButton = dashboardElement(
    "button",
    "⇅",
    { container: tableTools }
);

sortButton.classList.add(
    "opus-icon-button"
);

sortButton.title = "정렬";

const filterButton = dashboardElement(
    "button",
    "☷",
    { container: tableTools }
);

filterButton.classList.add(
    "opus-icon-button"
);

filterButton.title = "필터";

const fieldButton = dashboardElement(
    "button",
    "▦",
    { container: tableTools }
);

fieldButton.classList.add(
    "opus-icon-button"
);

fieldButton.title =
    "표시 필드 및 크기 설정";

const sortMenu = dashboardElement(
    "div",
    "",
    { container: toolbar }
);

sortMenu.classList.add(
    "opus-popup-panel",
    "opus-sort-panel"
);

sortMenu.style.display = "none";

const filterMenu = dashboardElement(
    "div",
    "",
    { container: toolbar }
);

filterMenu.classList.add(
    "opus-popup-panel",
    "opus-filter-panel"
);

filterMenu.style.display = "none";

const fieldMenu = dashboardElement(
    "div",
    "",
    { container: toolbar }
);

fieldMenu.classList.add(
    "opus-popup-panel",
    "opus-field-panel"
);

fieldMenu.style.display = "none";

const controlBar = dashboardElement(
    "div",
    "",
    { container }
);

controlBar.classList.add(
    "opus-control-bar"
);

const tableArea = dashboardElement(
    "div",
    "",
    { container }
);

const todoBoardArea = dashboardElement(
    "div",
    "",
    { container }
);

todoBoardArea.classList.add(
    "opus-todo-board-area"
);

const meetingArea = dashboardElement("div", "", { container });
meetingArea.classList.add("opus-meeting-overview-area");


// ================================================================
// 13. 링크 렌더링
// ================================================================

function createInternalLink(
    path,
    displayName
) {
    return `
        <a
            class="internal-link"
            href="${escapeAttribute(path)}"
            data-href="${escapeAttribute(path)}"
        >${escapeHtml(displayName)}</a>
    `;
}

function createInternalIconLink(
    path,
    displayName,
    icon = "📄"
) {
    const safePath =
        escapeAttribute(path);

    const safeName =
        escapeAttribute(displayName);

    return `
        <a
            class="internal-link opus-internal-document-link"
            href="${safePath}"
            data-href="${safePath}"
            title="${safeName}"
            aria-label="${safeName}"
        >${icon}</a>
    `;
}

function createExternalLink(
    url,
    title
) {
    if (isEmpty(url)) {
        return "";
    }

    const cleanUrl =
        String(url).trim();

    if (!isExternalUrl(cleanUrl)) {
        return escapeHtml(cleanUrl);
    }

    return `
        <a
            class="external-link opus-external-link"
            href="${escapeAttribute(cleanUrl)}"
            target="_blank"
            rel="noopener noreferrer"
            title="${escapeAttribute(title)}"
            aria-label="${escapeAttribute(title)}"
        >🔗</a>
    `;
}


// ================================================================
// 14. 내부 링크 파싱
// ================================================================

function parseWikiLink(value) {
    if (typeof value !== "string") {
        return null;
    }

    const match = value
        .trim()
        .match(
            /^\[\[([^|\]]+)(?:\|([^\]]+))?]]$/
        );

    if (!match) {
        return null;
    }

    const path = match[1].trim();

    const displayName =
        match[2]?.trim()
        || getFileName(path);

    return {
        path,
        displayName
    };
}


// ================================================================
// 15. 일반 값 포맷팅
// ================================================================

function formatValue(value) {
    if (isEmpty(value)) {
        return "";
    }

    if (Array.isArray(value)) {
        return value
            .map(formatValue)
            .filter(Boolean)
            .join("<br>");
    }

    if (
        typeof value === "object"
        && value.path
    ) {
        return createInternalLink(
            value.path,
            value.display
            || getFileName(value.path)
        );
    }

    if (typeof value === "string") {
        if (isExternalUrl(value)) {
            return createExternalLink(
                value,
                "외부 링크 열기"
            );
        }

        const wikiLink =
            parseWikiLink(value);

        if (wikiLink) {
            return createInternalLink(
                wikiLink.path,
                wikiLink.displayName
            );
        }
    }

    return escapeHtml(value);
}


// ================================================================
// 16. 문서 아이콘 포맷팅
// ================================================================

function formatDocumentIcon(
    value,
    defaultTitle
) {
    if (isEmpty(value)) {
        return "";
    }

    const values =
        Array.isArray(value)
            ? value
            : [value];

    const icons = values
        .map(item => {
            if (isEmpty(item)) {
                return "";
            }

            /*
             * Dataview Link 객체
             */
            if (
                typeof item === "object"
                && item.path
            ) {
                const displayName =
                    item.display
                    || getFileName(item.path)
                    || defaultTitle;

                return createInternalIconLink(
                    item.path,
                    displayName
                );
            }

            if (typeof item === "string") {
                const clean =
                    item.trim();

                /*
                 * 외부 URL이면 외부 링크 아이콘
                 */
                if (isExternalUrl(clean)) {
                    return createExternalLink(
                        clean,
                        defaultTitle
                    );
                }

                /*
                 * [[노트]]
                 * [[노트|표시명]]
                 */
                const wikiLink =
                    parseWikiLink(clean);

                if (wikiLink) {
                    return createInternalIconLink(
                        wikiLink.path,
                        wikiLink.displayName
                    );
                }

                /*
                 * Dataview가 간혹 내부 링크 값을
                 * 일반 경로 문자열로 넘기는 경우를 보완
                 */
                const target =
                    app.metadataCache
                        .getFirstLinkpathDest(
                            clean,
                            dv.current()?.file
                                ?.path ?? ""
                        );

                if (target?.path) {
                    return createInternalIconLink(
                        target.path,
                        getFileName(
                            target.path
                        )
                    );
                }

                /*
                 * 실제 링크가 아닌 일반 문자열은
                 * 텍스트로 유지
                 */
                return escapeHtml(clean);
            }

            return escapeHtml(item);
        })
        .filter(Boolean);

    if (icons.length === 0) {
        return "";
    }

    return `
        <span class="opus-document-links">
            ${icons.join("")}
        </span>
    `;
}


// ================================================================
// 17. 셀 포맷팅
// ================================================================

function formatCell(
    column,
    item,
    rowIndex
) {
    const page = item.page;
    const value =
        column.value(page, item);

    switch (column.type) {
        case "file":
            return createInternalIconLink(
                page.file.path,
                page.file.name,
                "🔗"
            );

        case "latestWorkLog": {
            const log = item?.latestWorkLog;
            if (!log || (!log.text && !log.dateTime)) {
                return "";
            }
            const dateStr = log.dateTime ? `<span class="opus-latest-worklog-date">${escapeHtml(log.dateTime)}</span>` : "";
            const textStr = log.text ? `<span class="opus-latest-worklog-text">${escapeHtml(log.text)}</span>` : "";
            return `
                <div class="opus-latest-worklog-cell" title="${escapeAttribute(log.raw || log.text || '')}">
                    ${dateStr}
                    ${textStr}
                </div>
            `;
        }

        case "todoSummary": {
            const counts = activeTodoStatuses().filter(state => state.key !== "done")
                .map(state => ({ ...state, count: item.todos.filter(todo => todo.status === state.key).length }));
            const active = counts.reduce((sum, state) => sum + state.count, 0);
            return `
                <div class="opus-todo-summary-cell ${active ? "" : "empty"}">
                    <span class="opus-todo-summary-counts" title="${escapeAttribute(counts.map(state => `${state.label} ${state.count}개`).join(" · "))}">
                        ${counts.map(state => `<span>${escapeHtml(state.icon)} ${state.count}</span>`).join("")}
                    </span>
                    <button
                        type="button"
                        class="opus-todo-summary-list"
                        data-todo-list-ticket-id="${escapeAttribute(page.id || page.file.name)}"
                        title="${escapeAttribute(`${page.id || page.file.name} To-Do 목록 보기`)}"
                        aria-label="${escapeAttribute(`${page.id || page.file.name} To-Do 목록 보기`)}"
                    >☷</button>
                    <button
                        type="button"
                        class="opus-todo-summary-add"
                        data-todo-ticket-id="${escapeAttribute(page.id || page.file.name)}"
                        title="${escapeAttribute(`${page.id || page.file.name} To-Do 추가`)}"
                        aria-label="${escapeAttribute(`${page.id || page.file.name} To-Do 추가`)}"
                    >＋</button>
                </div>
            `;
        }

        case "cr": {
            const hasWorkLog =
                item.workLogs.length > 0;
            const activity = ticketActivityInfo(item);

            return `
                <div class="opus-cr-cell">
                    <span class="opus-cr-value">
                        ${formatValue(value)}
                    </span>
                    ${activity.kind !== "active" ? `<span class="opus-ticket-activity-tag" title="${escapeAttribute(activity.reason)}">${escapeHtml(activity.label)}</span>` : ""}

                    <button
                        class="
                            opus-work-log-button
                            ${hasWorkLog ? "" : "empty"}
                        "
                        data-work-log-index="${rowIndex}"
                        title="${
                            hasWorkLog
                                ? "작업 일지 보기"
                                : "작업 일지 추가"
                        }"
                    >📝</button>
                    <button
                        class="opus-work-log-button opus-meeting-button"
                        data-meeting-index="${rowIndex}"
                        title="회의록 목록 보기 및 등록"
                        aria-label="${escapeAttribute(`${page.id || page.file.name} 회의록 목록 보기 및 등록`)}"
                    >🗓️</button>
                </div>
            `;
        }

        case "editablePriority": {
            const current = String(value ?? "");
            const options = ["", "Critical", "High", "Medium", "Low"];

            return `
                <select
                    class="opus-inline-priority"
                    data-inline-priority-index="${rowIndex}"
                    title="Obsidian priority 속성을 바로 수정"
                >
                    ${options.map(option => `
                        <option
                            value="${option}"
                            ${current.toLowerCase() === option.toLowerCase() ? "selected" : ""}
                        >${option || "미지정"}</option>
                    `).join("")}
                </select>
            `;
        }

        case "external":
            return createExternalLink(
                value,
                column.linkTitle
            );

        case "documentIcon":
            return formatDocumentIcon(
                value,
                column.linkTitle
            );

        case "smartLink":
            if (
                typeof value === "object"
                && value?.path
            ) {
                return formatDocumentIcon(
                    value,
                    column.linkTitle
                );
            }

            if (
                typeof value === "string"
                && (
                    isExternalUrl(value)
                    || parseWikiLink(value)
                )
            ) {
                return formatDocumentIcon(
                    value,
                    column.linkTitle
                );
            }

            return formatValue(value);

        case "date":
            if (
                column.key === "scheduledDate"
                || column.key === "lastChecked"
                || column.key === "releaseDate"
            ) {
                const input = `
                    <input
                        class="opus-inline-date"
                        type="date"
                        value="${escapeAttribute(normalizeDate(value))}"
                        data-inline-date-index="${rowIndex}"
                        data-inline-date-field="${ticketDateProperties[column.key]}"
                        title="날짜를 바로 수정"
                    >
                `;
                if (column.key !== "lastChecked") return input;
                return `
                    <div class="opus-last-checked-control">
                        ${input}
                        <button
                            class="opus-last-checked-today"
                            data-last-checked-today-index="${rowIndex}"
                            title="마지막확인을 오늘 날짜로 저장"
                            aria-label="마지막확인을 오늘 날짜로 저장"
                        >✓</button>
                    </div>
                `;
            }
            return escapeHtml(
                normalizeDate(value)
            );

        case "dateTime":
            return escapeHtml(
                normalizeDateTime(value)
            );

        case "text":
        default:
            return formatValue(value);
    }
}


// ================================================================
// 18. 검색 및 필터
// ================================================================

function getUniqueValues(column) {
    return [
        ...new Set(
            pages
                .map(item =>
                    normalizeValue(
                        column.value(
                            item.page,
                            item
                        )
                    )
                )
                .filter(Boolean)
        )
    ].sort((left, right) =>
        left.localeCompare(
            right,
            "ko",
            {
                numeric: true,
                sensitivity: "base"
            }
        )
    );
}

function matchesGlobalSearch(item) {
    const query = searchKeyword
        .trim()
        .toLowerCase();

    if (!query) {
        return true;
    }

    const pageText = columns
        .map(column =>
            normalizeValue(
                column.value(item.page, item)
            )
        )
        .join(" ")
        .toLowerCase();

    const workLogText =
        item.workLogs
            .map(normalizeValue)
            .join(" ")
            .toLowerCase();

    const activityIndex = dashboardActivityPlugin()?.getTicketActivitySearchText?.(String(item.page.id || item.page.file.name)) || "";
    return `${pageText} ${workLogText} ${activityIndex}`
        .includes(query);
}

function matchesFilter(
    item,
    filter
) {
    const column =
        columnMap.get(
            filter.columnKey
        );

    if (!column) {
        return true;
    }

    const rawValue =
        column.value(item.page, item);

    const normalizedValue =
        normalizeValue(rawValue);

    const filterValues = Array.isArray(filter.value)
        ? filter.value.map(value => String(value)).filter(Boolean)
        : String(filter.value ?? "").split("\u001f").filter(Boolean);
    const filterValue = filterValues[0] ?? "";

    switch (filter.operator) {
        case "contains":
            return (
                !filterValue
                || normalizedValue
                    .toLowerCase()
                    .includes(
                        filterValue.toLowerCase()
                    )
            );

        case "notContains":
            return (
                !filterValue
                || !normalizedValue
                    .toLowerCase()
                    .includes(
                        filterValue.toLowerCase()
                    )
            );

        case "equals":
            if (!filterValues.length) {
                return true;
            }

            if (
                column.filterType
                === "date"
            ) {
                return (
                    normalizeDate(rawValue)
                    === filterValue
                );
            }

            return column.filterType === "select"
                ? filterValues.includes(normalizedValue)
                : normalizedValue === filterValue;

        case "notEquals":
            return !filterValues.length || !filterValues.includes(normalizedValue);

        case "before":
            return (
                !filterValue
                || (
                    Boolean(
                        normalizeDate(rawValue)
                    )
                    && normalizeDate(rawValue)
                        < filterValue
                )
            );

        case "after":
            return (
                !filterValue
                || (
                    Boolean(
                        normalizeDate(rawValue)
                    )
                    && normalizeDate(rawValue)
                        > filterValue
                )
            );

        case "empty":
            return isEmpty(rawValue);

        case "notEmpty":
            return !isEmpty(rawValue);

        default:
            return true;
    }
}


// ================================================================
// 19. 정렬
// ================================================================

function getSortValue(
    item,
    column
) {
    const rawValue =
        column.value(item.page, item);

    if (isEmpty(rawValue)) {
        return null;
    }

    switch (column.sortType) {
        case "date": {
            const value =
                normalizeDate(rawValue);

            const time =
                Date.parse(
                    `${value}T00:00:00`
                );

            return Number.isNaN(time)
                ? value
                : time;
        }

        case "dateTime": {
            if (
                typeof rawValue?.toMillis
                    === "function"
            ) {
                return rawValue.toMillis();
            }

            if (
                rawValue instanceof Date
            ) {
                return rawValue.getTime();
            }

            const time =
                Date.parse(
                    String(rawValue)
                );

            return Number.isNaN(time)
                ? normalizeDateTime(
                    rawValue
                )
                : time;
        }

        case "presence":
            return isEmpty(rawValue)
                ? 0
                : 1;

        case "priority": {
            const ranks = {
                critical: 1,
                high: 2,
                medium: 3,
                moderate: 3,
                low: 4
            };
            const normalized = String(rawValue).trim().toLowerCase();
            const named = Object.entries(ranks).find(([name]) => normalized.includes(name));
            if (named) return named[1];
            const numeric = normalized.match(/^([1-4])(?:\D|$)/)?.[1];
            return numeric ? Number(numeric) : null;
        }

        case "text":
        default:
            return normalizeValue(
                rawValue
            );
    }
}

function compareSortValues(
    left,
    right,
    direction
) {
    const leftEmpty =
        left == null || left === "";

    const rightEmpty =
        right == null || right === "";

    if (leftEmpty && rightEmpty) {
        return 0;
    }

    if (leftEmpty) {
        return 1;
    }

    if (rightEmpty) {
        return -1;
    }

    let result;

    if (
        typeof left === "number"
        && typeof right === "number"
    ) {
        result = left - right;
    } else {
        result = String(left).localeCompare(
            String(right),
            "ko",
            {
                numeric: true,
                sensitivity: "base"
            }
        );
    }

    return direction === "desc"
        ? result * -1
        : result;
}

function sortItems(items) {
    if (activeSorts.length === 0) {
        return [...items].sort(
            (left, right) =>
                String(
                    left.page.id ?? ""
                ).localeCompare(
                    String(
                        right.page.id ?? ""
                    ),
                    "ko",
                    {
                        numeric: true,
                        sensitivity: "base"
                    }
                )
        );
    }

    return [...items].sort(
        (left, right) => {
            for (
                const rule
                of activeSorts
            ) {
                const column =
                    columnMap.get(
                        rule.columnKey
                    );

                if (!column) {
                    continue;
                }

                const result =
                    compareSortValues(
                        getSortValue(
                            left,
                            column
                        ),
                        getSortValue(
                            right,
                            column
                        ),
                        rule.direction
                    );

                if (result !== 0) {
                    return result;
                }
            }

            return String(
                left.page.id ?? ""
            ).localeCompare(
                String(
                    right.page.id ?? ""
                ),
                "ko",
                {
                    numeric: true,
                    sensitivity: "base"
                }
            );
        }
    );
}


// ================================================================
// 20. 필터 메뉴
// ================================================================

function addFilter(column) {
    const availableOperators =
        operators[column.filterType]
        ?? operators.text;

    activeFilters.push({
        id: createControlId("filter"),
        columnKey: column.key,
        operator:
            availableOperators[0].value,
        value: ""
    });

    filterMenuOpen = false;

    saveActiveFilters();

    renderAll();
}

function removeFilter(id) {
    const index =
        activeFilters.findIndex(
            filter => filter.id === id
        );

    if (index >= 0) {
        activeFilters.splice(index, 1);
        saveActiveFilters();
    }

    renderAll();
}

function renderFilterMenu() {
    filterMenu.innerHTML = "";

    const title =
        document.createElement("div");

    title.className =
        "opus-popup-title";

    title.textContent =
        "필터할 필드 선택";

    filterMenu.appendChild(title);

    const grid =
        document.createElement("div");

    grid.className =
        "opus-popup-field-grid";

    filterMenu.appendChild(grid);

    for (const column of columns) {
        const activeCount = activeFilters.filter(filter => filter.columnKey === column.key).length;

        const button =
            document.createElement(
                "button"
            );

        button.className = [
            "opus-popup-field",
            activeCount
                ? "has-filter"
                : ""
        ]
            .filter(Boolean)
            .join(" ");

        button.textContent = `${column.label}${activeCount ? ` · ${activeCount}` : ""}`;

        button.addEventListener(
            "click",
            event => {
                event.stopPropagation();
                addFilter(column);
            }
        );

        grid.appendChild(button);
    }

    const displayToggle = document.createElement("label");
    displayToggle.className = "opus-filter-display-toggle";
    const displayCheckbox = document.createElement("input");
    displayCheckbox.type = "checkbox";
    displayCheckbox.checked = settings.showAppliedFilters !== false;
    const displayText = document.createElement("span");
    displayText.textContent = "적용된 필터 조건을 표 위에 표시";
    displayToggle.append(displayCheckbox, displayText);
    displayCheckbox.addEventListener("change", event => {
        event.stopPropagation();
        settings.showAppliedFilters = displayCheckbox.checked;
        saveSettings();
        renderAll();
    });
    filterMenu.appendChild(displayToggle);
}


// ================================================================
// 21. 정렬 메뉴
// ================================================================

function addSort(column) {
    activeSorts.push({
        id: createControlId("sort"),
        columnKey: column.key,
        direction: "asc"
    });

    sortMenuOpen = false;

    saveActiveSorts();

    renderAll();
}

function removeSort(id) {
    const index =
        activeSorts.findIndex(
            rule => rule.id === id
        );

    if (index >= 0) {
        activeSorts.splice(index, 1);
        saveActiveSorts();
    }

    renderAll();
}

function renderSortMenu() {
    sortMenu.innerHTML = "";

    const title =
        document.createElement("div");

    title.className =
        "opus-popup-title";

    title.textContent =
        "정렬할 필드 선택";

    sortMenu.appendChild(title);

    const grid =
        document.createElement("div");

    grid.className =
        "opus-popup-field-grid";

    sortMenu.appendChild(grid);

    for (const column of columns) {
        const alreadyActive =
            activeSorts.some(
                rule =>
                    rule.columnKey
                    === column.key
            );

        const button =
            document.createElement(
                "button"
            );

        button.className = [
            "opus-popup-field",
            alreadyActive
                ? "disabled"
                : ""
        ]
            .filter(Boolean)
            .join(" ");

        button.textContent =
            column.label;

        button.disabled =
            alreadyActive;

        button.addEventListener(
            "click",
            event => {
                event.stopPropagation();
                addSort(column);
            }
        );

        grid.appendChild(button);
    }

    const displayToggle = document.createElement("label");
    displayToggle.className = "opus-filter-display-toggle";
    const displayCheckbox = document.createElement("input");
    displayCheckbox.type = "checkbox";
    displayCheckbox.checked = settings.showAppliedSorts !== false;
    const displayText = document.createElement("span");
    displayText.textContent = "적용된 정렬 조건을 표 위에 표시";
    displayToggle.append(displayCheckbox, displayText);
    displayCheckbox.addEventListener("change", event => {
        event.stopPropagation();
        settings.showAppliedSorts = displayCheckbox.checked;
        saveSettings();
        renderAll();
    });
    sortMenu.appendChild(displayToggle);
}


// ================================================================
// 22. 표시 필드 메뉴
// ================================================================

function renderTemporaryChecks(
    list,
    pendingVisible
) {
    const options =
        list.querySelectorAll(
            ".opus-field-option"
        );

    options.forEach(
        option => {
            const checkbox = option.querySelector('input[type="checkbox"]');
            if (checkbox) checkbox.checked = pendingVisible.has(option.dataset.columnKey);
        }
    );
}

function renderFieldMenu() {
    fieldMenu.innerHTML = "";

    const pendingVisible =
        new Set(
            settings.visibleColumns
        );

    let pendingOrder = [
        ...settings.columnOrder
    ];

    let pendingRowHeight =
        settings.rowHeight;

    let reorderMode = false;

    const header = document.createElement("div");
    header.className = "opus-field-panel-header";

    const title = document.createElement("div");
    title.className = "opus-popup-title";
    title.textContent = "표시할 필드";

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "opus-field-reorder-toggle";
    toggleBtn.textContent = "순서 변경 모드";
    toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        reorderMode = !reorderMode;
        toggleBtn.classList.toggle("active", reorderMode);
        toggleBtn.textContent = reorderMode ? "✓ 순서 변경 완료" : "순서 변경 모드";
        updateListDisplay();
    });

    header.appendChild(title);
    header.appendChild(toggleBtn);
    fieldMenu.appendChild(header);

    const list =
        document.createElement("div");

    list.className =
        "opus-field-list";

    let draggedKey = null;

    const updateListDisplay = () => {
        list.innerHTML = "";
        pendingOrder.forEach((key, index) => {
            const column = columnMap.get(key);
            if (!column) return;

            const card = document.createElement("div");
            card.className = "opus-field-option";
            card.dataset.columnKey = column.key;
            if (reorderMode) card.draggable = true;

            const handle = document.createElement("span");
            handle.className = "opus-field-drag-handle";
            handle.textContent = "⠿";
            handle.title = "드래그하여 필드 순서 변경";

            const badge = document.createElement("span");
            badge.className = "opus-field-order-badge";
            badge.textContent = String(index + 1);

            const label = document.createElement("label");
            label.className = "opus-field-label";

            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = pendingVisible.has(column.key);
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) {
                    pendingVisible.add(column.key);
                } else {
                    pendingVisible.delete(column.key);
                }
            });

            const name = document.createElement("span");
            name.className = "opus-field-name";
            name.textContent = column.label;
            name.title = column.label;

            label.appendChild(checkbox);
            label.appendChild(name);

            if (reorderMode) card.appendChild(handle);
            card.appendChild(badge);
            card.appendChild(label);

            if (reorderMode) {
                const btnContainer = document.createElement("div");
                btnContainer.className = "opus-field-order-buttons";

                const prevBtn = document.createElement("button");
                prevBtn.className = "opus-field-move-btn";
                prevBtn.textContent = "◀";
                prevBtn.title = "앞으로 이동";
                if (index === 0) prevBtn.disabled = true;
                prevBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (index > 0) {
                        const temp = pendingOrder[index - 1];
                        pendingOrder[index - 1] = pendingOrder[index];
                        pendingOrder[index] = temp;
                        updateListDisplay();
                    }
                });

                const nextBtn = document.createElement("button");
                nextBtn.className = "opus-field-move-btn";
                nextBtn.textContent = "▶";
                nextBtn.title = "뒤로 이동";
                if (index === pendingOrder.length - 1) nextBtn.disabled = true;
                nextBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (index < pendingOrder.length - 1) {
                        const temp = pendingOrder[index + 1];
                        pendingOrder[index + 1] = pendingOrder[index];
                        pendingOrder[index] = temp;
                        updateListDisplay();
                    }
                });

                btnContainer.appendChild(prevBtn);
                btnContainer.appendChild(nextBtn);
                card.appendChild(btnContainer);

                // Drag & Drop
                card.addEventListener("dragstart", (event) => {
                    draggedKey = column.key;
                    card.classList.add("dragging");
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", column.key);
                });

                card.addEventListener("dragend", () => {
                    card.classList.remove("dragging");
                    list.querySelectorAll(".drag-over").forEach(item => item.classList.remove("drag-over"));
                    draggedKey = null;
                });

                card.addEventListener("dragover", (event) => {
                    event.preventDefault();
                    if (draggedKey && draggedKey !== column.key) {
                        card.classList.add("drag-over");
                    }
                });

                card.addEventListener("dragleave", () => {
                    card.classList.remove("drag-over");
                });

                card.addEventListener("drop", (event) => {
                    event.preventDefault();
                    card.classList.remove("drag-over");
                    if (!draggedKey || draggedKey === column.key) return;

                    const fromIndex = pendingOrder.indexOf(draggedKey);
                    const toIndex = pendingOrder.indexOf(column.key);
                    if (fromIndex < 0 || toIndex < 0) return;

                    const bounds = card.getBoundingClientRect();
                    const insertAfter = (event.clientX > bounds.left + bounds.width / 2);
                    pendingOrder.splice(fromIndex, 1);
                    const newTargetIndex = pendingOrder.indexOf(column.key);
                    pendingOrder.splice(newTargetIndex + (insertAfter ? 1 : 0), 0, draggedKey);
                    updateListDisplay();
                });
            }

            list.appendChild(card);
        });
    };

    updateListDisplay();
    fieldMenu.appendChild(list);

    const rowSection =
        document.createElement("div");

    rowSection.className =
        "opus-row-height-section";

    const rowHeader =
        document.createElement("div");

    rowHeader.className =
        "opus-row-height-header";

    const rowLabel =
        document.createElement("span");

    rowLabel.textContent = "행 높이";

    const rowValue =
        document.createElement("span");

    rowValue.textContent =
        `${pendingRowHeight}px`;

    rowHeader.appendChild(rowLabel);
    rowHeader.appendChild(rowValue);

    const slider =
        document.createElement("input");

    slider.className =
        "opus-row-height-slider";

    slider.type = "range";
    slider.min = "24";
    slider.max = "50";
    slider.step = "1";
    slider.value =
        String(pendingRowHeight);

    slider.addEventListener(
        "input",
        () => {
            pendingRowHeight =
                Number(slider.value);

            rowValue.textContent =
                `${pendingRowHeight}px`;
        }
    );

    rowSection.appendChild(rowHeader);
    rowSection.appendChild(slider);

    fieldMenu.appendChild(rowSection);

    const actions =
        document.createElement("div");

    actions.className =
        "opus-field-actions";

    const left =
        document.createElement("div");

    left.className =
        "opus-field-actions-left";

    const right =
        document.createElement("div");

    right.className =
        "opus-field-actions-right";

    const selectAllButton =
        document.createElement(
            "button"
        );

    selectAllButton.className =
        "opus-small-button";

    selectAllButton.textContent =
        "전체 선택";

    selectAllButton.addEventListener(
        "click",
        event => {
            event.stopPropagation();

            pendingVisible.clear();

            for (
                const column
                of columns
            ) {
                pendingVisible.add(
                    column.key
                );
            }

            renderTemporaryChecks(
                list,
                pendingVisible
            );
        }
    );

    const resetButton =
        document.createElement(
            "button"
        );

    resetButton.className =
        "opus-small-button";

    resetButton.textContent = "초기화";

    resetButton.addEventListener(
        "click",
        event => {
            event.stopPropagation();

            const defaults =
                createDefaultSettings();

            pendingVisible.clear();

            for (
                const key
                of defaults.visibleColumns
            ) {
                pendingVisible.add(key);
            }

            pendingRowHeight =
                defaults.rowHeight;

            pendingOrder = [
                ...defaults.columnOrder
            ];

            slider.value =
                String(pendingRowHeight);

            rowValue.textContent =
                `${pendingRowHeight}px`;

            settings.columnWidths = {
                ...defaults.columnWidths
            };

            renderTemporaryChecks(
                list,
                pendingVisible
            );
        }
    );

    const cancelButton =
        document.createElement(
            "button"
        );

    cancelButton.className =
        "opus-small-button";

    cancelButton.textContent = "취소";

    cancelButton.addEventListener(
        "click",
        event => {
            event.stopPropagation();

            fieldMenuOpen = false;
            renderAll();
        }
    );

    const saveButton =
        document.createElement(
            "button"
        );

    saveButton.className =
        "opus-small-button primary";

    saveButton.textContent = "저장";

    saveButton.addEventListener(
        "click",
        event => {
            event.stopPropagation();

            if (
                pendingVisible.size === 0
            ) {
                dashboardNotice(
                    "최소 한 개의 필드는 표시해야 합니다."
                );

                return;
            }

            settings.visibleColumns =
                pendingOrder
                    .filter(
                        key =>
                            pendingVisible
                                .has(key)
                    );

            settings.columnOrder = [
                ...pendingOrder
            ];

            settings.rowHeight =
                pendingRowHeight;

            saveSettings();

            fieldMenuOpen = false;

            renderAll();
        }
    );

    left.appendChild(
        selectAllButton
    );

    left.appendChild(
        resetButton
    );

    right.appendChild(
        cancelButton
    );

    right.appendChild(
        saveButton
    );

    actions.appendChild(left);
    actions.appendChild(right);

    fieldMenu.appendChild(actions);
}


// ================================================================
// 23. 활성 필터 UI
// ================================================================

function createFilterValueControl(
    column,
    filter
) {
    if (
        column.filterType
        === "select"
    ) {
        const details = document.createElement("details");
        details.className = "opus-filter-multi-select";
        const summary = document.createElement("summary");
        const list = document.createElement("div");
        list.className = "opus-filter-multi-options";
        const selected = new Set(
            Array.isArray(filter.value)
                ? filter.value.map(String)
                : String(filter.value ?? "").split("\u001f").filter(Boolean)
        );
        const updateSummary = () => {
            summary.textContent = selected.size
                ? `${selected.size}개 선택`
                : "값 선택";
            summary.title = [...selected].join(", ");
        };
        updateSummary();
        for (const value of getUniqueValues(column)) {
            const label = document.createElement("label");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = selected.has(String(value));
            checkbox.addEventListener("change", () => {
                checkbox.checked ? selected.add(String(value)) : selected.delete(String(value));
                filter.value = [...selected];
                updateSummary();
                saveActiveFilters();
                renderTable();
            });
            label.append(checkbox, document.createTextNode(String(value)));
            list.appendChild(label);
        }
        details.append(summary, list);
        return details;
    }

    const input =
        document.createElement(
            "input"
        );

    input.type =
        column.filterType === "date"
            ? "date"
            : "text";

    input.value =
        filter.value ?? "";

    input.placeholder =
        column.filterType === "date"
            ? ""
            : "값 입력";

    input.addEventListener(
        "input",
        event => {
            filter.value =
                event.target.value;

            saveActiveFilters();
        }
    );

    input.addEventListener(
        "change",
        event => {
            filter.value =
                event.target.value;

            saveActiveFilters();
            renderTable();
        }
    );

    input.addEventListener(
        "keydown",
        event => {
            if (event.key === "Enter") {
                filter.value =
                    event.target.value;

                saveActiveFilters();
                renderTable();
            }
        }
    );

    return input;
}


// ================================================================
// 24. 활성 필터·정렬 표시
// ================================================================

function renderControlBar() {
    controlBar.innerHTML = "";

    if (settings.showAppliedFilters !== false) {
    for (
        const filter
        of activeFilters
    ) {
        const column =
            columnMap.get(
                filter.columnKey
            );

        if (!column) {
            continue;
        }

        const chip =
            document.createElement(
                "div"
            );

        chip.className =
            "opus-control-chip opus-filter-chip";

        const label =
            document.createElement(
                "span"
            );

        label.className =
            "opus-control-chip-label";

        label.textContent =
            column.label;

        chip.appendChild(label);

        const operatorSelect =
            document.createElement(
                "select"
            );

        const availableOperators =
            operators[column.filterType]
            ?? operators.text;

        for (
            const operator
            of availableOperators
        ) {
            const option =
                document.createElement(
                    "option"
                );

            option.value =
                operator.value;

            option.textContent =
                operator.label;

            option.selected =
                operator.value
                === filter.operator;

            operatorSelect.appendChild(
                option
            );
        }

        operatorSelect.addEventListener(
            "change",
            event => {
                filter.operator =
                    event.target.value;

                if (
                    filter.operator
                        === "empty"
                    || filter.operator
                        === "notEmpty"
                ) {
                    filter.value = "";
                }

                saveActiveFilters();
                renderAll();
            }
        );

        chip.appendChild(
            operatorSelect
        );

        if (
            ![
                "empty",
                "notEmpty"
            ].includes(
                filter.operator
            )
        ) {
            chip.appendChild(
                createFilterValueControl(
                    column,
                    filter
                )
            );
        }

        const remove =
            document.createElement(
                "button"
            );

        remove.className =
            "opus-control-remove";

        remove.textContent = "×";
        remove.title = "필터 제거";

        remove.addEventListener(
            "click",
            () => removeFilter(
                filter.id
            )
        );

        chip.appendChild(remove);
        controlBar.appendChild(chip);
    }
    }

    if (settings.showAppliedSorts !== false) {
    activeSorts.forEach(
        (rule, index) => {
            const column =
                columnMap.get(
                    rule.columnKey
                );

            if (!column) {
                return;
            }

            const chip =
                document.createElement(
                    "div"
                );

            chip.className =
                "opus-control-chip opus-sort-chip";

            const label =
                document.createElement(
                    "span"
                );

            label.className =
                "opus-control-chip-label";

            label.textContent =
                activeSorts.length > 1
                    ? `${index + 1}. ${column.label}`
                    : column.label;

            chip.appendChild(label);

            const direction =
                document.createElement(
                    "select"
                );

            const asc =
                document.createElement(
                    "option"
                );

            asc.value = "asc";
            asc.textContent =
                "↑ 오름차순";

            asc.selected =
                rule.direction === "asc";

            const desc =
                document.createElement(
                    "option"
                );

            desc.value = "desc";
            desc.textContent =
                "↓ 내림차순";

            desc.selected =
                rule.direction === "desc";

            direction.appendChild(asc);
            direction.appendChild(desc);

            direction.addEventListener(
                "change",
                event => {
                    rule.direction =
                        event.target.value;

                    saveActiveSorts();
                    renderAll();
                }
            );

            chip.appendChild(direction);

            const remove =
                document.createElement(
                    "button"
                );

            remove.className =
                "opus-control-remove";

            remove.textContent = "×";
            remove.title = "정렬 제거";

            remove.addEventListener(
                "click",
                () => removeSort(
                    rule.id
                )
            );

            chip.appendChild(remove);
            controlBar.appendChild(chip);
        }
    );
    }
}

// ================================================================
// 25. 작업 일지 팝업
// ================================================================

function cleanWorkLogPlainText(value) {
    return String(value ?? "")
        .replace(
            /\*\*([^*]+)\*\*/g,
            "$1"
        )
        .replace(
            /__([^_]+)__/g,
            "$1"
        )
        .replace(
            /`([^`]+)`/g,
            "$1"
        );
}

function renderWorkLogContent(
    container,
    markdown,
    sourcePath
) {
    const value =
        String(markdown ?? "");

    const sharedPlugin =
        app.plugins.getPlugin("servicenow-manage");

    if (
        value
        && typeof sharedPlugin?.renderMarkdownInto === "function"
    ) {
        container.classList.add("markdown-rendered");
        void sharedPlugin.renderMarkdownInto(
            container,
            value,
            sourcePath || ""
        );
        return;
    }

    const wikiLinkPattern =
        /(!)?\[\[([^|\]]+)(?:\|([^\]]+))?]]/g;

    let cursor = 0;
    let match;

    while (
        (
            match =
                wikiLinkPattern.exec(value)
        ) !== null
    ) {
        if (match.index > cursor) {
            container.appendChild(
                document.createTextNode(
                    cleanWorkLogPlainText(
                        value.slice(
                            cursor,
                            match.index
                        )
                    )
                )
            );
        }

        const targetPath =
            match[2].trim();

        const displayName =
            match[3]?.trim()
            || getFileName(targetPath);

        const link =
            document.createElement("a");

        link.className =
            "internal-link";

        link.href = targetPath;

        link.dataset.href =
            targetPath;

        link.textContent =
            displayName;

        link.addEventListener(
            "click",
            async event => {
                event.preventDefault();
                event.stopPropagation();

                await app.workspace
                    .openLinkText(
                        targetPath,
                        sourcePath ?? "",
                        event.ctrlKey
                            || event.metaKey
                    );
            }
        );

        container.appendChild(link);

        cursor =
            wikiLinkPattern.lastIndex;
    }

    if (cursor < value.length) {
        container.appendChild(
            document.createTextNode(
                cleanWorkLogPlainText(
                    value.slice(cursor)
                )
            )
        );
    }

    if (
        cursor === 0
        && value.length === 0
    ) {
        container.textContent = "";
    }
}

function createWorkLogEntryElement(
    log,
    sourcePath
) {
    const entry =
        document.createElement("div");

    entry.className =
        "opus-work-log-entry";

    if (log.dateTime) {
        const heading = document.createElement("div");
        heading.className = "opus-work-log-heading";
        const date =
            document.createElement(
                "span"
            );

        date.className =
            "opus-work-log-date";

        date.textContent =
            log.dateTime;

        heading.appendChild(date);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "opus-work-log-delete";
        remove.textContent = "×";
        remove.title = "작업 일지 삭제";
        remove.setAttribute("aria-label", "작업 일지 삭제");
        remove.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();
            const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
            if (typeof sharedPlugin?.deleteTicketWorkLog !== "function") {
                dashboardNotice("플러그인을 다시 로드한 뒤 삭제해 주세요.");
                return;
            }
            if (remove.dataset.confirm !== "true") {
                remove.dataset.confirm = "true";
                remove.textContent = "삭제?";
                remove.classList.add("is-confirming");
                window.setTimeout(() => {
                    if (!remove.isConnected) return;
                    remove.dataset.confirm = "false";
                    remove.textContent = "×";
                    remove.classList.remove("is-confirming");
                }, 3000);
                return;
            }
            remove.disabled = true;
            try {
                await sharedPlugin.deleteTicketWorkLog(sourcePath, log);
                entry.dispatchEvent(new CustomEvent("clt-worklog-deleted", { bubbles: true }));
            } catch (error) {
                dashboardNotice(`작업 일지 삭제 실패: ${error?.message || error}`, 8000);
                remove.disabled = false;
            }
        });
        heading.appendChild(remove);
        entry.appendChild(heading);
    }

    const text =
        document.createElement("div");

    text.className =
        "opus-work-log-text";

    renderWorkLogContent(
        text,
        log.contentMarkdown
            ?? log.text,
        sourcePath
    );

    entry.appendChild(text);

    return entry;
}

function openTodoCreateModal(preselectedItem = null, preselectedStatus = "pending") {
    const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
    if (typeof sharedPlugin?.openTodoEntryModal === "function") {
        try {
            sharedPlugin.openTodoEntryModal(
                preselectedItem?.page?.id || "",
                async savedTicketId => {
                    if (savedTicketId) {
                        const item = pages.find(pageItem => String(pageItem.page.id || "") === savedTicketId);
                        if (item) item.todos = await readTodos(item.page);
                    }
                    await refreshAllTodoItems();
                    if (activeView === "todo") renderTodoBoard();
                    else renderTable();
                },
                preselectedStatus
            );
            return;
        } catch (error) {
            console.error("[업무현황] 공용 To-Do 팝업 열기 실패, 내장 팝업으로 전환", error);
        }
    }
    const backdrop = document.createElement("div");
    backdrop.className = "opus-modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "opus-note-modal opus-todo-create-modal";

    const header = document.createElement("div");
    header.className = "opus-note-header";
    const title = document.createElement("h4");
    title.className = "opus-note-title";
    title.textContent = "☑ 새 To-Do 추가";
    const closeButton = document.createElement("button");
    closeButton.className = "opus-note-close";
    closeButton.textContent = "×";
    header.append(title, closeButton);

    const body = document.createElement("div");
    body.className = "opus-todo-create-body";

    const ticketField = document.createElement("label");
    ticketField.className = "opus-todo-form-field";
    const ticketLabel = document.createElement("span");
    ticketLabel.innerHTML = `티켓 <b class="opus-todo-form-required">선택</b>`;
    const ticketSelect = document.createElement("select");
    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "티켓 선택 안 함 (일반 To-Do)";
    ticketSelect.appendChild(emptyOption);
    [...pages]
        .sort((left, right) => String(left.page.id || "").localeCompare(String(right.page.id || ""), "ko", { numeric: true }))
        .forEach(item => {
            const option = document.createElement("option");
            option.value = item.page.file.path;
            const detail = [item.page.id || item.page.file.name, item.page.status].filter(Boolean).join(" · ");
            option.textContent = detail;
            option.selected = preselectedItem?.page?.file?.path === item.page.file.path;
            ticketSelect.appendChild(option);
        });
    ticketField.append(ticketLabel, ticketSelect);

    const contentField = document.createElement("label");
    contentField.className = "opus-todo-form-field";
    const contentLabel = document.createElement("span");
    contentLabel.innerHTML = `할 일 <b class="opus-todo-form-required">필수</b>`;
    const contentInput = document.createElement("textarea");
    contentInput.placeholder = "처리할 내용을 입력하세요.";
    contentField.append(contentLabel, contentInput);

    const detailField = document.createElement("label");
    detailField.className = "opus-todo-form-field";
    const detailLabel = document.createElement("span");
    detailLabel.textContent = "상세 내용 (선택)";
    const detailInput = document.createElement("textarea");
    detailInput.placeholder = "배경, 확인할 내용, 참고 링크 등을 입력하세요.";
    detailField.append(detailLabel, detailInput);

    const resultField = document.createElement("label");
    resultField.className = "opus-todo-form-field";
    const resultLabel = document.createElement("span");
    resultLabel.textContent = "처리 내용 (선택)";
    const resultInput = document.createElement("textarea");
    resultInput.placeholder = "실제로 처리한 내용이나 결과를 입력하세요.";
    resultField.append(resultLabel, resultInput);

    const dateField = document.createElement("label");
    dateField.className = "opus-todo-form-field";
    const dateLabel = document.createElement("span");
    dateLabel.textContent = "만료일 (선택)";
    const dateInput = document.createElement("input");
    dateInput.type = "datetime-local";
    dateField.append(dateLabel, dateInput);

    const statusField = document.createElement("label");
    statusField.className = "opus-todo-form-field";
    const statusLabel = document.createElement("span");
    statusLabel.textContent = "시작 상태";
    const statusSelect = document.createElement("select");
    fillDashboardTodoStatusSelect(statusSelect, preselectedStatus);
    statusField.append(statusLabel, statusSelect);

    body.append(ticketField, contentField, detailField, resultField, dateField, statusField);

    const actions = document.createElement("div");
    const waitingEditor = createTodoWaitingEditor(body, statusSelect);
    actions.className = "opus-todo-create-actions";
    const cancelButton = document.createElement("button");
    cancelButton.className = "opus-note-action-button";
    cancelButton.textContent = "취소";
    const saveButton = document.createElement("button");
    saveButton.className = "opus-note-action-button primary";
    saveButton.textContent = "To-Do 추가";
    actions.append(cancelButton, saveButton);

    modal.append(header, body, actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => {
        document.removeEventListener("keydown", keyHandler);
        backdrop.remove();
    };
    const keyHandler = event => {
        if (event.key === "Escape") close();
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") saveButton.click();
    };
    closeButton.addEventListener("click", close);
    cancelButton.addEventListener("click", close);
    backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
    document.addEventListener("keydown", keyHandler);

    saveButton.addEventListener("click", async () => {
        const selectedItem = pages.find(item => item.page.file.path === ticketSelect.value) || null;
        if (!contentInput.value.trim()) {
            dashboardNotice("할 일을 입력해 주세요.");
            contentInput.focus();
            return;
        }
        saveButton.disabled = true;
        saveButton.textContent = "추가 중…";
        try {
            await addTodo(selectedItem, contentInput.value, dateInput.value, statusSelect.value, detailInput.value, resultInput.value, waitingEditor.values());
            dashboardNotice(selectedItem ? `${selectedItem.page.id || selectedItem.page.file.name}에 To-Do를 추가했습니다.` : "To-Do를 추가했습니다.");
            close();
            if (activeView === "todo") renderTodoBoard();
        } catch (error) {
            dashboardNotice(`To-Do 추가 실패: ${error?.message || error}`);
            saveButton.disabled = false;
            saveButton.textContent = "To-Do 추가";
        }
    });

    window.setTimeout(() => {
        if (preselectedItem) contentInput.focus();
        else ticketSelect.focus();
    }, 30);
}

function openTicketTodoListModal(item) {
    activeTodoStatuses();
    const sortPlugin = app.plugins.getPlugin("servicenow-manage");
    const ticketId = String(item.page.id || item.page.file.name || "");
    let tasks = [...(item.todos || [])]
        .sort((left, right) => String(right.dateTime || "").localeCompare(String(left.dateTime || "")));
    if (sortPlugin?.sortTodoTasks) tasks = sortPlugin.sortTodoTasks(tasks);
    let selectedStatus = "in-progress";
    if (!activeTodoStatuses().some(state => state.key === selectedStatus)) selectedStatus = activeTodoStatuses()[0].key;
    const visibleTasks = () => {
        const filtered = selectedStatus === "all" ? tasks.filter(task => activeTodoStatuses().some(state => state.key === task.status))
            : selectedStatus === "inactive" ? tasks.filter(task => !activeTodoStatuses().some(state => state.key === task.status))
            : tasks.filter(task => task.status === selectedStatus);
        return sortPlugin?.sortTodoTasks ? sortPlugin.sortTodoTasks(filtered) : filtered;
    };
    let selectedTask = visibleTasks()[0] || null;
    let workflowPopupRef = null;
    let sortPopupRef = null;
    const backdrop = document.createElement("div");
    backdrop.className = "opus-modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "opus-note-modal opus-ticket-todo-modal";
    const header = document.createElement("div");
    header.className = "opus-note-header";
    const title = document.createElement("h4");
    title.className = "opus-note-title";
    title.textContent = `☑ ${ticketId} To-Do 목록`;
    const closeButton = document.createElement("button");
    closeButton.className = "opus-note-close";
    closeButton.textContent = "×";
    header.append(title, closeButton);
    const layout = document.createElement("div");
    layout.className = "opus-ticket-todo-layout";
    const listPane = document.createElement("div");
    listPane.className = "opus-ticket-todo-list-pane";
    const detailPane = document.createElement("div");
    detailPane.className = "opus-ticket-todo-detail-pane";
    layout.append(listPane, detailPane);
    modal.append(header, layout);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => {
        document.removeEventListener("keydown", keyHandler);
        if (workflowPopupRef) app.workspace.offref(workflowPopupRef);
        if (sortPopupRef) app.workspace.offref(sortPopupRef);
        backdrop.remove();
    };
    const keyHandler = event => { if (event.key === "Escape") close(); };
    closeButton.addEventListener("click", close);
    backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
    document.addEventListener("keydown", keyHandler);

    const appendLinkedText = (container, value) => {
        const text = String(value || "");
        const pattern = /https?:\/\/[^\s<>()]+/gi;
        let offset = 0;
        for (const match of text.matchAll(pattern)) {
            if (match.index > offset) container.appendChild(document.createTextNode(text.slice(offset, match.index)));
            const url = match[0].replace(/[.,;!?]+$/, "");
            const link = document.createElement("a");
            link.href = url;
            link.textContent = url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            container.appendChild(link);
            const trailing = match[0].slice(url.length);
            if (trailing) container.appendChild(document.createTextNode(trailing));
            offset = match.index + match[0].length;
        }
        if (offset < text.length) container.appendChild(document.createTextNode(text.slice(offset)));
    };

    const detailItem = (label, value) => {
        const field = document.createElement("div");
        field.className = "opus-todo-detail-item";
        const name = document.createElement("span");
        name.textContent = label;
        const content = document.createElement("strong");
        content.textContent = value || "—";
        field.append(name, content);
        return field;
    };

    const refreshTasks = async preferredId => {
        item.todos = await readTodos(item.page);
        tasks = [...(item.todos || [])]
            .sort((left, right) => String(right.dateTime || "").localeCompare(String(left.dateTime || "")));
        if (sortPlugin?.sortTodoTasks) tasks = sortPlugin.sortTodoTasks(tasks);
        const filtered = visibleTasks();
        selectedTask = filtered.find(task => task.id === preferredId) || filtered[0] || null;
        todoItems = pages.flatMap(pageItem => pageItem.todos || []);
        renderList();
        renderDetail();
        if (activeView === "todo") renderTodoBoard();
        else renderTable();
    };

    const renderList = () => {
        listPane.innerHTML = "";
        const statusFilters = document.createElement("div");
        statusFilters.className = "opus-ticket-todo-status-filters";
        [["all", "전체", "☷"], ...activeTodoStatuses().map(status => [status.key, status.label, status.icon]), ["inactive", "비활성화 상태", "◌"]].forEach(([key, label, icon]) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `opus-ticket-todo-status-filter${selectedStatus === key ? " active" : ""}`;
            button.textContent = `${icon} ${label}`;
            button.addEventListener("click", () => {
                selectedStatus = key;
                selectedTask = visibleTasks()[0] || null;
                renderList();
                renderDetail();
            });
            statusFilters.appendChild(button);
        });
        const activeCount = tasks.filter(task => task.status !== "done").length;
        const summary = document.createElement("div");
        summary.className = "opus-ticket-todo-list-summary";
        const filteredTasks = visibleTasks();
        summary.textContent = `표시 ${filteredTasks.length}개 · 전체 ${tasks.length}개 · 미완료 ${activeCount}개`;
        listPane.append(statusFilters, summary);
        sortPlugin?.renderTodoSortControl?.(listPane);
        if (!filteredTasks.length) {
            const empty = document.createElement("div");
            empty.className = "opus-ticket-todo-detail-empty";
            empty.textContent = `${selectedStatus === "all" ? "등록된" : (TODO_STATUSES.find(status => status.key === selectedStatus)?.label || "선택한 상태의")} To-Do가 없습니다.`;
            listPane.appendChild(empty);
            return;
        }
        filteredTasks.forEach(task => {
            const button = document.createElement("button");
            button.className = `opus-ticket-todo-list-item${task.id === selectedTask?.id ? " selected" : ""}`;
            const heading = document.createElement("div");
            heading.className = "opus-ticket-todo-list-heading";
            const status = TODO_STATUSES.find(option => option.key === task.status);
            const statusIcon = document.createElement("span");
            statusIcon.textContent = status?.icon || "○";
            statusIcon.title = status?.label || task.status;
            const date = document.createElement("span");
            date.className = "opus-ticket-todo-list-date";
            date.textContent = task.dueDate ? `기한 ${task.dueDate}` : task.dateTime;
            heading.append(statusIcon, date);
            const text = document.createElement("div");
            text.className = "opus-ticket-todo-list-text";
            text.textContent = task.text;
            button.append(heading, text);
            button.addEventListener("click", () => {
                selectedTask = task;
                renderList();
                renderDetail();
            });
            listPane.appendChild(button);
        });
    };

    const renderDetail = () => {
        detailPane.innerHTML = "";
        if (!selectedTask) {
            const empty = document.createElement("div");
            empty.className = "opus-ticket-todo-detail-empty";
            empty.textContent = "왼쪽에서 확인할 To-Do를 선택하세요.";
            detailPane.appendChild(empty);
            return;
        }
        const description = document.createElement("div");
        description.className = "opus-ticket-todo-detail-text";
        appendLinkedText(description, selectedTask.text);
        renderTodoWaitingInfo(detailPane, selectedTask);
        const detailDescription = document.createElement("div");
        detailDescription.className = "opus-ticket-todo-detail-text opus-ticket-todo-detail-secondary";
        const detailLabel = document.createElement("strong");
        detailLabel.textContent = "상세 내용";
        const detailBody = document.createElement("div");
        appendLinkedText(detailBody, selectedTask.details || "등록된 상세 내용이 없습니다.");
        detailDescription.append(detailLabel, detailBody);
        const resultDescription = document.createElement("div");
        resultDescription.className = "opus-ticket-todo-detail-text opus-ticket-todo-detail-secondary";
        const resultLabel = document.createElement("strong");
        resultLabel.textContent = "처리 내용";
        const resultBody = document.createElement("div");
        appendLinkedText(resultBody, selectedTask.result || "등록된 처리 내용이 없습니다.");
        resultDescription.append(resultLabel, resultBody);
        const grid = document.createElement("div");
        grid.className = "opus-todo-detail-grid";
        grid.style.marginTop = "12px";
        const statusLabel = TODO_STATUSES.find(status => status.key === selectedTask.status)?.label || selectedTask.status;
        grid.append(
            detailItem("상태", statusLabel),
            detailItem("등록일", selectedTask.dateTime),
            detailItem("완료 예정일", selectedTask.dueDate),
            detailItem("완료일", selectedTask.completedAt)
        );
        const actions = document.createElement("div");
        actions.className = "opus-ticket-todo-detail-actions";
        const copyButton = document.createElement("button");
        copyButton.className = "opus-note-action-button";
        copyButton.textContent = "내용 복사";
        copyButton.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText([selectedTask.text, selectedTask.details, selectedTask.result].filter(Boolean).join("\n\n"));
                dashboardNotice("To-Do 내용을 복사했습니다.");
            } catch (error) {
                dashboardNotice(`복사 실패: ${error?.message || error}`);
            }
        });
        const openButton = document.createElement("button");
        openButton.className = "opus-note-action-button";
        openButton.textContent = "원본 티켓 열기";
        openButton.addEventListener("click", async () => {
            close();
            await openTodoTicket(selectedTask);
        });
        const editButton = document.createElement("button");
        editButton.className = "opus-note-action-button primary";
        editButton.textContent = "수정하기";
        editButton.addEventListener("click", () => {
            const selectedId = selectedTask.id;
            openTodoDetailModal(selectedTask, () => refreshTasks(selectedId));
        });
        actions.append(copyButton, openButton, editButton);
        detailPane.append(description, detailDescription, resultDescription, grid, actions);
    };

    sortPopupRef = app.workspace.on("servicenow-manage:todo-sort-changed", () => {
        if (sortPlugin?.sortTodoTasks) tasks = sortPlugin.sortTodoTasks(tasks);
        renderList();
    });
    workflowPopupRef = app.workspace.on("servicenow-manage:todo-workflow-changed", async () => {
        const active = activeTodoStatuses();
        if (!["all", "inactive"].includes(selectedStatus) && !active.some(state => state.key === selectedStatus)) selectedStatus = active[0].key;
        await refreshTasks(selectedTask?.id);
    });
    renderList();
    renderDetail();
}

function openTodoDetailModal(task, afterSaved = null) {
    const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
    if (typeof sharedPlugin?.openTodoDetailEntryModal === "function") {
        try {
            sharedPlugin.openTodoDetailEntryModal(task, async updatedTask => {
                Object.assign(task, updatedTask || {});
                if (task.ticketId) {
                    const item = pages.find(pageItem => String(pageItem.page.id || "") === task.ticketId);
                    if (item) item.todos = await readTodos(item.page);
                }
                await refreshAllTodoItems();
                if (activeView === "todo") renderTodoBoard();
                else renderTable();
                if (typeof afterSaved === "function") await afterSaved(updatedTask);
            });
            return;
        } catch (error) {
            console.error("[업무현황] 공용 To-Do 상세 팝업 열기 실패, 내장 팝업으로 전환", error);
        }
    }
    let editing = false;
    const backdrop = document.createElement("div");
    backdrop.className = "opus-modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "opus-note-modal opus-todo-create-modal";
    const header = document.createElement("div");
    header.className = "opus-note-header";
    const title = document.createElement("h4");
    title.className = "opus-note-title";
    title.textContent = task.ticketId ? `☑ ${task.ticketId} To-Do` : "☑ To-Do";
    const closeButton = document.createElement("button");
    closeButton.className = "opus-note-close";
    closeButton.textContent = "×";
    header.append(title, closeButton);
    const body = document.createElement("div");
    body.className = "opus-todo-create-body";
    const actions = document.createElement("div");
    actions.className = "opus-todo-create-actions";
    modal.append(header, body, actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => {
        document.removeEventListener("keydown", keyHandler);
        backdrop.remove();
    };
    const keyHandler = event => {
        if (event.key === "Escape") close();
    };
    closeButton.addEventListener("click", close);
    backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
    document.addEventListener("keydown", keyHandler);

    const detailItem = (label, value) => {
        const item = document.createElement("div");
        item.className = "opus-todo-detail-item";
        const labelEl = document.createElement("span");
        labelEl.textContent = label;
        const valueEl = document.createElement("strong");
        valueEl.textContent = value || "—";
        item.append(labelEl, valueEl);
        return item;
    };

    const render = () => {
        body.innerHTML = "";
        actions.innerHTML = "";
        if (!editing) {
            const description = document.createElement("div");
            description.className = "opus-todo-detail-description";
            description.textContent = task.text;
            const detailDescription = document.createElement("div");
            detailDescription.className = "opus-ticket-todo-detail-text opus-ticket-todo-detail-secondary";
            detailDescription.innerHTML = `<strong>상세 내용</strong>`;
            appendLinkedText(detailDescription, task.details || "등록된 상세 내용이 없습니다.");
            const resultDescription = document.createElement("div");
            resultDescription.className = "opus-ticket-todo-detail-text opus-ticket-todo-detail-secondary";
            resultDescription.innerHTML = `<strong>처리 내용</strong>`;
            appendLinkedText(resultDescription, task.result || "등록된 처리 내용이 없습니다.");
            const grid = document.createElement("div");
            grid.className = "opus-todo-detail-grid";
            const statusLabel = TODO_STATUSES.find(status => status.key === task.status)?.label || task.status;
            grid.append(
                detailItem("티켓", task.ticketId || "티켓 없음"),
                detailItem("상태", statusLabel),
                detailItem("등록일", task.dateTime),
                detailItem("완료 예정일", task.dueDate),
                detailItem("완료일", task.completedAt)
            );
            body.append(description, detailDescription, resultDescription, grid);
            renderTodoWaitingInfo(body, task);

            const openButton = document.createElement("button");
            openButton.className = "opus-note-action-button";
            openButton.textContent = "원본 티켓 열기";
            if (!task.ticketId) {
                openButton.disabled = true;
                openButton.title = "연결된 티켓이 없습니다.";
            } else {
                openButton.addEventListener("click", async () => {
                    close();
                    await openTodoTicket(task);
                });
            }
            const editButton = document.createElement("button");
            editButton.className = "opus-note-action-button primary";
            editButton.textContent = "수정하기";
            editButton.addEventListener("click", () => { editing = true; render(); });
            actions.append(openButton, editButton);
            return;
        }

        const contentField = document.createElement("label");
        contentField.className = "opus-todo-form-field";
        const contentLabel = document.createElement("span");
        contentLabel.textContent = "할 일";
        const contentInput = document.createElement("textarea");
        contentInput.value = task.text;
        contentField.append(contentLabel, contentInput);

        const detailField = document.createElement("label");
        detailField.className = "opus-todo-form-field";
        const detailLabel = document.createElement("span");
        detailLabel.textContent = "상세 내용";
        const detailInput = document.createElement("textarea");
        detailInput.value = task.details || "";
        detailField.append(detailLabel, detailInput);

        const resultField = document.createElement("label");
        resultField.className = "opus-todo-form-field";
        const resultLabel = document.createElement("span");
        resultLabel.textContent = "처리 내용";
        const resultInput = document.createElement("textarea");
        resultInput.value = task.result || "";
        resultField.append(resultLabel, resultInput);

        const dateField = document.createElement("label");
        dateField.className = "opus-todo-form-field";
        const dateLabel = document.createElement("span");
        dateLabel.textContent = "완료 예정일";
        const dateInput = document.createElement("input");
        dateInput.type = "datetime-local";
        dateInput.value = task.dueDate || "";
        dateField.append(dateLabel, dateInput);

        const statusField = document.createElement("label");
        statusField.className = "opus-todo-form-field";
        const statusLabel = document.createElement("span");
        statusLabel.textContent = "상태";
        const statusSelect = document.createElement("select");
        fillDashboardTodoStatusSelect(statusSelect, task.status, true);
        statusField.append(statusLabel, statusSelect);
        body.append(contentField, detailField, resultField, dateField, statusField);
        const waitingEditor = createTodoWaitingEditor(body, statusSelect, task);

        const cancelButton = document.createElement("button");
        cancelButton.className = "opus-note-action-button";
        cancelButton.textContent = "취소";
        cancelButton.addEventListener("click", () => { editing = false; render(); });
        const saveButton = document.createElement("button");
        saveButton.className = "opus-note-action-button primary";
        saveButton.textContent = "저장";
        saveButton.addEventListener("click", async () => {
            if (!contentInput.value.trim()) return dashboardNotice("할 일을 입력해 주세요.");
            saveButton.disabled = true;
            saveButton.textContent = "저장 중…";
            try {
                await updateTodoDetails(task, {
                    text: contentInput.value,
                    details: detailInput.value,
                    result: resultInput.value,
                    ...waitingEditor.values(),
                    dueDate: dateInput.value,
                    status: statusSelect.value
                });
                editing = false;
                renderTodoBoard();
                render();
                if (typeof afterSaved === "function") await afterSaved(task);
                dashboardNotice(`${task.ticketId || "To-Do"}를 수정했습니다.`);
            } catch (error) {
                dashboardNotice(`To-Do 수정 실패: ${error?.message || error}`);
                saveButton.disabled = false;
                saveButton.textContent = "저장";
            }
        });
        const deleteButton = document.createElement("button");
        deleteButton.className = "opus-note-action-button danger";
        deleteButton.textContent = "삭제";
        deleteButton.addEventListener("click", async () => {
            if (!window.confirm(dashboardCaption(`${task.ticketId ? `${task.ticketId}의 ` : ""}이 To-Do를 삭제하시겠습니까?\n\n${task.text || ""}`))) return;
            deleteButton.disabled = true;
            try {
                await deleteTodo(task);
                if (typeof afterSaved === "function") await afterSaved({ ...task, deleted: true });
                dashboardNotice(`${task.ticketId || "To-Do"}를 삭제했습니다.`);
                close();
                renderTodoBoard();
            } catch (error) {
                dashboardNotice(`To-Do 삭제 실패: ${error?.message || error}`);
                deleteButton.disabled = false;
            }
        });
        actions.append(deleteButton, cancelButton, saveButton);
        window.setTimeout(() => contentInput.focus(), 20);
    };

    render();
}

function openWorkLogModal(item) {
    let viewMode = "latest";
    let allSortDirection = "desc";

    let addFormOpen =
        item.workLogs.length === 0;

    const backdrop =
        document.createElement("div");

    backdrop.className =
        "opus-modal-backdrop";

    const modal =
        document.createElement("div");

    modal.className =
        "opus-note-modal";

    const header =
        document.createElement("div");

    header.className =
        "opus-note-header";

    const modalTitle =
        document.createElement("h4");

    modalTitle.className =
        "opus-note-title";

    modalTitle.textContent =
        `📝 ${item.page.id ?? item.page.file.name} 작업 일지`;

    const closeButton =
        document.createElement(
            "button"
        );

    closeButton.className =
        "opus-note-close";

    closeButton.textContent = "×";

    header.appendChild(modalTitle);
    header.appendChild(closeButton);

    const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
    const ticketId = String(item.page.id ?? item.page.file.name ?? "");
    const pluginTicket = sharedPlugin?.data?.tickets?.[ticketId] || {};
    const summaryCard = document.createElement("div");
    summaryCard.className = "opus-worklog-ticket-summary";
    const summaryLabel = document.createElement("div");
    summaryLabel.className = "opus-worklog-ticket-summary-label";
    summaryLabel.textContent = "SHORT DESCRIPTION";
    const summaryTitle = document.createElement("strong");
    summaryTitle.textContent = pluginTicket.shortDescription
        || item.page.short_description
        || item.page["Short Description"]
        || "(Short Description 없음)";
    summaryCard.append(summaryLabel, summaryTitle);
    const descriptionText = String(pluginTicket.description || item.page.description || "").trim();
    if (descriptionText) {
        const details = document.createElement("details");
        details.className = "opus-worklog-ticket-description";
        const summary = document.createElement("summary");
        summary.textContent = "Description 펼치기";
        const description = document.createElement("div");
        description.textContent = descriptionText;
        details.append(summary, description);
        summaryCard.appendChild(details);
    }
    const translatedShort = pluginTicket.translations?.shortDescription?.ko || "";
    const translatedDescription = pluginTicket.translations?.description?.ko || "";
    if (translatedShort || translatedDescription) {
        const translated = document.createElement("details");
        translated.className = "opus-worklog-ticket-description";
        const translatedSummary = document.createElement("summary");
        translatedSummary.textContent = "한국어 번역 펼치기";
        const translatedBody = document.createElement("div");
        translatedBody.textContent = [translatedShort, translatedDescription].filter(Boolean).join("\n\n");
        translated.append(translatedSummary, translatedBody);
        summaryCard.appendChild(translated);
    }
    const statusLine = document.createElement("div");
    statusLine.className = "opus-worklog-ticket-status";
    statusLine.textContent = `ServiceNow 상태: ${pluginTicket.state || item.page.status || "—"}`;
    summaryCard.appendChild(statusLine);

    const noteToolbar =
        document.createElement("div");

    noteToolbar.className =
        "opus-note-toolbar";

    const viewOptions =
        document.createElement("div");

    viewOptions.className =
        "opus-note-view-options";

    const latestButton =
        document.createElement(
            "button"
        );

    latestButton.className =
        "opus-note-view-button";

    latestButton.textContent =
        "최근 작업";

    const allButton =
        document.createElement(
            "button"
        );

    allButton.className =
        "opus-note-view-button";

    allButton.textContent =
        "전체 작업";

    const sortButton =
        document.createElement("button");

    sortButton.className =
        "opus-note-view-button opus-work-log-sort";

    sortButton.title =
        "전체 작업 정렬 순서 변경";

    viewOptions.appendChild(
        latestButton
    );

    viewOptions.appendChild(
        allButton
    );

    viewOptions.appendChild(
        sortButton
    );

    noteToolbar.appendChild(
        viewOptions
    );

    const body =
        document.createElement("div");

    body.className =
        "opus-note-body";

    body.addEventListener("clt-worklog-deleted", async () => {
        item.workLogs = await readWorkLogs(item.page);
        item.latestWorkLog = getLatestWorkLog(item.workLogs);
        renderWorkLogBody();
        renderTable();
    });

    const addArea =
        document.createElement("div");

    addArea.className =
        "opus-add-log-area";

    const addTime =
        document.createElement("div");

    addTime.className =
        "opus-add-log-time";

    const addInput = typeof sharedPlugin?.createRichMarkdownInput === "function"
        ? sharedPlugin.createRichMarkdownInput(
            addArea,
            "",
            item.page.file.path,
            "새 작업 내용을 입력하세요."
        )
        : document.createElement("textarea");

    addInput.classList.add("opus-add-log-input");

    if (addInput instanceof HTMLTextAreaElement) {
        addInput.placeholder = "새 작업 내용을 입력하세요.";
    }

    const addActions =
        document.createElement("div");

    addActions.className =
        "opus-add-log-actions";

    const cancelAddButton =
        document.createElement(
            "button"
        );

    cancelAddButton.className =
        "opus-note-action-button";

    cancelAddButton.textContent =
        "취소";

    const saveAddButton =
        document.createElement(
            "button"
        );

    saveAddButton.className =
        "opus-note-action-button primary";

    saveAddButton.textContent =
        "추가";

    addActions.appendChild(
        cancelAddButton
    );

    addActions.appendChild(
        saveAddButton
    );

    addArea.appendChild(addTime);
    addArea.appendChild(addInput);
    addArea.appendChild(addActions);

    const footer =
        document.createElement("div");

    footer.className =
        "opus-note-footer";

    const footerLeft =
        document.createElement("div");

    footerLeft.className =
        "opus-note-footer-left";

    const footerRight =
        document.createElement("div");

    footerRight.className =
        "opus-note-footer-right";

    const addButton =
        document.createElement(
            "button"
        );

    addButton.className =
        "opus-note-action-button primary";

    addButton.textContent =
        "＋ 새 작업 추가";

    const openNoteButton =
        document.createElement(
            "button"
        );

    openNoteButton.className =
        "opus-note-action-button";

    openNoteButton.textContent =
        "원본 노트 열기";

    footerLeft.appendChild(addButton);
    footerRight.appendChild(
        openNoteButton
    );

    footer.appendChild(footerLeft);
    footer.appendChild(footerRight);

    modal.appendChild(header);
    modal.appendChild(summaryCard);
    modal.appendChild(noteToolbar);
    modal.appendChild(body);
    modal.appendChild(addArea);
    modal.appendChild(footer);

    backdrop.appendChild(modal);

    document.body.appendChild(
        backdrop
    );

    function renderWorkLogBody() {
        body.innerHTML = "";

        latestButton.classList.toggle(
            "active",
            viewMode === "latest"
        );

        allButton.classList.toggle(
            "active",
            viewMode === "all"
        );

        sortButton.classList.toggle(
            "hidden",
            viewMode !== "all"
        );

        sortButton.textContent =
            allSortDirection === "desc"
                ? "최신순"
                : "오래된순";

        const logs =
            viewMode === "latest"
                ? (
                    item.latestWorkLog
                        ? [
                            item.latestWorkLog
                        ]
                        : []
                )
                : [...item.workLogs]
                    .sort(
                        (left, right) => {
                            const result =
                                String(
                                    allSortDirection === "desc" ? right.dateTime : left.dateTime
                                ).localeCompare(
                                    String(
                                        allSortDirection === "desc" ? left.dateTime : right.dateTime
                                    )
                                );

                            if (result !== 0) {
                                return result;
                            }

                            return allSortDirection === "desc"
                                ? right.index - left.index
                                : left.index - right.index;
                        }
                    );

        if (logs.length === 0) {
            const empty =
                document.createElement(
                    "div"
                );

            empty.className =
                "opus-no-work-log";

            empty.textContent =
                "작성된 작업 일지가 없습니다.";

            body.appendChild(empty);

            return;
        }

        const list =
            document.createElement(
                "div"
            );

        list.className =
            "opus-work-log-list";

        for (const log of logs) {
            list.appendChild(
                createWorkLogEntryElement(
                    log,
                    item.page.file.path
                )
            );
        }

        body.appendChild(list);
    }

    function renderAddArea() {
        addArea.classList.toggle(
            "hidden",
            !addFormOpen
        );

        addTime.textContent =
            `현재 시각: ${formatDateTime()}`;

        if (addFormOpen) {
            setTimeout(
                () => addInput.focus(),
                0
            );
        }
    }

    function closeModal() {
        document.removeEventListener(
            "keydown",
            escapeKeyHandler
        );

        backdrop.remove();
    }

    function escapeKeyHandler(event) {
        if (event.key === "Escape") {
            closeModal();
        }

        if (
            event.ctrlKey
            && event.key === "Enter"
            && addFormOpen
        ) {
            saveAddButton.click();
        }
    }

    latestButton.addEventListener(
        "click",
        () => {
            viewMode = "latest";
            renderWorkLogBody();
        }
    );

    allButton.addEventListener(
        "click",
        () => {
            viewMode = "all";
            renderWorkLogBody();
        }
    );

    sortButton.addEventListener(
        "click",
        () => {
            allSortDirection =
                allSortDirection === "desc"
                    ? "asc"
                    : "desc";
            renderWorkLogBody();
        }
    );

    addButton.addEventListener(
        "click",
        () => {
            addFormOpen = true;
            addInput.value = "";

            renderAddArea();
        }
    );

    cancelAddButton.addEventListener(
        "click",
        () => {
            addFormOpen = false;
            addInput.value = "";

            renderAddArea();
        }
    );

    saveAddButton.addEventListener(
        "click",
        async () => {
            const content =
                addInput.value.trim();

            if (!content) {
                dashboardNotice(
                    "작업 내용을 입력해 주세요."
                );

                addInput.focus();

                return;
            }

            saveAddButton.disabled = true;
            saveAddButton.textContent =
                "저장 중...";

            try {
                await addWorkLog(
                    item,
                    content
                );

                addInput.value = "";
                addFormOpen = false;
                viewMode = "latest";

                renderAddArea();
                renderWorkLogBody();
                renderTable();

                dashboardNotice(
                    "작업 일지가 추가되었습니다."
                );
            } catch (error) {
                console.error(
                    "[전체 업무 현황] 작업 일지 저장 실패",
                    error
                );

                dashboardNotice(
                    error?.message
                    ?? "작업 일지를 저장하지 못했습니다."
                );
            } finally {
                saveAddButton.disabled =
                    false;

                saveAddButton.textContent =
                    "추가";
            }
        }
    );

    openNoteButton.addEventListener(
        "click",
        async () => {
            closeModal();

            await app.workspace
                .openLinkText(
                    item.page.file.path,
                    "",
                    false
                );
        }
    );

    closeButton.addEventListener(
        "click",
        closeModal
    );

    backdrop.addEventListener(
        "click",
        event => {
            if (
                event.target
                === backdrop
            ) {
                closeModal();
            }
        }
    );

    document.addEventListener(
        "keydown",
        escapeKeyHandler
    );

    renderWorkLogBody();
    renderAddArea();
}


// ================================================================
// 26. 테이블 헤더
// ================================================================

function createHeaderHtml(column) {
    const sortIndex =
        activeSorts.findIndex(
            rule =>
                rule.columnKey
                === column.key
        );

    const sortRule =
        sortIndex >= 0
            ? activeSorts[sortIndex]
            : null;

    const sortBadge = sortRule
        ? `
            <span class="opus-header-sort-badge">
                ${
                    sortRule.direction
                        === "asc"
                        ? "↑"
                        : "↓"
                }

                ${
                    activeSorts.length > 1
                        ? `
                            <span class="opus-header-sort-priority">
                                ${sortIndex + 1}
                            </span>
                        `
                        : ""
                }
            </span>
        `
        : "";

    const headerClasses = [];

    if (column.type === "external") {
        headerClasses.push(
            "opus-link-header"
        );
    }

    if (
        column.type
        === "documentIcon"
    ) {
        headerClasses.push(
            "opus-document-header"
        );
    }

    return `
        <th
            class="${headerClasses.join(" ")}"
            data-column-key="${escapeAttribute(column.key)}"
            draggable="true"
        >
            <span class="opus-header-content">
                <span class="opus-header-label">
                    ${escapeHtml(column.label)}
                </span>

                ${sortBadge}
            </span>

            <span
                class="opus-resize-handle"
                data-resize-key="${escapeAttribute(column.key)}"
                title="드래그하여 컬럼 너비 조절"
            ></span>
        </th>
    `;
}


// ================================================================
// 27. 컬럼 리사이즈
// ================================================================

function bindColumnResize(table) {
    table
        .querySelectorAll(
            "[data-resize-key]"
        )
        .forEach(handle => {
            handle.addEventListener(
                "mousedown",
                event => {
                    event.preventDefault();
                    event.stopPropagation();

                    const key =
                        handle.dataset
                            .resizeKey;

                    const columnElement =
                        table.querySelector(
                            `col[data-col-key="${CSS.escape(key)}"]`
                        );

                    const headerCell =
                        handle.closest("th");

                    if (
                        !columnElement
                        || !headerCell
                    ) {
                        return;
                    }

                    const startX =
                        event.clientX;

                    const startWidth =
                        headerCell
                            .getBoundingClientRect()
                            .width;

                    handle.classList.add(
                        "resizing"
                    );

                    document.body.style.cursor =
                        "col-resize";

                    document.body.style.userSelect =
                        "none";

                    function mouseMove(
                        moveEvent
                    ) {
                        const delta =
                            moveEvent.clientX
                            - startX;

                        const newWidth =
                            Math.min(
                                1200,
                                Math.max(
                                    editableDateColumns.has(key) ? TABLE_EDITABLE_DATE_MIN_WIDTH : 36,
                                    Math.round(
                                        startWidth
                                        + delta
                                    )
                                )
                            );

                        columnElement.style.width =
                            `${newWidth}px`;

                        settings.columnWidths[
                            key
                        ] = newWidth;
                    }

                    function mouseUp() {
                        handle.classList.remove(
                            "resizing"
                        );

                        document.body.style.cursor =
                            "";

                        document.body.style.userSelect =
                            "";

                        document.removeEventListener(
                            "mousemove",
                            mouseMove
                        );

                        document.removeEventListener(
                            "mouseup",
                            mouseUp
                        );

                        saveSettings();
                        renderTable();
                    }

                    document.addEventListener(
                        "mousemove",
                        mouseMove
                    );

                    document.addEventListener(
                        "mouseup",
                        mouseUp
                    );
                }
            );
        });
}

function bindColumnReorder(table) {
    const headers = Array.from(table.querySelectorAll("th[data-column-key]"));
    let draggedKey = "";

    headers.forEach(header => {
        header.addEventListener("dragstart", event => {
            if (event.target.closest(".opus-resize-handle")) {
                event.preventDefault();
                return;
            }
            draggedKey = header.dataset.columnKey || "";
            header.classList.add("dragging");
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", draggedKey);
        });
        header.addEventListener("dragend", () => {
            header.classList.remove("dragging");
            headers.forEach(item => item.classList.remove("drag-over"));
            draggedKey = "";
        });
        header.addEventListener("dragover", event => {
            if (!draggedKey || draggedKey === header.dataset.columnKey) return;
            event.preventDefault();
            header.classList.add("drag-over");
        });
        header.addEventListener("dragleave", () => header.classList.remove("drag-over"));
        header.addEventListener("drop", event => {
            event.preventDefault();
            header.classList.remove("drag-over");
            const targetKey = header.dataset.columnKey || "";
            if (!draggedKey || !targetKey || draggedKey === targetKey) return;
            const nextOrder = settings.columnOrder.filter(key => key !== draggedKey);
            const targetIndex = nextOrder.indexOf(targetKey);
            const bounds = header.getBoundingClientRect();
            const insertAfter = event.clientX > bounds.left + bounds.width / 2;
            nextOrder.splice(targetIndex + (insertAfter ? 1 : 0), 0, draggedKey);
            settings.columnOrder = nextOrder;
            settings.visibleColumns = nextOrder.filter(key => settings.visibleColumns.includes(key));
            saveSettings();
            renderTable();
        });
    });
}


// ================================================================
// 28. 테이블 렌더링
// ================================================================

function renderTable() {
    const visibleColumns =
        getVisibleColumns();

    const filteredItems =
        pages.filter(item => {
            if (!matchesTicketActivityScope(item, searchKeyword)) return false;
            if (!inTicketGroup(item.page.id)) return false;
            if (
                !matchesGlobalSearch(item)
            ) {
                return false;
            }

            return exactTicketActivityLookup(item, searchKeyword) || activeFilters.every(
                filter =>
                    matchesFilter(
                        item,
                        filter
                    )
            );
        });

    const sortedItems =
        sortItems(filteredItems);

    summary.textContent =
        dashboardCaption(`전체 ${pages.length}건 · 표시 ${sortedItems.length}건`);

    if (sortedItems.length === 0) {
        tableArea.innerHTML = `
            <div class="opus-empty-result">
                검색 또는 필터 조건에 해당하는 업무가 없습니다.
            </div>
        `;

        return;
    }

    const colGroupHtml =
        visibleColumns
            .map(column => {
                const width = tableColumnWidth(column.key, settings.columnWidths[column.key]);

                return `
                    <col
                        data-col-key="${escapeAttribute(column.key)}"
                        style="width:${width}px"
                    >
                `;
            })
            .join("");

    const headerHtml =
        visibleColumns
            .map(createHeaderHtml)
            .join("");

    const bodyHtml =
        sortedItems
            .map(
                (item, rowIndex) => {
                    const cells =
                        visibleColumns
                            .map(column => {
                                const classes =
                                    [];

                                if (
                                    column.type
                                    === "external"
                                ) {
                                    classes.push(
                                        "opus-link-cell"
                                    );
                                }

                                if (
                                    column.type
                                    === "documentIcon"
                                ) {
                                    classes.push(
                                        "opus-document-cell"
                                    );
                                }

                                return `
                                    <td class="${classes.join(" ")}">
                                        <div class="opus-cell-content">
                                            ${
                                                formatCell(
                                                    column,
                                                    item,
                                                    rowIndex
                                                )
                                            }
                                        </div>
                                    </td>
                                `;
                            })
                            .join("");

                    return `
                        <tr>
                            ${cells}
                        </tr>
                    `;
                }
            )
            .join("");

    tableArea.innerHTML = `
        <div class="opus-table-scroll">
            <table
                class="opus-table"
                style="--opus-row-height:${settings.rowHeight}px"
            >
                <colgroup>
                    ${colGroupHtml}
                </colgroup>

                <thead>
                    <tr>
                        ${headerHtml}
                    </tr>
                </thead>

                <tbody>
                    ${bodyHtml}
                </tbody>
            </table>
        </div>
    `;

    const table =
        tableArea.querySelector(
            ".opus-table"
        );

    if (!table) {
        return;
    }

    bindColumnResize(table);
    bindColumnReorder(table);

    tableArea
        .querySelectorAll(
            "[data-inline-date-index]"
        )
        .forEach(input => {
            input.addEventListener(
                "click",
                event => event.stopPropagation()
            );
            input.addEventListener(
                "change",
                async event => {
                    const rowIndex = Number(
                        input.dataset.inlineDateIndex
                    );
                    const field =
                        input.dataset.inlineDateField;
                    const item = sortedItems[rowIndex];
                    const file = item?.page?.file?.path
                        ? app.vault.getAbstractFileByPath(
                            item.page.file.path
                        )
                        : null;
                    if (!file || !Object.values(ticketDateProperties).includes(field)) return;
                    const fieldLabel = columns.find(column => ticketDateProperties[column.key] === field)?.label || field;
                    input.disabled = true;
                    try {
                        await app.fileManager
                            .processFrontMatter(
                                file,
                                frontmatter => {
                                    setTicketProperty(frontmatter, field, event.target.value || "");
                                }
                            );
                        item.page[field] = event.target.value || "";
                        dashboardNotice(
                            `${item.page.id || file.basename} ${fieldLabel}을 저장했습니다.`
                        );
                    } catch (error) {
                        dashboardNotice(
                            `${fieldLabel} 저장 실패: ${error?.message || error}`
                        );
                    } finally {
                        input.disabled = false;
                    }
                }
            );
        });

    tableArea
        .querySelectorAll(
            "[data-last-checked-today-index]"
        )
        .forEach(button => {
            button.addEventListener(
                "click",
                async event => {
                    event.preventDefault();
                    event.stopPropagation();
                    const rowIndex = Number(
                        button.dataset.lastCheckedTodayIndex
                    );
                    const item = sortedItems[rowIndex];
                    const file = item?.page?.file?.path
                        ? app.vault.getAbstractFileByPath(item.page.file.path)
                        : null;
                    if (!file) return;
                    const today = formatDateTime().slice(0, 10);
                    button.disabled = true;
                    try {
                        await app.fileManager.processFrontMatter(
                            file,
                            frontmatter => {
                                setTicketProperty(frontmatter, "last_checked", today);
                            }
                        );
                        item.page.last_checked = today;
                        const input = button.parentElement?.querySelector(".opus-inline-date");
                        if (input) input.value = today;
                        dashboardNotice(`${item.page.id || file.basename} 마지막확인을 오늘로 저장했습니다.`);
                    } catch (error) {
                        dashboardNotice(`마지막확인 저장 실패: ${error?.message || error}`);
                    } finally {
                        button.disabled = false;
                    }
                }
            );
        });

    tableArea
        .querySelectorAll(
            "[data-inline-priority-index]"
        )
        .forEach(select => {
            select.addEventListener(
                "click",
                event => event.stopPropagation()
            );
            select.addEventListener(
                "change",
                async event => {
                    const rowIndex = Number(
                        select.dataset.inlinePriorityIndex
                    );
                    const item = sortedItems[rowIndex];
                    const file = item?.page?.file?.path
                        ? app.vault.getAbstractFileByPath(
                            item.page.file.path
                        )
                        : null;
                    if (!file) return;
                    select.disabled = true;
                    try {
                        await app.fileManager
                            .processFrontMatter(
                                file,
                                frontmatter => {
                                    frontmatter.priority =
                                        event.target.value || "";
                                }
                            );
                        dashboardNotice(
                            `${item.page.id || file.basename} Priority를 ${event.target.value || "미지정"}(으)로 저장했습니다.`
                        );
                    } catch (error) {
                        dashboardNotice(
                            `Priority 저장 실패: ${error?.message || error}`
                        );
                    } finally {
                        select.disabled = false;
                    }
                }
            );
        });

    tableArea
        .querySelectorAll(
            "[data-work-log-index]"
        )
        .forEach(button => {
            button.addEventListener(
                "click",
                () => {
                    const rowIndex =
                        Number(
                            button.dataset
                                .workLogIndex
                        );

                    const item =
                        sortedItems[
                            rowIndex
                        ];

                    if (item) {
                        openWorkLogModal(
                            item
                        );
                    }
                }
            );
        });

    tableArea
        .querySelectorAll("[data-meeting-index]")
        .forEach(button => {
            button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const item = sortedItems[Number(button.dataset.meetingIndex)];
                const ticketId = String(item?.page?.id || item?.page?.file?.name || "");
                const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
                if (!ticketId || typeof sharedPlugin?.openMeetingListModal !== "function") {
                    dashboardNotice("회의록 기능을 사용하려면 ServiceNow Manage 플러그인을 최신 버전으로 업데이트해 주세요.");
                    return;
                }
                sharedPlugin.openMeetingListModal(ticketId);
            });
        });

}

function handleTodoQuickAddClick(event) {
    const button = event.target?.closest?.("[data-todo-ticket-id]");
    if (!button || !tableArea.contains(button)) return false;
    event.preventDefault();
    event.stopPropagation();
    const ticketId = String(button.dataset.todoTicketId || "");
    const item = pages.find(pageItem =>
        String(pageItem.page.id || pageItem.page.file.name) === ticketId
    );
    if (!item) {
        dashboardNotice(`${ticketId || "선택한"} 티켓 노트를 찾을 수 없습니다.`);
        return true;
    }
    openTodoCreateModal(item);
    return true;
}

function handleTodoListClick(event) {
    const button = event.target?.closest?.("[data-todo-list-ticket-id]");
    if (!button || !tableArea.contains(button)) return false;
    event.preventDefault();
    event.stopPropagation();
    const ticketId = String(button.dataset.todoListTicketId || "");
    const item = pages.find(pageItem =>
        String(pageItem.page.id || pageItem.page.file.name) === ticketId
    );
    if (!item) {
        dashboardNotice(`${ticketId || "선택한"} 티켓 노트를 찾을 수 없습니다.`);
        return true;
    }
    openTicketTodoListModal(item);
    return true;
}

tableArea.addEventListener("click", handleTodoListClick);
tableArea.addEventListener("click", handleTodoQuickAddClick);


// ================================================================
// 28-1. To-Do 칸반 보드 렌더링
// ================================================================

const TODO_STATUSES = [
    { key: "pending", label: "진행 전", icon: "○" },
    { key: "in-progress", label: "진행 중", icon: "◐" },
    { key: "waiting", label: "Pending · 대기", icon: "⏸" },
    { key: "done", label: "완료", icon: "✓" }
];

function activeTodoStatuses() {
    const plugin = typeof app !== "undefined" ? app.plugins?.getPlugin?.("servicenow-manage") : null;
    const workflow = plugin?.getTodoDisplayWorkflow?.() || plugin?.getTodoWorkflow?.();
    if (workflow) TODO_STATUSES.splice(0, TODO_STATUSES.length, ...workflow);
    return TODO_STATUSES.filter(state => state.enabled !== false);
}

function todoStatusLabel(key) {
    activeTodoStatuses();
    return TODO_STATUSES.find(state => state.key === key)?.label || key;
}

function fillDashboardTodoStatusSelect(select, desired, preserveDisabled = false) {
    const active = activeTodoStatuses();
    const current = TODO_STATUSES.find(state => state.key === desired);
    select.replaceChildren();
    if (preserveDisabled && current?.enabled === false) {
        const option = document.createElement("option");
        option.value = current.key;
        option.textContent = dashboardCaption(`${current.label} (사용 안 함 · 기존 상태)`);
        option.setAttribute("data-no-interface-locale", "");
        option.disabled = true;
        select.appendChild(option);
    }
    for (const status of active) {
        const option = document.createElement("option");
        option.value = status.key;
        option.textContent = `${status.icon} ${status.label}`;
        option.setAttribute("data-no-interface-locale", "");
        select.appendChild(option);
    }
    select.value = current && (current.enabled !== false || preserveDisabled) ? desired : active[0].key;
}

const TODO_PAGE_SIZE = 10;
const todoVisibleLimits = Object.fromEntries(
    TODO_STATUSES.map(status => [status.key, TODO_PAGE_SIZE])
);
let todoSearchTimer = null;

function resetTodoVisibleLimits() {
    for (const status of TODO_STATUSES) {
        todoVisibleLimits[status.key] = TODO_PAGE_SIZE;
    }
}

async function openTodoTicket(task) {
    const file = app.vault.getAbstractFileByPath(task.filePath);
    if (file) await app.workspace.getLeaf(false).openFile(file);
}

async function changeTodoStatus(task, nextStatus, sourceElement = null) {
    if (!task || task.status === nextStatus) return;
    if (sourceElement) sourceElement.disabled = true;
    try {
        await updateTodoStatus(task, nextStatus);
        renderTodoBoard();
        const label = TODO_STATUSES.find(status => status.key === nextStatus)?.label || nextStatus;
        dashboardNotice(`${task.ticketId || "To-Do"} 할 일을 '${label}' 상태로 변경했습니다.`);
    } catch (error) {
        dashboardNotice(`할 일 상태 변경 실패: ${error?.message || error}`);
        if (sourceElement) sourceElement.disabled = false;
    }
}

function createTodoCard(task, showTicket) {
    const card = document.createElement("article");
    card.className = "opus-todo-card";
    const dueInfo = todoDueInfo(task);
    if (["overdue", "urgent", "soon", "done"].includes(dueInfo?.tone)) card.classList.add(dueInfo.tone);
    card.draggable = true;
    card.dataset.todoId = task.id;

    if (showTicket && task.ticketId) {
        const ticket = document.createElement("div");
        ticket.className = "opus-todo-card-ticket";
        ticket.textContent = task.ticketId;
        ticket.title = "티켓 노트 열기";
        ticket.addEventListener("click", event => {
            event.stopPropagation();
            openTodoTicket(task);
        });
        card.appendChild(ticket);
    }

    const text = document.createElement("div");
    text.className = "opus-todo-card-text";
    text.textContent = task.text;
    card.appendChild(text);
    renderTodoWaitingInfo(card, task);
    if (task.details) {
        const detail = document.createElement("div");
        detail.className = "opus-todo-card-detail markdown-rendered";
        const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
        if (typeof sharedPlugin?.renderMarkdownInto === "function") {
            void sharedPlugin.renderMarkdownInto(detail, task.details, task.filePath || "");
        } else {
            detail.textContent = task.details;
        }
        card.appendChild(detail);
    }
    if (task.result) {
        const result = document.createElement("div");
        result.className = "opus-todo-card-detail opus-todo-card-result markdown-rendered";
        const label = document.createElement("strong");
        const sharedPlugin = app.plugins.getPlugin("servicenow-manage");
        label.textContent = sharedPlugin?.uiCaption?.("처리 내용") || "처리 내용";
        result.appendChild(label);
        const body = document.createElement("div");
        if (typeof sharedPlugin?.renderMarkdownInto === "function") void sharedPlugin.renderMarkdownInto(body, task.result, task.filePath || "");
        else body.textContent = task.result;
        result.appendChild(body);
        card.appendChild(result);
    }

    const footer = document.createElement("div");
    footer.className = "opus-todo-card-footer";
    const date = document.createElement("span");
    date.className = "opus-todo-card-date";
    date.textContent = task.dateTime || "날짜 없음";
    const timing = document.createElement("div");
    timing.className = "opus-todo-card-timing";
    timing.appendChild(date);
    if (dueInfo) {
        const due = document.createElement("span");
        due.className = `opus-todo-due-badge ${dueInfo.tone}`;
        due.textContent = dueInfo.label;
        due.title = `만료일 ${task.dueDate}`;
        timing.appendChild(due);
    }
    if (task.completedAt) {
        const completed = document.createElement("span");
        completed.className = "opus-todo-completed-badge";
        completed.textContent = `✓ 완료 ${task.completedAt.slice(5)}`;
        completed.title = `완료일 ${task.completedAt}`;
        timing.appendChild(completed);
    }
    footer.appendChild(timing);

    const select = document.createElement("select");
    select.className = "opus-todo-status-select";
    fillDashboardTodoStatusSelect(select, task.status, true);
    select.addEventListener("click", event => event.stopPropagation());
    select.addEventListener("change", event => {
        event.stopPropagation();
        changeTodoStatus(task, event.target.value, select);
    });
    footer.appendChild(select);
    card.appendChild(footer);

    card.addEventListener("dragstart", event => {
        card.dataset.dragged = "true";
        card.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.id);
    });
    card.addEventListener("dragend", () => {
        card.classList.remove("dragging");
        window.setTimeout(() => { delete card.dataset.dragged; }, 0);
    });
    card.addEventListener("click", event => {
        if (card.dataset.dragged === "true") return;
        if (event.target.closest("select, button, a")) return;
        openTodoDetailModal(task);
    });
    return card;
}

const JIRA_EXPORT_STATUS = { pending: "TO DO", "in-progress": "IN PROGRESS", waiting: "PENDING", done: "DONE" };
const JIRA_EXPORT_FIELDS = [
    { key: "number", label: "No.", jiraLabel: "No.", default: true, value: (_task, _page, index) => index + 1 },
    { key: "ticket", label: "Ticket No.", jiraLabel: "Ticket No.", default: true, value: task => task.ticketId },
    {
        key: "description",
        label: "Description",
        jiraLabel: "Description",
        default: true,
        value: (task, page) => {
            const pluginTicket = app.plugins.getPlugin("servicenow-manage")?.data?.tickets?.[task.ticketId];
            return pluginTicket?.shortDescription ?? page?.short_description ?? page?.["Short Description"] ?? page?.file?.name ?? "";
        }
    },
    { key: "phase", label: "Phase", jiraLabel: "Phase", default: true, value: (_task, page) => page?.status ?? "" },
    { key: "status", label: "Status", jiraLabel: "Status", default: true, value: task => JIRA_EXPORT_STATUS[task.status] || task.status },
    { key: "todo", label: "To-Do (할 일)", jiraLabel: "To-Do", value: task => task.text },
    { key: "todoDetails", label: "To-Do Details (상세 내용)", jiraLabel: "To-Do Details", value: task => task.details || "" },
    { key: "todoResult", label: "To-Do Result (처리 내용)", jiraLabel: "To-Do Result", value: task => task.result || "" },
    { key: "todoWaitingReason", label: "Waiting Reason (대기 사유)", jiraLabel: "Waiting Reason", value: task => task.waitingReason || "" },
    { key: "followUpDate", label: "Follow-up Date (다음 확인일)", jiraLabel: "Follow-up Date", value: task => task.followUpDate || "" },
    { key: "memo", label: "Memo (임시 메모)", jiraLabel: "Memo", value: task => task.jiraMemo || "" },
    { key: "dueDate", label: "Due Date (완료 예정일)", jiraLabel: "Due Date", value: task => task.dueDate },
    { key: "createdAt", label: "To-Do Created (등록일)", jiraLabel: "To-Do Created", value: task => task.dateTime },
    { key: "completedAt", label: "To-Do Completed (완료일)", jiraLabel: "To-Do Completed", value: task => task.completedAt },
    { key: "releaseDate", label: "Deploy Date (배포일)", jiraLabel: "Deploy Date", value: (_task, page) => readTicketProperty(page, "deployment_date") ?? page?.release_date ?? page?.releaseDate ?? "" },
    { key: "actualReleaseDate", label: "Actual Release Date", jiraLabel: "Actual Release Date", value: (_task, page) => page?.actual_release_date ?? page?.actualReleaseDate ?? page?.["Actual Release Date"] ?? "" },
    { key: "uiInterfaceId", label: "UI & I/F ID", jiraLabel: "UI & I/F ID", value: (_task, page) => page?.ui_interface_id ?? page?.uiInterfaceId ?? page?.["UI & I/F ID"] ?? "" },
    { key: "estimatedQaCompletionDate", label: "Estimated QA Completion Date", jiraLabel: "Estimated QA Completion Date", value: (_task, page) => page?.estimated_qa_completion_date ?? page?.estimated_qa_completion ?? page?.estimatedQaCompletionDate ?? page?.["Estimated QA Completion Date"] ?? "" },
    { key: "targetQaCompletionDate", label: "Target QA Completion Date", jiraLabel: "Target QA Completion Date", value: (_task, page) => page?.target_qa_completion_date ?? page?.target_qa_completion ?? page?.targetQaCompletionDate ?? page?.["Target QA Completion Date"] ?? "" },
    { key: "scheduledDate", label: "Scheduled Date (작업예정일)", jiraLabel: "Scheduled Date", value: (_task, page) => readTicketProperty(page, "scheduled_work_date") ?? "" },
    { key: "lastChecked", label: "Last Checked (마지막확인)", jiraLabel: "Last Checked", value: (_task, page) => readTicketProperty(page, "last_checked") ?? "" },
    { key: "priority", label: "Priority (업무 Priority)", jiraLabel: "Priority", value: (_task, page) => page?.priority ?? "" },
    { key: "serviceNowPriority", label: "ServiceNow Priority", jiraLabel: "ServiceNow Priority", value: (_task, page) => page?.service_now_priority ?? "" },
    { key: "purpose", label: "Purpose", jiraLabel: "Purpose", value: (_task, page) => page?.purpose ?? "" },
    { key: "category", label: "Category (구분)", jiraLabel: "Category", value: (_task, page) => page?.category ?? "" },
    { key: "assignmentGroup", label: "Assignment Group", jiraLabel: "Assignment Group", value: (_task, page) => page?.assignment_group ?? "" },
    { key: "assignedPerson", label: "Assigned Person", jiraLabel: "Assigned Person", value: (_task, page) => page?.assigned_person ?? "" },
    { key: "ticketCreator", label: "Ticket Creator", jiraLabel: "Ticket Creator", value: (_task, page) => page?.ticket_creator ?? "" },
    { key: "ticketRequester", label: "Ticket Requester", jiraLabel: "Ticket Requester", value: (_task, page) => page?.ticket_requester ?? "" },
    { key: "serviceNowCategory", label: "ServiceNow Category", jiraLabel: "ServiceNow Category", value: (_task, page) => page?.service_now_category ?? "" },
    { key: "serviceNowCreated", label: "ServiceNow Created (생성일)", jiraLabel: "ServiceNow Created", value: (_task, page) => page?.service_now_created ?? "" },
    { key: "serviceNowUpdated", label: "ServiceNow Updated (수정일)", jiraLabel: "ServiceNow Updated", value: (_task, page) => page?.service_now_updated ?? "" },
    {
        key: "latestWorkLog",
        label: "Recent Work Note (최근 작업일지)",
        jiraLabel: "Recent Work Note",
        value: (_task, _page, _index, item) => {
            const log = item?.latestWorkLog;
            if (!log) return "";
            if (log.dateTime && log.text) return `[${log.dateTime}] ${log.text}`;
            return log.text || log.dateTime || "";
        }
    },
    { key: "serviceNow", label: "ServiceNow", jiraLabel: "ServiceNow", value: (_task, page) => readTicketProperty(page, "service_now_url") ?? "" },
    { key: "jira", label: "Jira", jiraLabel: "Jira", value: (_task, page) => page?.jira ?? "" },
    { key: "workingNotes", label: "Work Notes (워킹노트)", jiraLabel: "Work Notes", value: (_task, page) => readTicketProperty(page, "work_notes") ?? "" },
    { key: "bs", label: "BS", jiraLabel: "BS", value: (_task, page) => page?.BS ?? "" },
    { key: "fs", label: "FS", jiraLabel: "FS", value: (_task, page) => page?.FS ?? "" },
    { key: "ds", label: "DS", jiraLabel: "DS", value: (_task, page) => page?.DS ?? "" },
    { key: "ut", label: "UT", jiraLabel: "UT", value: (_task, page) => page?.ut ?? "" },
    { key: "relatedDocument", label: "Related Documents (관련 문서)", jiraLabel: "Related Documents", value: (_task, page) => readTicketProperty(page, "related_documents") ?? "" },
    { key: "testDocument", label: "Test Documents (테스트 문서)", jiraLabel: "Test Documents", value: (_task, page) => readTicketProperty(page, "test_documents") ?? "" },
    { key: "created", label: "Created Date (생성일)", jiraLabel: "Created Date", value: (_task, page) => page?.created ?? "" },
    { key: "updated", label: "Updated Date (수정일)", jiraLabel: "Updated Date", value: (_task, page) => page?.updated ?? "" }
];

function jiraExportRowKey(task) {
    return task.jiraExportGroupId || `task:${task.id ?? `${task.filePath || ""}:${task.line ?? ""}:${task.text || ""}`}`;
}

// Drafts belong to this Export window, never to a ticket number entered by the user.
function jiraExportDraftValues(task, drafts, fields) {
    const own = drafts.get(jiraExportRowKey(task)) || {};
    const values = Object.create(null);
    if (task.jiraExportGroupId) {
        const members = task.jiraExportMembers || [];
        const keys = new Set(members.flatMap(member => Object.keys(drafts.get(jiraExportRowKey(member)) || {})));
        Object.assign(values, own);
        for (const key of keys) {
            const field = fields.find(item => item.key === key);
            if (!field || key === "number") continue;
            const memberValues = members.map((member, index) => {
                const edit = drafts.get(jiraExportRowKey(member)) || {};
                return Object.prototype.hasOwnProperty.call(edit, key) ? edit[key]
                    : Object.prototype.hasOwnProperty.call(own, key) ? own[key] : jiraExportValue(field, member, index);
            });
            values[key] = [...new Set(memberValues)].join("\n\n");
        }
    } else {
        const ticket = String(task.ticketId || "").trim();
        if (ticket && !task.savedWeeklyRow) Object.assign(values, drafts.get(`ticket:${ticket}`) || {});
        Object.assign(values, own);
    }
    return values;
}

function buildJiraEditableJson(tasks, fields) {
    const editable = fields.filter(field => field.key !== "number");
    const labels = editable.map(field => field.jiraLabel || field.label);
    if (labels.includes("No.") || new Set(labels).size !== labels.length) throw new Error("JSON 편집에는 중복되지 않는 필드명이 필요합니다. 필드 선택을 확인해 주세요.");
    return JSON.stringify(tasks.map((task, index) => ({
        "No.": index + 1,
        ...Object.fromEntries(editable.map(field => [field.jiraLabel || field.label, jiraExportValue(field, task, index)]))
    })), null, 2);
}

function parseJiraEditableJson(text, tasks, fields) {
    let rows;
    try { rows = JSON.parse(text); } catch (_) { throw new Error("JSON 문법이 올바르지 않습니다. 따옴표·쉼표·괄호를 확인해 주세요."); }
    if (!Array.isArray(rows) || rows.length !== tasks.length) throw new Error("행 추가·삭제는 왼쪽 업무 선택에서 해 주세요. 현재 업무 개수를 유지해야 합니다.");
    const editable = fields.filter(field => field.key !== "number");
    const labels = editable.map(field => field.jiraLabel || field.label);
    if (labels.includes("No.") || new Set(labels).size !== labels.length) throw new Error("중복된 필드명은 JSON으로 편집할 수 없습니다.");
    const expected = new Set(["No.", ...labels]);
    const seen = new Set();
    return rows.map((row, position) => {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("각 행은 필드와 값으로 구성된 JSON 객체여야 합니다.");
        if (Object.keys(row).length !== expected.size || Object.keys(row).some(key => !expected.has(key))) throw new Error("필드 추가·삭제는 필드 선택에서 해 주세요. No.와 선택한 필드명을 유지해야 합니다.");
        const index = Number(row["No."]) - 1;
        if (!Number.isInteger(index) || index !== position || String(row["No."]) !== String(index + 1) || seen.has(index)) throw new Error("No.와 행 순서는 업무를 구분하기 위해 고정됩니다. 정렬은 미리보기의 표 헤더에서 변경해 주세요.");
        seen.add(index);
        const values = Object.create(null);
        for (const field of editable) {
            const value = row[field.jiraLabel || field.label];
            if (value !== null && !["string", "number", "boolean"].includes(typeof value)) throw new Error(`${field.jiraLabel || field.label}: 문자열·숫자·참/거짓 또는 null만 입력해 주세요.`);
            values[field.key] = value === null ? "" : String(value);
        }
        return { task: tasks[index], index, values };
    });
}

function jiraExportValue(field, task, index, display = false) {
    // Never persist the localized placeholder as a ticket ID or use it for grouping.
    if (display && field.key === "ticket") {
        const ticket = jiraExportValue(field, task, index);
        return String(ticket ?? "").trim() ? ticket : dashboardCaption("티켓번호 없음");
    }
    if (Object.prototype.hasOwnProperty.call(task.jiraExportValues || {}, field.key)) return task.jiraExportValues[field.key];
    if (task.savedWeeklyRow && field.key !== "number") {
        return field.key === "memo" ? task.jiraMemo ?? "" : task.savedWeeklyRow[field.key] ?? "";
    }
    const item = pages.find(entry => entry.page?.file?.path === task.filePath) || null;
    const page = item?.page || null;
    const value = field.value(task, page, index, item);
    return Array.isArray(value)
        ? value.map(normalizeValue).filter(Boolean).join(", ")
        : normalizeValue(value);
}

function jiraWikiCell(value) {
    return String(value ?? "").split(/\r?\n/).map(line => {
        const unordered = line.match(/^\s*[-*•]\s+(.+)$/);
        if (unordered) return `* ${unordered[1]}`;
        const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
        if (ordered) return `# ${ordered[1]}`;
        return line;
    }).join("<br>").replace(/\|/g, "\\|");
}

function jiraHtmlCell(value) {
    const lines = String(value ?? "").split(/\r?\n/);
    let html = "";
    let listType = "";
    const closeList = () => {
        if (listType) html += `</${listType}>`;
        listType = "";
    };
    lines.forEach((line, index) => {
        const unordered = line.match(/^\s*[-*•]\s+(.+)$/);
        const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
        const nextType = unordered ? "ul" : ordered ? "ol" : "";
        if (nextType) {
            if (listType !== nextType) {
                closeList();
                html += `<${nextType}>`;
                listType = nextType;
            }
            html += `<li>${escapeHtml((unordered || ordered)[1])}</li>`;
            return;
        }
        closeList();
        if (index > 0 && html) html += "<br>";
        html += escapeHtml(line);
    });
    closeList();
    return html;
}

function normalizeJiraDetailLines(value) {
    return String(value || "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => line.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim())
        .filter(Boolean);
}

function jiraGroupedTodoDetails(tasks) {
    return tasks
        .filter(task => task.text || task.details)
        .map((task, index) => {
            const heading = `${index + 1}. ${task.text || "To-Do"}`;
            const details = normalizeJiraDetailLines(task.details).map(line => `   - ${line}`);
            return [heading, ...details].join("\n");
        })
        .join("\n\n");
}

function buildJiraExportPayload(tasks, fields) {
    const rows = tasks.map((task, index) => fields.map(field => jiraExportValue(field, task, index, true)));
    const fieldHeader = field => field.jiraLabel || field.label;
    return {
        rows,
        wiki: [`||${fields.map(field => jiraWikiCell(fieldHeader(field))).join("||")}||`, ...rows.map(row => `|${row.map(jiraWikiCell).join("|")}|`)].join("\n"),
        html: `<table><thead><tr>${fields.map(field => `<th data-jira-field="${escapeAttribute(field.key)}">${escapeHtml(fieldHeader(field))}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${row.map((value, index) => `<td data-jira-field="${escapeAttribute(fields[index].key)}">${jiraHtmlCell(value)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
    };
}

function buildJiraCellTextPayload(tasks, fields) {
    const rows = tasks.map((task, index) => ({
        task,
        values: Object.fromEntries(fields.map(field => [field.key, jiraExportValue(field, task, index, true)]))
    }));
    const text = rows.map(({ values }, index) => {
        const ticket = values.ticket || "티켓 없음";
        const description = values.description || "";
        const lines = [`${index + 1}. ${ticket}${description ? ` : ${description}` : ""}`];
        fields.forEach(field => {
            if (["number", "ticket", "description"].includes(field.key)) return;
            const value = values[field.key];
            if (!value) return;
            if (field.key === "todoDetails") {
                String(value).split(/\r?\n/).forEach(line => lines.push(line.trim() ? `   ${line}` : ""));
                return;
            }
            if (field.key === "todo") {
                normalizeJiraDetailLines(value).forEach(line => lines.push(`   - ${line}`));
                return;
            }
            const valueLines = String(value).replace(/\r\n?/g, "\n").trim().split("\n");
            if (field.key === "memo" && valueLines.length > 1) {
                if (lines.at(-1) !== "") lines.push("");
                lines.push(`   - ${field.jiraLabel || field.label}:`);
                valueLines.forEach(line => lines.push(line.trim() ? `     ${line.trimEnd()}` : ""));
                lines.push("");
                return;
            }
            lines.push(`   - ${field.jiraLabel || field.label}: ${valueLines.shift() || ""}`);
            valueLines.forEach(line => lines.push(line.trim() ? `     ${line.trimEnd()}` : ""));
        });
        return lines.join("\n").trimEnd();
    }).join("\n\n");
    return { rows: rows.map(row => fields.map(field => row.values[field.key])), text };
}

function buildJiraJsonPayload(tasks, fields) {
    const rows = tasks.map((task, index) => Object.fromEntries(fields.map(field => [field.jiraLabel || field.label, jiraExportValue(field, task, index, true)])));
    return { rows, text: JSON.stringify(rows, null, 2) };
}

function collapseJiraTasksByTicket(tasks) {
    const groups = new Map();
    tasks.forEach(task => {
        const ticket = String(task.ticketId || "").trim();
        const key = ticket && !task.savedWeeklyRow ? `ticket:${ticket}` : Symbol();
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
    });
    return [...groups.values()].map(group => {
        const ticket = String(group[0].ticketId || "").trim();
        if (!ticket || group[0].savedWeeklyRow) return { ...group[0], groupedTaskCount: 1 };
        const statuses = new Set(group.map(task => task.status));
        const status = statuses.size === 1
            ? group[0].status
            : statuses.has("in-progress")
                ? "in-progress"
                : statuses.has("waiting") ? "waiting" : statuses.has("pending") ? "pending" : "done";
        return {
            ...group[0],
            jiraExportGroupId: `ticket:${ticket}`,
            jiraExportMembers: group,
            status,
            text: group.map((task, index) => `${index + 1}. ${task.text}`).filter(Boolean).join("\n"),
            details: jiraGroupedTodoDetails(group),
            result: [...new Set(group.map(task => task.result).filter(Boolean))].join("\n"),
            dueDate: [...new Set(group.map(task => task.dueDate).filter(Boolean))].join("\n"),
            waitingReason: [...new Set(group.map(task => task.waitingReason).filter(Boolean))].join("\n"),
            followUpDate: [...new Set(group.map(task => task.followUpDate).filter(Boolean))].join("\n"),
            dateTime: [...new Set(group.map(task => task.dateTime).filter(Boolean))].join("\n"),
            completedAt: [...new Set(group.map(task => task.completedAt).filter(Boolean))].join("\n"),
            groupedTaskCount: group.length
        };
    });
}

async function copyJiraExportPayload(payload) {
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([payload.html], { type: "text/html" }),
            "text/plain": new Blob([payload.wiki], { type: "text/plain" })
        })]);
    } else {
        await navigator.clipboard.writeText(payload.wiki);
    }
}

async function copyJiraCellTextPayload(payload) {
    await navigator.clipboard.writeText(payload.text);
}

function restoreJiraExportFields(fields, saved) {
    const keys = fields.map(field => field.key);
    const valid = new Set(keys);
    const order = [...new Set([...(Array.isArray(saved?.order) ? saved.order.filter(key => valid.has(key)) : []), ...keys])];
    const selected = Array.isArray(saved?.selected) ? saved.selected.filter(key => valid.has(key)) : fields.filter(field => field.default).map(field => field.key);
    return { order, selected };
}

function captureJiraWeeklyRows(tasks, originals, fields) {
    const byKey = new Map(originals.map(task => [jiraExportRowKey(task), task]));
    const raw = tasks.map(task => byKey.get(jiraExportRowKey(task)));
    if (raw.some(task => !task)) throw new Error("미리보기가 바뀌었습니다. 보고를 다시 저장해 주세요.");
    const rows = list => list.map((task, index) => fields.map(field => String(jiraExportValue(field, task, index) ?? "")));
    return { original: rows(raw), current: rows(tasks) };
}

function buildSavedJiraReportPayload(report, format, language, start = 0, end = undefined) {
    const fields = report.fields.map(field => ({ ...field, jiraLabel: field.label }));
    const rows = language === "en" && report.english ? report.english : report.original;
    const tasks = rows.slice(start, end).map(row => ({ jiraExportValues: Object.fromEntries(fields.map((field, index) => [field.key, row[index]])) }));
    return format === "cellText" ? buildJiraCellTextPayload(tasks, fields)
        : format === "json" ? buildJiraJsonPayload(tasks, fields) : buildJiraExportPayload(tasks, fields);
}

function jiraWeeklyPeriod(period) {
    const labels = { activity: "업무 활동일", created: "To-Do 등록일", due: "완료 예정일", completed: "완료일" };
    if (!period.start && !period.end) return "기간 제한 없음";
    return `${labels[period.basis] || labels.activity} · ${period.start || "시작 제한 없음"} ~ ${period.end || "종료 제한 없음"}`;
}

function openJiraWeeklyReportArchive(opener) {
    const plugin = app.plugins.getPlugin("servicenow-manage");
    if (!plugin?.listJiraWeeklyReports || !plugin?.readJiraWeeklyReport) {
        dashboardNotice("ServiceNow Manage 플러그인을 다시 활성화해 주세요.");
        return;
    }
    const el = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    };
    const button = (label, handler) => {
        const node = el("button", label);
        node.type = "button";
        node.addEventListener("click", handler);
        return node;
    };
    const overlay = el("div", "", "opus-modal-backdrop opus-jira-weekly-archive-backdrop");
    const dialog = el("div", "", "opus-note-modal opus-jira-weekly-archive");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "저장된 주간 보고");
    const header = el("div", "", "opus-note-header");
    const title = el("h4", "저장된 주간 보고", "opus-note-title");
    const closeIcon = button("×", close);
    closeIcon.className = "opus-note-close";
    closeIcon.setAttribute("aria-label", "저장된 주간 보고 닫기");
    header.append(title, closeIcon);
    const body = el("div", "", "opus-jira-weekly-body");
    const footer = el("div", "", "opus-todo-create-actions opus-jira-weekly-footer");
    dialog.append(header, body, footer);
    overlay.appendChild(dialog);
    let closed = false, request = 0, listPage = 0;
    const time = value => new Date(value).toLocaleString(dashboardLocaleTag(), { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" }) + " KST";
    const closeButton = button("닫기", close);
    function handleKey(event) {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        } else if (event.key === "Tab") {
            const controls = [...dialog.querySelectorAll("button:not([disabled]), select:not([disabled])")];
            if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
            else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
        }
    }
    function close() {
        closed = true;
        document.removeEventListener("keydown", handleKey, true);
        overlay.remove();
        if (opener?.isConnected) opener.focus();
    }
    const status = (value) => {
        const message = el("p", value, "opus-jira-export-empty");
        message.setAttribute("role", "status");
        return message;
    };
    async function list(page = 0) {
        const version = ++request;
        title.textContent = "저장된 주간 보고";
        body.replaceChildren(status("저장된 보고를 불러오는 중입니다…"));
        footer.replaceChildren(closeButton);
        try {
            const result = await plugin.listJiraWeeklyReports(page);
            if (closed || version !== request) return;
            listPage = result.page;
            body.replaceChildren(el("p", "저장 버튼으로 보관한 보고만 표시합니다. 원래 업무가 바뀌어도 저장 당시 표는 바뀌지 않습니다."));
            for (const item of result.items) {
                const line = el("div", "", "opus-jira-weekly-list-row");
                const details = el("div");
                if (item.name) details.append(el("strong", item.name));
                details.append(el(item.name ? "div" : "strong", `주간 보고 · ${time(item.createdAt)}`),
                    el("div", `${jiraWeeklyPeriod(item.period)} · ${item.rowCount}행 · ${item.bilingual ? "원문 + 영어" : "원문"}`),
                    el("small", item.fields.join(" · ")));
                line.append(details, button("열기", () => open(item.id)), button("다시 편집", () => open(item.id, true)));
                body.appendChild(line);
            }
            if (!result.items.length) body.appendChild(status(result.unreadable ? "이 페이지에서 열 수 있는 보고가 없습니다." : "아직 저장된 주간 보고가 없습니다."));
            if (result.unreadable) body.appendChild(status(`읽을 수 없는 저장 파일 ${result.unreadable}개를 건너뛰었습니다.`));
            if (result.pages > 1) {
                const prev = button("이전", () => list(listPage - 1)), next = button("다음", () => list(listPage + 1));
                prev.disabled = listPage === 0; next.disabled = listPage + 1 >= result.pages;
                footer.prepend(prev, el("span", `${listPage + 1} / ${result.pages}`), next);
            }
        } catch (error) {
            if (!closed && version === request) body.replaceChildren(status(`저장 목록을 읽지 못했습니다: ${error.message || error}`));
        }
    }
    function editReport(report) {
        close();
        openJiraExportModal(report);
    }
    async function open(id, edit = false) {
        const version = ++request;
        const back = button("목록으로", () => list(listPage));
        body.replaceChildren(status("보고를 여는 중입니다…"));
        footer.replaceChildren(back, closeButton);
        try {
            const report = await plugin.readJiraWeeklyReport(id);
            if (closed || version !== request) return;
            if (edit) return editReport(report);
            title.textContent = report.name || `주간 보고 · ${time(report.createdAt)}`;
            const toolbar = el("div", "", "opus-jira-weekly-toolbar");
            const formats = el("select");
            formats.setAttribute("aria-label", "저장 보고 표시 형식");
            const formatLabels = { table: "Jira 표", cellText: "한 셀용 텍스트", json: "JSON" };
            for (const [value, label] of Object.entries(formatLabels)) {
                const option = el("option", label);
                option.value = value;
                formats.appendChild(option);
            }
            formats.value = report.format;
            let language = report.displayLanguage, first = 0;
            const original = button("원문", () => { language = "original"; render(); });
            const english = button("영어", () => { language = "en"; render(); });
            const preview = el("div", "", "opus-jira-export-preview");
            const count = el("span");
            const prev = button("이전 50행", () => { first -= 50; render(); });
            const next = button("다음 50행", () => { first += 50; render(); });
            const copy = button("", async () => {
                try {
                    const format = formats.value;
                    const payload = buildSavedJiraReportPayload(report, format, language);
                    await (format === "table" ? copyJiraExportPayload(payload) : copyJiraCellTextPayload(payload));
                    dashboardNotice(`저장된 보고 ${payload.rows.length}행을 복사했습니다.`);
                } catch (error) { dashboardNotice(`보고 복사 실패: ${error.message || error}`); }
            });
            copy.className = "mod-cta";
            toolbar.append(formats);
            if (report.english) toolbar.append(original, english);
            body.replaceChildren(el("p", `${jiraWeeklyPeriod(report.period)} · ${report.original.length}행 · 저장 당시 내용`), toolbar, preview);
            footer.replaceChildren(back, count, closeButton, button("다시 편집", () => editReport({ ...report, displayLanguage: language, format: formats.value })), copy);
            if (report.original.length > 50) count.before(prev), count.after(next);
            const render = () => {
                original.setAttribute("aria-pressed", String(language === "original"));
                english.setAttribute("aria-pressed", String(language === "en"));
                const format = formats.value, end = Math.min(first + 50, report.original.length);
                const payload = buildSavedJiraReportPayload(report, format, language, first, end);
                if (format === "table") preview.innerHTML = payload.html;
                else preview.replaceChildren(el("pre", payload.text, "opus-jira-export-cell-text"));
                count.textContent = `${first + 1}–${end} / ${report.original.length}행`;
                prev.disabled = first === 0; next.disabled = end >= report.original.length;
                copy.textContent = `${formatLabels[format]} 복사`;
            };
            formats.addEventListener("change", render);
            render();
            formats.focus();
        } catch (error) {
            if (!closed && version === request) body.replaceChildren(status(`보고를 열지 못했습니다: ${error.message || error}`));
        }
    }
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    document.addEventListener("keydown", handleKey, true);
    document.body.appendChild(overlay);
    closeIcon.focus();
    void list();
}

function openJiraExportModal(savedReport = null) {
    // A text selection ending outside a dialog can dispatch a click on its
    // backdrop. Only explicit controls and Escape should dismiss export editors.
    const exportFields = JIRA_EXPORT_FIELDS.slice();
    const JIRA_ENGLISH_LABEL_MAP = {
        "배포일": "Deploy Date",
        "Actual Release Date": "Actual Release Date",
        "Estimated QA Completion Date": "Estimated QA Completion Date",
        "Target QA Completion Date": "Target QA Completion Date",
        "작업예정일": "Scheduled Date",
        "마지막확인": "Last Checked",
        "업무 Priority": "Priority",
        "상태": "Status",
        "구분": "Category",
        "최근 작업일지": "Recent Work Note",
        "워킹노트": "Work Notes",
        "관련 문서": "Related Documents",
        "테스트 문서": "Test Documents",
        "BS 번역본": "BS Translation",
        "Jira 댓글": "Jira Comments",
        "보고자료": "Report Materials",
        "생성일": "Created Date",
        "수정일": "Updated Date",
        "ServiceNow 생성일": "ServiceNow Created",
        "ServiceNow 수정일": "ServiceNow Updated",
        "To-Do": "To-Do"
    };

    columns.forEach(col => {
        if (!exportFields.some(f => f.key === col.key)) {
            const englishLabel = JIRA_ENGLISH_LABEL_MAP[col.label] || col.label;
            exportFields.push({
                key: col.key,
                label: englishLabel !== col.label ? `${englishLabel} (${col.label})` : col.label,
                jiraLabel: englishLabel,
                value: (_task, page, _index, item) => page ? col.value(page, item) : ""
            });
        }
    });
    const exportSourceTasks = todoItems.map(task => ({ ...task }));
    const selectedTaskIds = new Set();
    activeTodoStatuses();
    const exportStatusOptions = TODO_STATUSES.filter(state => state.enabled !== false || exportSourceTasks.some(task => task.status === state.key));
    const selectedTodoStatuses = new Set(exportStatusOptions.map(state => state.key));
    const exportPlugin = app.plugins.getPlugin("servicenow-manage");
    const savedKeys = savedReport?.fields.map(field => field.key);
    for (const field of savedReport?.fields || []) {
        const index = exportFields.findIndex(item => item.key === field.key);
        if (index < 0) exportFields.push({ ...field, value: () => "" });
        else exportFields[index] = { ...exportFields[index], jiraLabel: field.label };
    }
    const fieldPreference = restoreJiraExportFields(exportFields, savedKeys ? { order: savedKeys, selected: savedKeys } : exportPlugin?.getJiraExportFields?.());
    const selectedFieldKeys = new Set(fieldPreference.selected);
    const fieldOrder = fieldPreference.order;
    let keyword = "";
    let startDate = "";
    let endDate = "";
    let dateBasis = "activity";
    let excludeCompleted = false;
    let collapseSameTicket = !savedReport;
    let translateTodoToEnglish = false;
    const jiraMemoValues = new Map();
    const jiraExportEdits = new Map();
    const jiraEnglishEdits = new Map();
    let closeActiveExportEditor = null;
    let jiraSortKey = "";
    let jiraSortDirection = "asc";
    let exportFormat = "table";
    let translationWorking = false;
    let savingWeekly = false, modalClosed = false;
    const jiraEnglishCache = new Map();
    const expandedTicketIds = new Set();
    const backdrop = document.createElement("div");
    backdrop.className = "opus-modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "opus-note-modal opus-jira-export-modal";
    backdrop.appendChild(modal);
    const header = document.createElement("div");
    header.className = "opus-note-header";
    const title = document.createElement("h4");
    title.className = "opus-note-title";
    let currentReport = savedReport;
    const reportLabel = report => report.name || new Date(report.createdAt).toLocaleString(dashboardLocaleTag(), { timeZone: "Asia/Seoul" }) + " KST";
    const updateReportTitle = () => {
        title.textContent = currentReport ? dashboardCaption("저장된 주간 보고 편집") + " · " + reportLabel(currentReport) : "Jira 주간 보고 Export";
    };
    updateReportTitle();
    const closeButton = document.createElement("button");
    closeButton.className = "opus-note-close";
    closeButton.textContent = "×";
    header.append(title, closeButton);
    modal.appendChild(header);
    const body = document.createElement("div");
    body.className = "opus-jira-export-body";
    const taskPanel = document.createElement("section");
    taskPanel.className = "opus-jira-export-panel";
    taskPanel.innerHTML = '<h4>1. 티켓 및 To-Do 선택</h4>';
    const exportGroup = exportPlugin?.ticketGroupFilter?.(taskPanel, settings.ticketGroup, () => renderTasks());
    const taskSearch = document.createElement("input");
    taskSearch.type = "search";
    taskSearch.className = "opus-jira-export-search";
    taskSearch.placeholder = "티켓 번호 또는 할 일 검색";
    const filters = document.createElement("div");
    filters.className = "opus-jira-export-filters";
    const basisLabel = document.createElement("label");
    basisLabel.textContent = "기간 기준";
    const basisSelect = document.createElement("select");
    [
        ["activity", "업무 활동일"],
        ["created", "To-Do 등록일"],
        ["due", "완료 예정일"],
        ["completed", "완료일"]
    ].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        basisSelect.appendChild(option);
    });
    basisLabel.appendChild(basisSelect);
    const dateRange = document.createElement("div");
    dateRange.className = "opus-jira-export-date-range";
    const startLabel = document.createElement("label");
    startLabel.textContent = "시작일";
    const startInput = document.createElement("input");
    startInput.type = "date";
    startLabel.appendChild(startInput);
    const endLabel = document.createElement("label");
    endLabel.textContent = "종료일";
    const endInput = document.createElement("input");
    endInput.type = "date";
    endLabel.appendChild(endInput);
    dateRange.append(startLabel, endLabel);
    const period = document.createElement("div");
    period.className = "opus-jira-export-period";
    const resetDates = document.createElement("button");
    resetDates.type = "button";
    resetDates.textContent = dashboardCaption("날짜 초기화");
    period.append(basisLabel, resetDates);
    const completedToggle = document.createElement("label");
    completedToggle.className = "opus-jira-export-completed-toggle";
    const completedCheckbox = document.createElement("input");
    completedCheckbox.type = "checkbox";
    completedToggle.append(completedCheckbox, document.createTextNode("완료 태스크 제외"));
    const collapseToggle = document.createElement("label");
    collapseToggle.className = "opus-jira-export-completed-toggle";
    const collapseCheckbox = document.createElement("input");
    collapseCheckbox.type = "checkbox";
    collapseCheckbox.checked = collapseSameTicket;
    collapseToggle.append(collapseCheckbox, document.createTextNode("같은 티켓끼리 하나로 묶기"));
    const statusFilter = document.createElement("details");
    statusFilter.className = "opus-jira-export-status-filter";
    const statusSummary = document.createElement("summary");
    statusSummary.textContent = "To-Do Status · 전체";
    const statusOptions = document.createElement("div");
    statusOptions.className = "opus-jira-export-status-options";
    const allStatusLabel = document.createElement("label");
    const allStatusCheckbox = document.createElement("input");
    allStatusCheckbox.type = "checkbox";
    allStatusCheckbox.checked = true;
    allStatusLabel.append(allStatusCheckbox, document.createTextNode("전체 상태"));
    statusOptions.appendChild(allStatusLabel);
    const statusCheckboxes = new Map();
    const applyStatusFilter = () => {
        allStatusCheckbox.checked = selectedTodoStatuses.size === exportStatusOptions.length;
        allStatusCheckbox.indeterminate = selectedTodoStatuses.size > 0 && !allStatusCheckbox.checked;
        statusSummary.textContent = allStatusCheckbox.checked ? "To-Do Status · 전체"
            : `To-Do Status · ${selectedTodoStatuses.size}개 선택`;
        renderTasks();
    };
    for (const state of exportStatusOptions) {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.dataset.jiraTodoStatus = state.key;
        checkbox.addEventListener("change", () => {
            checkbox.checked ? selectedTodoStatuses.add(state.key) : selectedTodoStatuses.delete(state.key);
            applyStatusFilter();
        });
        statusCheckboxes.set(state.key, checkbox);
        label.append(checkbox, document.createTextNode(`${state.icon} ${state.label}${state.enabled === false ? " (비활성)" : ""}`));
        statusOptions.appendChild(label);
    }
    allStatusCheckbox.addEventListener("change", () => {
        for (const [key, checkbox] of statusCheckboxes) {
            checkbox.checked = allStatusCheckbox.checked;
            checkbox.checked ? selectedTodoStatuses.add(key) : selectedTodoStatuses.delete(key);
        }
        applyStatusFilter();
    });
    statusFilter.append(statusSummary, statusOptions);
    filters.append(period, dateRange, statusFilter, completedToggle, collapseToggle);
    const taskSelectionActions = document.createElement("div");
    taskSelectionActions.className = "opus-jira-export-task-actions";
    taskSelectionActions.setAttribute("role", "group");
    const selectionScope = document.createElement("small");
    selectionScope.textContent = dashboardCaption("현재 필터 결과");
    taskSelectionActions.setAttribute("aria-label", selectionScope.textContent);
    const selectAllTasks = document.createElement("button");
    selectAllTasks.type = "button";
    selectAllTasks.textContent = dashboardCaption("전체 선택");
    const clearAllTasks = document.createElement("button");
    clearAllTasks.type = "button";
    clearAllTasks.textContent = dashboardCaption("전체 해제");
    taskSelectionActions.append(selectionScope, selectAllTasks, clearAllTasks);
    const taskList = document.createElement("div");
    taskList.className = "opus-jira-export-task-list";
    taskPanel.append(taskSearch, filters, taskSelectionActions, taskList);
    const fieldPanel = document.createElement("section");
    fieldPanel.className = "opus-jira-export-panel";
    fieldPanel.innerHTML = '<h4>2. 필드 선택 및 순서</h4>';
    const translationBox = document.createElement("div");
    translationBox.className = "opus-jira-export-translation";
    const translationLabel = document.createElement("label");
    const translationCheckbox = document.createElement("input");
    translationCheckbox.type = "checkbox";
    translationLabel.append(translationCheckbox, document.createTextNode("선택한 To-Do와 임시 메모를 영어로 번역"));
    const translationHelp = document.createElement("small");
    translationHelp.textContent = "To-Do 제목·상세 내용 또는 임시 메모를 선택하면 Export 결과만 영어로 번역합니다. 원본 노트는 변경하지 않습니다.";
    translationBox.append(translationLabel, translationHelp);
    const fieldsEl = document.createElement("div");
    fieldsEl.className = "opus-jira-export-fields";
    fieldPanel.append(translationBox, fieldsEl);
    const previewPanel = document.createElement("section");
    previewPanel.className = "opus-jira-export-panel opus-jira-export-preview-panel";
    const previewHeading = document.createElement("div");
    previewHeading.className = "opus-jira-export-preview-heading";
    const previewTitle = document.createElement("h4");
    previewTitle.textContent = "3. 미리보기";
    const previewActions = document.createElement("div");
    previewActions.className = "opus-jira-export-preview-actions";
    const memoButton = document.createElement("button");
    memoButton.type = "button";
    memoButton.className = "opus-jira-export-memo-button";
    memoButton.textContent = "메모 입력";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.textContent = "내용 편집";
    editButton.className = "opus-jira-edit-button";
    const jsonEditButton = document.createElement("button");
    jsonEditButton.type = "button";
    jsonEditButton.textContent = "JSON 직접 편집";
    jsonEditButton.className = "opus-jira-json-edit-button";
    const formatSelect = document.createElement("select");
    [["table", "Jira 표"], ["cellText", "한 셀용 텍스트"], ["json", "JSON"]].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        formatSelect.appendChild(option);
    });
    previewActions.append(editButton, jsonEditButton, memoButton, formatSelect);
    previewHeading.append(previewTitle, previewActions);
    previewPanel.appendChild(previewHeading);
    const sortBar = document.createElement("div");
    sortBar.className = "opus-jira-export-sort";
    const sortSelect = document.createElement("select");
    sortSelect.setAttribute("aria-label", dashboardCaption("미리보기 정렬"));
    const sortNames = new Map([["", "선택한 순서"], ["todo", "할 일 이름"], ["description", "티켓 제목"],
        ["ticket", "Ticket No."], ["dueDate", "완료 예정일"], ["createdAt", "To-Do 등록일"], ["status", "To-Do Status"]]);
    for (const field of exportFields) {
        if (field.key !== "number" && !sortNames.has(field.key)) sortNames.set(field.key, field.label);
    }
    for (const [key, label] of sortNames) {
        const option = document.createElement("option");
        option.value = key;
        option.textContent = dashboardCaption(label);
        sortSelect.appendChild(option);
    }
    const directionButton = document.createElement("button");
    directionButton.type = "button";
    sortBar.append(document.createTextNode(dashboardCaption("정렬")), sortSelect, directionButton);
    const removeSelect = document.createElement("select");
    removeSelect.setAttribute("aria-label", dashboardCaption("미리보기에서 빼기"));
    sortBar.appendChild(removeSelect);
    previewPanel.appendChild(sortBar);
    function changeSort(key) {
        const next = key === "number" ? "" : key;
        jiraSortDirection = next && next === jiraSortKey && jiraSortDirection === "asc" ? "desc" : "asc";
        jiraSortKey = next;
        renderPreview();
    }
    sortSelect.addEventListener("change", () => changeSort(sortSelect.value));
    directionButton.addEventListener("click", () => changeSort(jiraSortKey));
    const editHelp = document.createElement("p");
    editHelp.className = "opus-jira-edit-help";
    editHelp.textContent = "셀 더블클릭 또는 내용 편집 · 수정값은 현재 Export에만 적용됩니다. 원본 노트는 변경하지 않습니다. 미리보기는 최대 30행입니다.";
    previewPanel.appendChild(editHelp);
    const preview = document.createElement("div");
    preview.className = "opus-jira-export-preview";
    previewPanel.appendChild(preview);
    body.append(taskPanel, fieldPanel, previewPanel);
    modal.appendChild(body);
    const actions = document.createElement("div");
    actions.className = "opus-todo-create-actions";
    const summary = document.createElement("span");
    summary.style.marginRight = "auto";
    const cancelButton = document.createElement("button");
    cancelButton.textContent = "닫기";
    const copyButton = document.createElement("button");
    copyButton.className = "mod-cta";
    copyButton.textContent = "Jira 표 복사";
    const archiveButton = document.createElement("button");
    archiveButton.textContent = "저장된 주간 보고";
    archiveButton.addEventListener("click", () => openJiraWeeklyReportArchive(archiveButton));
    const saveWeeklyButton = document.createElement("button");
    saveWeeklyButton.textContent = "주간 보고 저장";
    const saveAsButton = document.createElement("button");
    saveAsButton.textContent = dashboardCaption("다른 이름으로 저장");
    actions.append(summary, archiveButton, cancelButton, saveAsButton, saveWeeklyButton, copyButton);
    modal.appendChild(actions);

    const orderedFields = () => fieldOrder.map(key => exportFields.find(field => field.key === key)).filter(field => field && selectedFieldKeys.has(field.key));
    const persistFields = () => {
        if (savedReport) return;
        if (!exportPlugin?.saveJiraExportFields) { dashboardNotice("필드 순서를 저장하려면 ServiceNow Manage를 다시 활성화해 주세요."); return; }
        void exportPlugin.saveJiraExportFields({ order: [...fieldOrder], selected: [...selectedFieldKeys] })
            .catch(error => dashboardNotice(`Export 필드 설정을 저장하지 못했습니다: ${error.message || error}`));
    };
    function taskDate(task) {
        if (dateBasis === "created") return String(task.dateTime || "").slice(0, 10);
        if (dateBasis === "due") return String(task.dueDate || "").slice(0, 10);
        if (dateBasis === "completed") return String(task.completedAt || "").slice(0, 10);
        return String(task.status === "done" ? (task.completedAt || task.dateTime) : task.dateTime || "").slice(0, 10);
    }
    function matchesExportFilters(task) {
        if (!selectedTodoStatuses.has(task.status)) return false;
        const needle = keyword.trim().toLowerCase();
        if (needle && ![task.ticketId, task.text, task.details].some(value => String(value || "").toLowerCase().includes(needle))) return false;
        if (excludeCompleted && task.status === "done") return false;
        const date = taskDate(task);
        if (startDate && (!date || date < startDate)) return false;
        if (endDate && (!date || date > endDate)) return false;
        return true;
    }
    const filteredTasks = () => exportSourceTasks.filter(task =>
        inTicketGroup(task.ticketId, exportGroup?.value || "") && matchesExportFilters(task));
    const tasksById = new Map(exportSourceTasks.map(task => [task.id, task]));
    const selectedTasks = () => Array.from(selectedTaskIds, id => tasksById.get(id));
    function removePreviewRow(task) {
        for (const member of task.jiraExportMembers || [task]) selectedTaskIds.delete(member.id);
        const scrollTop = taskList.scrollTop;
        renderTasks();
        taskList.scrollTop = scrollTop;
        renderPreview();
    }
    function setFilteredTaskSelection(checked) {
        const matching = filteredTasks();
        for (const task of matching) {
            if (checked) selectedTaskIds.add(task.id);
            else selectedTaskIds.delete(task.id);
        }
        const scrollTop = taskList.scrollTop;
        renderTasks(matching);
        taskList.scrollTop = scrollTop;
        renderPreview();
    }
    const memoKey = task => !task.savedWeeklyRow && String(task.ticketId || "").trim() ? `ticket:${String(task.ticketId).trim()}` : jiraExportRowKey(task);
    const needsTodoTranslation = () => selectedFieldKeys.has("todo") || selectedFieldKeys.has("todoDetails") || selectedFieldKeys.has("todoResult") || selectedFieldKeys.has("todoWaitingReason") || selectedFieldKeys.has("memo");
    const translatableFieldKeys = ["todo", "todoDetails", "todoResult", "todoWaitingReason", "memo"];
    const translationKey = (field, source) => JSON.stringify([field, source]);
    const englishEditKey = (task, field, source) => JSON.stringify([jiraExportRowKey(task), field, source]);
    const sourceExportTasks = (withMemo = true) => {
        const tasks = selectedTasks().map(task => ({ ...task, jiraMemo: withMemo ? jiraMemoValues.get(memoKey(task)) || "" : "" }));
        return collapseSameTicket ? collapseJiraTasksByTicket(tasks) : tasks;
    };
    const draftExportTasks = () => sourceExportTasks().map(task => {
        const values = jiraExportDraftValues(task, jiraExportEdits, exportFields);
        const edited = Object.keys(values);
        if (jiraMemoValues.has(memoKey(task))) edited.push("memo");
        return { ...task, jiraExportValues: values, jiraEditedFields: edited };
    });
    function withEnglishValues(task, index) {
        const values = { ...task.jiraExportValues };
        const sources = Object.create(null);
        const edited = [...task.jiraEditedFields];
        for (const key of translatableFieldKeys) {
            if (!selectedFieldKeys.has(key)) continue;
            const field = exportFields.find(item => item.key === key);
            const source = sources[key] = jiraExportValue(field, task, index);
            const edit = englishEditKey(task, key, source);
            if (jiraEnglishEdits.has(edit)) edited.push(key);
            values[key] = jiraEnglishEdits.get(edit) ?? jiraEnglishCache.get(translationKey(key, source)) ?? source;
        }
        return { ...task, jiraExportValues: values, jiraExportTranslationSources: sources, jiraEditedFields: edited };
    }
    const exportTasks = () => {
        const drafts = draftExportTasks();
        const tasks = translateTodoToEnglish ? drafts.map(withEnglishValues) : drafts;
        if (!jiraSortKey || jiraSortKey === "number") return tasks;
        const field = exportFields.find(item => item.key === jiraSortKey);
        if (!field) return tasks;
        const collator = new Intl.Collator(dashboardLocaleTag(), { numeric: true, sensitivity: "base" });
        return tasks.map((task, index) => {
            let value = String(jiraExportValue(field, task, index) ?? "").trim();
            if (field.key === "todo" && task.jiraExportMembers) value = value.replace(/^1\.\s+/, "");
            if (["dueDate", "createdAt", "completedAt"].includes(field.key)) {
                value = value.split(/\r?\n/).filter(Boolean).sort()[0] || "";
            }
            return { task, index, value };
        })
            .sort((left, right) => {
                if (Boolean(left.value) !== Boolean(right.value)) return left.value ? -1 : 1;
                const compared = collator.compare(left.value, right.value);
                return (jiraSortDirection === "asc" ? compared : -compared) || left.index - right.index;
            }).map(item => item.task);
    };
    function writeExportField(task, key, value) {
        if (key === "number") return;
        if (translateTodoToEnglish && Object.prototype.hasOwnProperty.call(task.jiraExportTranslationSources || {}, key)) {
            // A Korean memo entered in the English preview is new source text.
            // English corrections still belong to the current source only.
            if (key === "memo" && /[가-힣]/u.test(value)) {
                jiraMemoValues.set(memoKey(task), value);
                return;
            }
            jiraEnglishEdits.set(englishEditKey(task, key, task.jiraExportTranslationSources[key]), value);
            return;
        }
        if (key === "memo") { jiraMemoValues.set(memoKey(task), value); return; }
        const rowKey = jiraExportRowKey(task);
        jiraExportEdits.set(rowKey, { ...jiraExportEdits.get(rowKey), [key]: value });
        // Do not erase individual edits hidden by the current selection/filter.
        if (task.jiraExportGroupId) for (const member of task.jiraExportMembers || []) {
            if (`ticket:${String(member.ticketId || "").trim()}` !== task.jiraExportGroupId) continue;
            const memberKey = jiraExportRowKey(member), previous = jiraExportEdits.get(memberKey);
            if (!previous || !Object.prototype.hasOwnProperty.call(previous, key)) continue;
            const next = { ...previous }; delete next[key];
            Object.keys(next).length ? jiraExportEdits.set(memberKey, next) : jiraExportEdits.delete(memberKey);
        }
    }
    function syncTranslationOption() {
        const visible = needsTodoTranslation();
        translationBox.style.display = visible ? "grid" : "none";
        if (!visible) {
            translateTodoToEnglish = false;
            translationCheckbox.checked = false;
        }
    }
    async function ensureEnglishTranslations() {
        if (!translateTodoToEnglish || !needsTodoTranslation()) return true;
        const plugin = app.plugins.getPlugin("servicenow-manage");
        if (typeof plugin?.translateTextForExport !== "function") {
            dashboardNotice("ServiceNow Manage 또는 Translate 플러그인을 다시 활성화한 뒤 시도해 주세요.");
            return false;
        }
        translationWorking = true;
        translationBox.classList.add("is-working");
        translationCheckbox.disabled = true;
        copyButton.disabled = true;
        translationHelp.textContent = "영어 번역 중입니다. 선택한 To-Do 수에 따라 시간이 걸릴 수 있습니다.";
        try {
            const pending = new Map();
            for (const [index, task] of draftExportTasks().entries()) {
                const targets = translatableFieldKeys.map(key => [key, jiraExportValue(exportFields.find(field => field.key === key), task, index)]);
                for (const [field, source] of targets) {
                    if (!source || !selectedFieldKeys.has(field) || jiraEnglishEdits.has(englishEditKey(task, field, source))) continue;
                    const key = translationKey(field, source);
                    if (!jiraEnglishCache.has(key)) pending.set(key, source);
                }
            }
            if (pending.size && plugin.isCliTranslationEngine?.()) {
                const entries = [...pending];
                let incomplete = false;
                await plugin.translateCliItems(entries.map(([, source]) => source), "en", { isCurrent: () => backdrop.isConnected,
                    onBatch: rows => {
                        for (const row of rows) {
                            if (row.error) incomplete = true;
                            else jiraEnglishCache.set(entries[row.index][0], row.value);
                        }
                    } });
                if (incomplete || entries.some(([key]) => !jiraEnglishCache.has(key))) throw Error("일부 항목의 번역 결과가 없습니다. 확인된 번역은 유지했습니다.");
            } else if (pending.size) {
                const progress = plugin.startTranslationProgress?.(pending.size);
                try {
                    for (const [key, source] of pending) {
                        if (!backdrop.isConnected) return false;
                        jiraEnglishCache.set(key, await plugin.translateTextForExport(source, "en", { showProgress: false }));
                        progress?.advance();
                    }
                } finally { progress?.close(); }
            }
            translationHelp.textContent = "영어 번역이 적용되었습니다. 원본 To-Do는 변경되지 않습니다.";
            return true;
        } catch (error) {
            translationHelp.textContent = "번역을 적용하지 못했습니다. 설정의 번역 엔진을 확인해 주세요.";
            dashboardNotice(`Jira Export 영어 번역 실패: ${error.message || error}`, 9000);
            return false;
        } finally {
            translationWorking = false;
            translationBox.classList.remove("is-working");
            translationCheckbox.disabled = false;
            renderPreview();
        }
    }
    function createExportEditor(titleText, className = "") {
        closeActiveExportEditor?.();
        const overlay = document.createElement("div");
        overlay.className = "opus-modal-backdrop opus-jira-edit-backdrop";
        const dialog = document.createElement("div");
        dialog.className = `opus-note-modal opus-jira-edit-dialog ${className}`;
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
        dialog.setAttribute("aria-labelledby", "opus-jira-edit-title");
        const heading = document.createElement("div");
        heading.className = "opus-note-header";
        const title = document.createElement("h3");
        title.id = "opus-jira-edit-title";
        title.className = "opus-note-title";
        title.textContent = titleText;
        const dismiss = document.createElement("button");
        dismiss.className = "opus-note-close";
        dismiss.textContent = "×";
        dismiss.setAttribute("aria-label", "편집 취소");
        heading.append(title, dismiss);
        const content = document.createElement("div");
        content.className = "opus-jira-edit-body";
        const message = document.createElement("div");
        message.className = "opus-jira-edit-message";
        message.setAttribute("role", "alert");
        const footer = document.createElement("div");
        footer.className = "opus-jira-edit-actions";
        const cancel = document.createElement("button");
        cancel.textContent = "취소";
        const apply = document.createElement("button");
        apply.className = "mod-cta";
        apply.textContent = "Export에 적용";
        footer.append(cancel, apply);
        dialog.append(heading, content, message, footer);
        overlay.appendChild(dialog);
        const finish = () => {
            document.removeEventListener("keydown", trapKeys, true);
            overlay.remove();
            if (closeActiveExportEditor === finish) closeActiveExportEditor = null;
            if (editButton.isConnected) editButton.focus();
        };
        const trapKeys = event => {
            if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(); }
            else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopImmediatePropagation(); if (!apply.disabled) apply.click(); }
            else if (event.key === "Tab") {
                const controls = [...dialog.querySelectorAll("button, input, select, textarea")].filter(el => !el.disabled && el.getClientRects().length);
                const first = controls[0], last = controls.at(-1);
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
        };
        cancel.addEventListener("click", finish);
        dismiss.addEventListener("click", finish);
        document.addEventListener("keydown", trapKeys, true);
        closeActiveExportEditor = finish;
        document.body.appendChild(overlay);
        return { dialog, content, message, footer, apply, cancel, finish };
    }
    async function applyExportChanges(changes, editor) {
        editor.apply.disabled = true;
        for (const { task, values } of changes) for (const [key, value] of Object.entries(values)) writeExportField(task, key, value);
        editor.finish();
        if (translateTodoToEnglish && !await ensureEnglishTranslations()) return;
        renderPreview();
        dashboardNotice("수정 내용을 현재 Export에 적용했습니다. 원본 노트는 변경하지 않습니다.");
    }
    function openExportCellEditor(requestedRow, requestedField) {
        if (translationWorking) return;
        const tasks = exportTasks(), fields = orderedFields().filter(field => field.key !== "number");
        if (!tasks.length || !fields.length) return;
        const editor = createExportEditor("Jira Export 내용 편집");
        const search = document.createElement("input");
        search.type = "search";
        search.placeholder = "티켓 번호·설명 또는 업무 제목 검색";
        search.setAttribute("aria-label", "편집할 업무 검색");
        const rowSelect = document.createElement("select");
        rowSelect.setAttribute("aria-label", "편집할 업무");
        const fieldLabel = document.createElement("label");
        fieldLabel.textContent = "편집할 필드";
        const fieldSelect = document.createElement("select");
        fieldSelect.setAttribute("aria-label", "편집할 필드");
        fields.forEach(field => { const option = document.createElement("option"); option.value = field.key; option.textContent = field.label; fieldSelect.appendChild(option); });
        fieldLabel.appendChild(fieldSelect);
        const textarea = document.createElement("textarea");
        textarea.className = "opus-jira-field-input";
        textarea.setAttribute("aria-label", "Export 필드 내용");
        const help = document.createElement("p");
        help.className = "opus-jira-edit-help";
        help.textContent = "원본은 변경하지 않습니다. 빈 값·줄바꿈·Markdown도 입력할 수 있습니다. No.는 자동 번호입니다. 적용 전 다른 업무로 바꾸려면 작성 중인 값을 먼저 적용하거나 취소하세요.";
        editor.content.append(search, rowSelect, fieldLabel, textarea, help);
        const original = document.createElement("button");
        original.textContent = "원본값 불러오기";
        editor.footer.insertBefore(original, editor.cancel);
        let task = tasks.find(item => jiraExportRowKey(item) === requestedRow) || tasks[0];
        let field = fields.find(item => item.key === requestedField) || fields.find(item => item.key === "description") || fields[0];
        let initial = "";
        const rowLabel = (item, index) => {
            const ticket = jiraExportValue(exportFields.find(f => f.key === "ticket"), item, index);
            const description = jiraExportValue(exportFields.find(f => f.key === "description"), item, index);
            return `${index + 1}. ${ticket || "티켓 없음"} · ${description || item.text || "업무"}`.replace(/\s+/g, " ").slice(0, 180);
        };
        const renderRows = () => {
            const needle = search.value.trim().toLowerCase();
            rowSelect.replaceChildren();
            tasks.forEach((item, index) => {
                const label = rowLabel(item, index);
                if (needle && jiraExportRowKey(item) !== jiraExportRowKey(task) && !`${label} ${item.ticketId || ""} ${item.text || ""}`.toLowerCase().includes(needle)) return;
                const option = document.createElement("option"); option.value = jiraExportRowKey(item); option.textContent = label; rowSelect.appendChild(option);
            });
            rowSelect.value = jiraExportRowKey(task);
        };
        const loadValue = () => {
            initial = String(jiraExportValue(field, task, tasks.indexOf(task)) ?? "");
            textarea.value = initial;
            fieldSelect.value = field.key;
            renderRows();
            editor.message.textContent = "";
        };
        const canSwitch = () => {
            if (textarea.value === initial) return true;
            rowSelect.value = jiraExportRowKey(task); fieldSelect.value = field.key;
            editor.message.textContent = "작성 중인 값이 있습니다. 먼저 Export에 적용하거나 취소한 뒤 다른 항목을 선택해 주세요.";
            return false;
        };
        search.addEventListener("input", renderRows);
        rowSelect.addEventListener("change", () => { if (canSwitch()) { task = tasks.find(item => jiraExportRowKey(item) === rowSelect.value) || task; loadValue(); } });
        fieldSelect.addEventListener("change", () => { if (canSwitch()) { field = fields.find(item => item.key === fieldSelect.value) || field; loadValue(); } });
        textarea.addEventListener("input", () => { editor.message.textContent = ""; });
        original.addEventListener("click", () => {
            const originals = sourceExportTasks(false), source = originals.find(item => jiraExportRowKey(item) === jiraExportRowKey(task));
            if (source) textarea.value = String(source.savedWeeklyRow?.[field.key] ?? jiraExportValue(field, source, originals.indexOf(source)) ?? "");
            textarea.focus();
        });
        editor.apply.addEventListener("click", () => applyExportChanges([{ task, values: textarea.value === initial ? {} : { [field.key]: textarea.value } }], editor));
        loadValue();
        textarea.focus();
    }
    function openExportJsonEditor() {
        if (translationWorking) return;
        const tasks = exportTasks(), fields = orderedFields();
        if (!tasks.length) return;
        let initial;
        try { initial = buildJiraEditableJson(tasks, fields); } catch (error) { dashboardNotice(error.message); return; }
        const editor = createExportEditor("Jira Export JSON 편집", "opus-jira-json-dialog");
        const help = document.createElement("p");
        help.className = "opus-jira-edit-help";
        help.textContent = `현재 선택한 ${tasks.length}행 전체를 편집합니다. No.와 행 순서는 유지하세요. 필드 선택에서 제외한 No.는 최종 복사에 포함되지 않습니다. 값은 표와 같은 텍스트로 적용하며, 업무·필드 추가/삭제는 왼쪽 선택에서 변경합니다.`;
        const textarea = document.createElement("textarea");
        textarea.className = "opus-jira-json-input";
        textarea.setAttribute("aria-label", "Export JSON 편집");
        textarea.spellcheck = false;
        textarea.value = initial;
        editor.content.append(help, textarea);
        editor.apply.addEventListener("click", () => {
            try {
                const parsed = parseJiraEditableJson(textarea.value, tasks, fields);
                const changes = parsed.map(({ task, index, values }) => ({ task, values: Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== String(jiraExportValue(exportFields.find(field => field.key === key), task, index) ?? ""))) }));
                applyExportChanges(changes, editor);
            } catch (error) { editor.message.textContent = error.message; textarea.focus(); }
        });
        textarea.addEventListener("input", () => { editor.message.textContent = ""; });
        textarea.focus();
    }
    function openMemoEditor() {
        const tasks = exportTasks();
        const ticketField = exportFields.find(field => field.key === "ticket");
        const displayedTicket = task => jiraExportValue(ticketField, task, 0) || "티켓 없음";
        const uniqueTasks = [];
        const seen = new Set();
        tasks.forEach(task => {
            const key = memoKey(task);
            if (!key || seen.has(key)) return;
            seen.add(key);
            uniqueTasks.push(task);
        });
        if (!uniqueTasks.length) {
            dashboardNotice("메모를 입력할 티켓을 먼저 선택해 주세요.");
            return;
        }
        let selectedKey = memoKey(uniqueTasks[0]);
        const memoBackdrop = document.createElement("div");
        memoBackdrop.className = "opus-modal-backdrop opus-jira-memo-backdrop";
        const memoDialog = document.createElement("div");
        memoDialog.className = "opus-note-modal opus-jira-memo-dialog";
        const header = document.createElement("div");
        header.className = "opus-note-header";
        const title = document.createElement("h3");
        title.className = "opus-note-title";
        title.textContent = "Jira Export 메모 입력";
        const closeMemo = document.createElement("button");
        closeMemo.className = "opus-note-close";
        closeMemo.textContent = "×";
        header.append(title, closeMemo);
        const memoBody = document.createElement("div");
        memoBody.className = "opus-jira-memo-body";
        const ticketSearch = document.createElement("input");
        ticketSearch.type = "search";
        ticketSearch.className = "opus-jira-memo-ticket-search";
        ticketSearch.placeholder = "티켓 번호 또는 Description 검색";
        const ticketSelect = document.createElement("select");
        ticketSelect.className = "opus-jira-memo-ticket-select";
        const editor = document.createElement("div");
        editor.className = "opus-jira-memo-editor";
        const editorLabel = document.createElement("div");
        editorLabel.className = "opus-jira-memo-editor-label";
        const textarea = document.createElement("textarea");
        textarea.placeholder = "회의에서 공유할 메모를 입력하세요.";
        const help = document.createElement("div");
        help.className = "opus-jira-memo-help";
        help.textContent = "입력 즉시 현재 Export에 임시 반영됩니다. ‘확인’을 눌러 미리보기를 확인하세요. 원본 노트에는 저장되지 않습니다.";
        const memoStatus = document.createElement("div");
        memoStatus.className = "opus-jira-memo-status";
        memoStatus.setAttribute("role", "status");
        memoStatus.setAttribute("aria-live", "polite");
        const syncMemoStatus = () => {
            memoStatus.textContent = textarea.value.trim() ? `현재 Export에 임시 반영됨 · ${textarea.value.length}자` : "현재 티켓에 입력된 메모가 없습니다.";
        };
        editor.append(editorLabel, textarea, memoStatus, help);
        memoBody.append(ticketSearch, ticketSelect, editor);
        const memoActions = document.createElement("div");
        memoActions.className = "opus-jira-memo-actions";
        const memoConfirm = document.createElement("button");
        memoConfirm.type = "button";
        memoConfirm.className = "mod-cta";
        memoConfirm.textContent = "확인";
        memoActions.appendChild(memoConfirm);
        memoDialog.append(header, memoBody, memoActions);
        memoBackdrop.appendChild(memoDialog);
        const closeEditor = () => { memoBackdrop.remove(); renderPreview(); };
        const selectTask = task => {
            selectedKey = memoKey(task);
            editorLabel.textContent = `${displayedTicket(task)} · ${task.text || "업무"} 메모`;
            textarea.value = jiraMemoValues.get(selectedKey) || "";
            syncMemoStatus();
            ticketSelect.value = selectedKey;
            textarea.focus();
        };
        const descriptionField = exportFields.find(field => field.key === "description");
        const taskSearchText = task => [displayedTicket(task), task.ticketId, task.text, descriptionField ? jiraExportValue(descriptionField, task, 0) : ""].join(" ").toLowerCase();
        const renderMemoTickets = () => {
            const needle = ticketSearch.value.trim().toLowerCase();
            const visibleTasks = uniqueTasks.filter(task => !needle || taskSearchText(task).includes(needle));
            ticketSelect.innerHTML = "";
            visibleTasks.forEach(task => {
                const key = memoKey(task);
                const option = document.createElement("option");
                option.value = key;
                const description = descriptionField ? jiraExportValue(descriptionField, task, 0) : "";
                option.textContent = `${displayedTicket(task)} · ${description || task.text || "업무"}`.replace(/\s+/g, " ");
                ticketSelect.appendChild(option);
            });
            if (!visibleTasks.length) {
                const option = document.createElement("option");
                option.textContent = "일치하는 티켓이 없습니다.";
                option.disabled = true;
                ticketSelect.appendChild(option);
                textarea.disabled = true;
                editorLabel.textContent = "검색 결과 없음";
                memoStatus.textContent = "다른 검색어로 티켓을 선택해 주세요. 입력한 메모는 유지됩니다.";
                return;
            }
            textarea.disabled = false;
            const nextTask = visibleTasks.find(task => memoKey(task) === selectedKey) || visibleTasks[0];
            selectTask(nextTask);
        };
        ticketSearch.addEventListener("input", renderMemoTickets);
        ticketSelect.addEventListener("change", () => {
            const task = uniqueTasks.find(item => memoKey(item) === ticketSelect.value);
            if (task) selectTask(task);
        });
        textarea.addEventListener("input", () => {
            jiraMemoValues.set(selectedKey, textarea.value);
            syncMemoStatus();
            renderPreview();
        });
        memoConfirm.addEventListener("click", async () => {
            memoConfirm.disabled = true;
            closeEditor();
            if (translateTodoToEnglish && !await ensureEnglishTranslations()) return;
            dashboardNotice("메모 변경 사항을 현재 Jira Export에 반영했습니다. 원본 노트에는 저장하지 않습니다.");
        });
        closeMemo.addEventListener("click", closeEditor);
        document.body.appendChild(memoBackdrop);
        renderMemoTickets();
    }
    function syncFilterActions(matching) {
        resetDates.disabled = !startDate && !endDate;
        selectAllTasks.disabled = matching.every(task => selectedTaskIds.has(task.id));
        clearAllTasks.disabled = !matching.some(task => selectedTaskIds.has(task.id));
    }
    function renderPreview() {
        syncFilterActions(filteredTasks());
        sortSelect.value = jiraSortKey;
        directionButton.disabled = !jiraSortKey;
        directionButton.textContent = dashboardCaption(jiraSortDirection === "asc" ? "↑ 오름차순" : "↓ 내림차순");
        const selected = selectedTasks();
        const tasks = exportTasks();
        const fields = orderedFields();
        // The table is capped at 30 rows. Other formats have no individual row controls.
        removeSelect.hidden = !tasks.length || (exportFormat === "table" && tasks.length <= 30 && fields.length > 0);
        removeSelect.replaceChildren();
        if (!removeSelect.hidden) {
            const placeholder = document.createElement("option");
            placeholder.textContent = dashboardCaption("미리보기에서 빼기");
            placeholder.disabled = true;
            placeholder.selected = true;
            removeSelect.appendChild(placeholder);
            tasks.forEach((task, index) => {
                const option = document.createElement("option");
                option.textContent = [index + 1, task.ticketId, String(task.text || "").split("\n")[0].slice(0, 60)].filter(Boolean).join(" · ");
                removeSelect.appendChild(option);
            });
            removeSelect.onchange = () => {
                const row = tasks[removeSelect.selectedIndex - 1];
                if (row) removePreviewRow(row);
            };
        }
        const memoCount = [...new Set(tasks.map(memoKey))].filter(key => String(jiraMemoValues.get(key) || "").trim()).length;
        const editedCount = tasks.reduce((count, task) => count + new Set(task.jiraEditedFields || []).size, 0);
        const ticketCount = tasks.filter(task => String(task.ticketId || "").trim()).length;
        const generalCount = tasks.length - ticketCount;
        summary.textContent = dashboardCaption(collapseSameTicket
            ? `선택 ${selected.length}개 · 티켓 ${ticketCount}건 · 일반 업무 ${generalCount}건 · 필드 ${fields.length}개`
            : `선택 ${tasks.length}개 · 필드 ${fields.length}개`);
        if (selectedFieldKeys.has("memo")) summary.textContent += dashboardCaption(` · 메모 ${memoCount}건`);
        if (editedCount) summary.textContent += dashboardCaption(` · Export 수정 ${editedCount}칸`);
        copyButton.disabled = translationWorking || savingWeekly || !tasks.length || !fields.length;
        saveWeeklyButton.disabled = copyButton.disabled;
        saveAsButton.disabled = copyButton.disabled;
        saveWeeklyButton.textContent = savingWeekly ? "주간 보고 저장 중…" : currentReport ? dashboardCaption("저장") : "주간 보고 저장";
        saveWeeklyButton.classList.toggle("mod-cta", Boolean(currentReport));
        copyButton.classList.toggle("mod-cta", !currentReport);
        editButton.disabled = translationWorking || !tasks.length || !fields.some(field => field.key !== "number");
        jsonEditButton.style.display = exportFormat === "json" ? "" : "none";
        jsonEditButton.disabled = editButton.disabled;
        memoButton.style.display = selectedFieldKeys.has("memo") ? "" : "none";
        memoButton.disabled = translationWorking || !tasks.length;
        memoButton.classList.toggle("has-memo", memoCount > 0);
        memoButton.textContent = memoCount ? `메모 입력 · ${memoCount}건` : "메모 입력";
        if (!tasks.length || !fields.length) {
            preview.innerHTML = '<div class="opus-jira-export-empty">To-Do와 필드를 선택해 주세요.</div>';
        } else if (exportFormat === "cellText") {
            const pre = document.createElement("pre");
            pre.className = "opus-jira-export-cell-text";
            pre.textContent = buildJiraCellTextPayload(tasks.slice(0, 30), fields).text;
            pre.addEventListener("dblclick", () => openExportCellEditor());
            preview.replaceChildren(pre);
        } else if (exportFormat === "json") {
            const pre = document.createElement("pre");
            pre.className = "opus-jira-export-cell-text";
            pre.textContent = buildJiraJsonPayload(tasks.slice(0, 30), fields).text;
            pre.addEventListener("dblclick", () => openExportCellEditor());
            preview.replaceChildren(pre);
        } else {
            preview.innerHTML = buildJiraExportPayload(tasks.slice(0, 30), fields).html;
            preview.querySelector("table").classList.add("has-row-actions");
            preview.querySelectorAll("tbody tr").forEach((row, index) => {
                const task = tasks[index];
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "opus-jira-remove-row";
                const ticket = jiraExportValue(exportFields.find(field => field.key === "ticket"), task, index);
                const hasTicket = Boolean(String(ticket ?? "").trim());
                row.querySelector('[data-jira-field="ticket"]')?.classList.toggle("is-ticketless", !hasTicket);
                remove.title = dashboardCaption("미리보기에서 빼기") + " · #" + (index + 1) + " · " + (hasTicket ? ticket : dashboardCaption("티켓번호 없음"));
                remove.setAttribute("aria-label", remove.title);
                remove.addEventListener("click", () => removePreviewRow(task));
                remove.addEventListener("keydown", event => event.stopPropagation());
                row.cells[0].prepend(remove);
                row.dataset.jiraRow = jiraExportRowKey(tasks[index]);
                row.querySelectorAll("td[data-jira-field]").forEach(cell => {
                    const key = cell.dataset.jiraField;
                    if (key === "number") { cell.title = "자동 번호"; return; }
                    cell.classList.add("is-editable");
                    cell.classList.toggle("is-edited", tasks[index].jiraEditedFields.includes(key));
                    cell.tabIndex = 0;
                    cell.title = "더블클릭 또는 Enter로 Export 전용 편집";
                    cell.setAttribute("aria-label", `${index + 1}행 ${fields.find(field => field.key === key)?.label || key} 편집`);
                    const edit = () => openExportCellEditor(jiraExportRowKey(tasks[index]), key);
                    cell.addEventListener("dblclick", edit);
                    cell.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === "F2") { event.preventDefault(); edit(); } });
                });
            });
            preview.querySelectorAll("th[data-jira-field]").forEach(th => {
                const key = th.dataset.jiraField;
                th.classList.add("opus-jira-sortable-header");
                th.title = "클릭하여 이 필드로 정렬";
                if (jiraSortKey === key) th.dataset.sortDirection = jiraSortDirection;
                th.addEventListener("click", () => changeSort(key));
            });
        }
    }
    function renderFields() {
        fieldsEl.innerHTML = "";
        fieldOrder.forEach((key, index) => {
            const field = exportFields.find(item => item.key === key);
            const row = document.createElement("div");
            row.className = "opus-jira-export-field";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = selectedFieldKeys.has(key);
            checkbox.addEventListener("change", () => {
                checkbox.checked ? selectedFieldKeys.add(key) : selectedFieldKeys.delete(key);
                persistFields();
                syncTranslationOption();
                renderPreview();
            });
            const label = document.createElement("span");
            label.textContent = field.label;
            const up = document.createElement("button");
            up.textContent = "↑";
            up.disabled = index === 0;
            const down = document.createElement("button");
            down.textContent = "↓";
            down.disabled = index === fieldOrder.length - 1;
            up.setAttribute("aria-label", `${field.label} 위로 이동`);
            down.setAttribute("aria-label", `${field.label} 아래로 이동`);
            up.addEventListener("click", () => { [fieldOrder[index - 1], fieldOrder[index]] = [fieldOrder[index], fieldOrder[index - 1]]; persistFields(); renderFields(); renderPreview(); });
            down.addEventListener("click", () => { [fieldOrder[index], fieldOrder[index + 1]] = [fieldOrder[index + 1], fieldOrder[index]]; persistFields(); renderFields(); renderPreview(); });
            row.append(checkbox, label, up, down);
            fieldsEl.appendChild(row);
        });
    }
    function renderTasks(matching = filteredTasks()) {
        syncFilterActions(matching);
        taskList.innerHTML = "";
        const groups = new Map();
        matching.forEach(task => {
            const ticket = String(task.ticketId || "").trim(), key = ticket ? `ticket:${ticket}` : jiraExportRowKey(task);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(task);
        });
        for (const [groupKey, tasks] of groups) {
            const ticketId = String(tasks[0].ticketId || "").trim();
            const groupLabel = ticketId || `티켓 없음 · ${tasks[0].text || "업무"}`;
            const group = document.createElement("div");
            group.className = "opus-jira-export-ticket";
            const ticketHeader = document.createElement("div");
            ticketHeader.className = "opus-jira-export-ticket-header";
            const ticketCheckbox = document.createElement("input");
            ticketCheckbox.type = "checkbox";
            ticketCheckbox.title = `${groupLabel} To-Do 전체 선택`;
            const ticketToggle = document.createElement("button");
            ticketToggle.type = "button";
            ticketToggle.className = "opus-jira-export-ticket-toggle";
            const chevron = document.createElement("span");
            chevron.className = "opus-jira-export-ticket-chevron";
            const ticketText = document.createElement("span");
            ticketText.textContent = `${groupLabel} · ${tasks.length}개`;
            ticketToggle.append(chevron, ticketText);
            ticketHeader.append(ticketCheckbox, ticketToggle);
            group.appendChild(ticketHeader);
            const taskChildren = document.createElement("div");
            taskChildren.className = "opus-jira-export-ticket-tasks";
            const syncExpanded = () => {
                const expanded = expandedTicketIds.has(groupKey);
                taskChildren.classList.toggle("is-collapsed", !expanded);
                chevron.textContent = expanded ? "▼" : "▶";
                ticketToggle.setAttribute("aria-expanded", String(expanded));
                ticketToggle.title = expanded ? `${groupLabel} To-Do 접기` : `${groupLabel} To-Do 펼치기`;
            };
            ticketToggle.addEventListener("click", () => {
                expandedTicketIds.has(groupKey) ? expandedTicketIds.delete(groupKey) : expandedTicketIds.add(groupKey);
                syncExpanded();
            });
            const children = [];
            const syncTicket = () => {
                ticketCheckbox.checked = tasks.every(task => selectedTaskIds.has(task.id));
                ticketCheckbox.indeterminate = !ticketCheckbox.checked && tasks.some(task => selectedTaskIds.has(task.id));
            };
            tasks.forEach(task => {
                const row = document.createElement("div");
                row.className = "opus-jira-export-task-row";
                const label = document.createElement("label");
                label.className = "opus-jira-export-task";
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.checked = selectedTaskIds.has(task.id);
                const text = document.createElement("span");
                text.className = "opus-jira-export-task-text";
                text.textContent = `[${JIRA_EXPORT_STATUS[task.status]}] ${task.text}`;
                checkbox.addEventListener("change", () => { checkbox.checked ? selectedTaskIds.add(task.id) : selectedTaskIds.delete(task.id); syncTicket(); renderPreview(); });
                children.push(checkbox);
                label.append(checkbox, text);
                row.appendChild(label);
                if (text.textContent.length > 90) {
                    const more = document.createElement("button");
                    more.type = "button";
                    more.className = "opus-jira-export-task-more";
                    more.textContent = "더 보기";
                    more.addEventListener("click", () => {
                        const expanded = row.classList.toggle("expanded");
                        more.textContent = expanded ? "접기" : "더 보기";
                    });
                    row.appendChild(more);
                }
                taskChildren.appendChild(row);
            });
            ticketCheckbox.addEventListener("change", () => { tasks.forEach(task => ticketCheckbox.checked ? selectedTaskIds.add(task.id) : selectedTaskIds.delete(task.id)); children.forEach(box => { box.checked = ticketCheckbox.checked; }); ticketCheckbox.indeterminate = false; renderPreview(); });
            syncTicket();
            syncExpanded();
            group.appendChild(taskChildren);
            taskList.appendChild(group);
        }
        if (!groups.size) taskList.innerHTML = '<div class="opus-jira-export-empty">검색 결과가 없습니다.</div>';
    }
    function close() {
        modalClosed = true;
        closeActiveExportEditor?.();
        document.removeEventListener("keydown", keyHandler);
        document.querySelectorAll(".opus-jira-memo-backdrop").forEach(element => element.remove());
        backdrop.remove();
    }
    function keyHandler(event) {
        if (event.key !== "Escape") return;
        const editors = document.querySelectorAll(".opus-jira-export-modal");
        if (editors[editors.length - 1] !== modal) return;
        const memoBackdrop = document.querySelector(".opus-jira-memo-backdrop");
        if (memoBackdrop) { memoBackdrop.remove(); renderPreview(); return; }
        close();
    }
    closeButton.addEventListener("click", close);
    cancelButton.addEventListener("click", close);
    document.addEventListener("keydown", keyHandler);
    selectAllTasks.addEventListener("click", () => setFilteredTaskSelection(true));
    clearAllTasks.addEventListener("click", () => setFilteredTaskSelection(false));
    taskSearch.addEventListener("input", () => { keyword = taskSearch.value; renderTasks(); });
    basisSelect.addEventListener("change", () => { dateBasis = basisSelect.value; renderTasks(); });
    startInput.addEventListener("change", () => { startDate = startInput.value; renderTasks(); });
    endInput.addEventListener("change", () => { endDate = endInput.value; renderTasks(); });
    resetDates.addEventListener("click", () => {
        startDate = endDate = "";
        for (const input of [startInput, endInput]) {
            input.value = "";
            // The localized date caption listens for input, not programmatic value changes.
            input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
        }
        renderTasks();
    });
    completedCheckbox.addEventListener("change", () => { excludeCompleted = completedCheckbox.checked; renderTasks(); });
    collapseCheckbox.addEventListener("change", () => { collapseSameTicket = collapseCheckbox.checked; renderPreview(); });
    memoButton.addEventListener("click", openMemoEditor);
    editButton.addEventListener("click", () => openExportCellEditor());
    jsonEditButton.addEventListener("click", openExportJsonEditor);
    formatSelect.addEventListener("change", () => {
        exportFormat = formatSelect.value;
        copyButton.textContent = exportFormat === "cellText" ? "한 셀용 텍스트 복사" : exportFormat === "json" ? "JSON 복사" : "Jira 표 복사";
        renderPreview();
    });
    translationCheckbox.addEventListener("change", async () => {
        translateTodoToEnglish = translationCheckbox.checked;
        if (translateTodoToEnglish) await ensureEnglishTranslations();
        else {
            translationHelp.textContent = "To-Do 제목·상세 내용 또는 임시 메모를 선택하면 Export 결과만 영어로 번역합니다. 원본 노트는 변경하지 않습니다.";
            renderPreview();
        }
    });
    function showWeeklySaveDialog(target) {
        const editor = createExportEditor(dashboardCaption(target ? "기존 보고서를 덮어쓸까요?" : "다른 이름으로 저장"), "opus-weekly-save");
        const input = document.createElement("input");
        if (target) {
            const label = document.createElement("strong");
            label.textContent = reportLabel(target);
            editor.content.append(label);
            if (target.english && !translateTodoToEnglish) {
                editor.content.append(document.createTextNode(dashboardCaption("번역이 없는 새 내용이 있으면 원문만 저장됩니다.")));
            }
            editor.cancel.focus();
        } else {
            input.type = "text";
            input.maxLength = 100;
            input.placeholder = dashboardCaption("보고서 이름");
            input.setAttribute("aria-label", input.placeholder);
            input.value = currentReport?.name || "";
            editor.content.append(input);
            input.focus();
            input.select();
            input.addEventListener("keydown", event => {
                if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); editor.apply.click(); }
            });
        }
        editor.apply.textContent = dashboardCaption(target ? "덮어쓰기" : "저장");
        editor.apply.addEventListener("click", () => {
            const name = input.value.trim();
            if (!target && !name) {
                editor.message.textContent = dashboardCaption("보고서 이름을 입력해 주세요.");
                input.focus();
                return;
            }
            editor.finish();
            void saveWeekly(target, name);
        });
    }
    saveAsButton.addEventListener("click", () => showWeeklySaveDialog(null));
    saveWeeklyButton.addEventListener("click", () => currentReport ? showWeeklySaveDialog(currentReport) : saveWeekly(null, ""));
    async function saveWeekly(target, name) {
        if (savingWeekly || translationWorking) return;
        if (!exportPlugin?.saveJiraWeeklyReport) { dashboardNotice("주간 보고를 저장하려면 ServiceNow Manage를 다시 활성화해 주세요."); return; }
        savingWeekly = true;
        renderPreview();
        try {
            const englishRequested = translateTodoToEnglish && needsTodoTranslation();
            if (englishRequested && !await ensureEnglishTranslations()) return;
            if (modalClosed) return;
            const fields = orderedFields(), tasks = exportTasks(), originals = draftExportTasks();
            if (!tasks.length || !fields.length) throw new Error("To-Do와 필드를 먼저 선택해 주세요.");
            let hasEnglish = false, missingEnglish = false;
            originals.forEach((task, index) => fields.forEach(field => {
                if (!translatableFieldKeys.includes(field.key)) return;
                const source = jiraExportValue(field, task, index);
                if (jiraEnglishEdits.has(englishEditKey(task, field.key, source)) || jiraEnglishCache.has(translationKey(field.key, source))) hasEnglish = true;
                else if (source) missingEnglish = true;
            }));
            if (englishRequested && (!translateTodoToEnglish || missingEnglish)) throw new Error("번역 중 보고 내용이 바뀌었습니다. 다시 저장해 주세요.");
            // Reuse a translation the user already generated, without making a
            // translation request if they switched back to the original.
            const bilingual = englishRequested || (hasEnglish && !missingEnglish);
            const englishTasks = bilingual && !englishRequested ? tasks.map(withEnglishValues) : tasks;
            const rows = captureJiraWeeklyRows(englishTasks, originals, fields);
            const saved = await exportPlugin.saveJiraWeeklyReport({
                name,
                fields: fields.map(field => ({ key: field.key, label: field.jiraLabel || field.label })),
                original: rows.original, english: bilingual ? rows.current : null,
                displayLanguage: englishRequested ? "en" : "original", format: exportFormat,
                period: { start: startDate, end: endDate, basis: dateBasis }
            }, target);
            currentReport = { ...saved, english: bilingual };
            updateReportTitle();
            dashboardNotice(`주간 보고 ${rows.original.length}행${bilingual ? " · 원문과 영어" : ""}을 저장했습니다. ‘저장된 주간 보고’에서 다시 열 수 있습니다.`);
        } catch (error) {
            dashboardNotice(`주간 보고 저장 실패: ${error.message || error}`);
        } finally {
            savingWeekly = false;
            if (!modalClosed) renderPreview();
        }
    }
    copyButton.addEventListener("click", async () => {
        try {
            if (!await ensureEnglishTranslations()) return;
            const tasks = exportTasks();
            const fields = orderedFields();
            const payload = exportFormat === "cellText"
                ? buildJiraCellTextPayload(tasks, fields)
                : exportFormat === "json" ? buildJiraJsonPayload(tasks, fields) : buildJiraExportPayload(tasks, fields);
            if (exportFormat === "cellText" || exportFormat === "json") await copyJiraCellTextPayload(payload);
            else await copyJiraExportPayload(payload);
            dashboardNotice(`${exportFormat === "cellText" ? "한 셀용 텍스트" : exportFormat === "json" ? "JSON" : "Jira 표"} ${payload.rows.length}건을 복사했습니다.`);
        } catch (error) {
            dashboardNotice(`Jira 표 복사 실패: ${error.message || error}`);
        }
    });
    if (savedReport) {
        // Archives contain final rows, not the original task IDs. Keep them independent
        // of live filters, grouping and shared per-ticket memo edits.
        let recoveredMemo = false;
        savedReport.original.forEach((row, index) => {
            const values = Object.fromEntries(savedReport.fields.map(({ key }, col) => [key, row[col]]));
            const task = { id: `saved:${savedReport.id}:${index}`, ticketId: values.ticket || "", text: values.todo || "", savedWeeklyRow: values };
            tasksById.set(task.id, task);
            selectedTaskIds.add(task.id);
            if (values.memo != null) jiraMemoValues.set(memoKey(task), values.memo);
            if (savedReport.english) savedReport.fields.forEach(({ key }, col) => {
                if (!translatableFieldKeys.includes(key)) return;
                const translated = savedReport.english[index][col];
                // Legacy reports could store a new Korean memo only in English.
                // Recover the draft without touching the archive or calling an engine on open.
                if (key === "memo" && !row[col].trim() && /[가-힣]/u.test(translated)) {
                    jiraMemoValues.set(memoKey(task), translated);
                    recoveredMemo = true;
                    return;
                }
                jiraEnglishEdits.set(englishEditKey(task, key, row[col]), translated);
            });
        });
        startInput.value = startDate = savedReport.period.start;
        endInput.value = endDate = savedReport.period.end;
        basisSelect.value = dateBasis = savedReport.period.basis;
        translationCheckbox.checked = translateTodoToEnglish = Boolean(savedReport.english && savedReport.displayLanguage === "en");
        if (recoveredMemo && translateTodoToEnglish) translationHelp.textContent = dashboardCaption("미번역 메모를 복구했습니다. 저장하거나 복사할 때 영어로 번역합니다.");
        formatSelect.value = exportFormat = savedReport.format;
        formatSelect.dispatchEvent(new Event("change"));
    }
    document.body.appendChild(backdrop);
    renderTasks();
    renderFields();
    syncTranslationOption();
    renderPreview();
    taskSearch.focus();
}

function todoCalendarDate(value) {
    const text = String(value || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isNaN(date.getTime()) ? null : date;
}

function todoCalendarKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function moveTodoCalendarAnchor(anchor, view, direction) {
    const next = new Date(anchor);
    if (view === "month") next.setMonth(next.getMonth() + direction);
    else if (view === "week") next.setDate(next.getDate() + (7 * direction));
    else next.setDate(next.getDate() + direction);
    return next;
}

function renderTodoCalendar(tasks) {
    const shell = document.createElement("section");
    shell.className = "opus-todo-calendar-shell";
    const header = document.createElement("div");
    header.className = "opus-todo-calendar-header";
    const navigation = document.createElement("div");
    navigation.className = "opus-todo-calendar-navigation";
    const previous = document.createElement("button");
    previous.type = "button";
    previous.textContent = "‹";
    previous.title = "이전 기간";
    const todayButton = document.createElement("button");
    todayButton.type = "button";
    todayButton.textContent = "오늘";
    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "›";
    next.title = "다음 기간";
    navigation.append(previous, todayButton, next);
    const title = document.createElement("strong");
    const viewSelect = document.createElement("select");
    [["month", "월"], ["week", "주"], ["day", "일"]].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = settings.todoCalendarView === value;
        viewSelect.appendChild(option);
    });
    header.append(navigation, title, viewSelect);
    shell.appendChild(header);

    const now = new Date();
    const locale = dashboardLocaleTag();
    const asDate = (date, options) => new Intl.DateTimeFormat(locale, options).format(date);
    const todayKey = todoCalendarKey(now);
    const anchor = todoCalendarDate(settings.todoCalendarAnchor) || now;
    const view = settings.todoCalendarView || "month";
    const dates = [];
    if (view === "month") {
        title.textContent = asDate(anchor, { year: "numeric", month: "long" });
        const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
        const gridStart = new Date(first);
        gridStart.setDate(1 - first.getDay());
        const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
        const total = Math.ceil((first.getDay() + last.getDate()) / 7) * 7;
        for (let index = 0; index < total; index += 1) {
            const date = new Date(gridStart);
            date.setDate(gridStart.getDate() + index);
            dates.push(date);
        }
    } else if (view === "week") {
        const start = new Date(anchor);
        start.setDate(anchor.getDate() - anchor.getDay());
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        title.textContent = `${asDate(start, { month: "short", day: "numeric" })} – ${asDate(end, { month: "short", day: "numeric" })}`;
        for (let index = 0; index < 7; index += 1) {
            const date = new Date(start);
            date.setDate(start.getDate() + index);
            dates.push(date);
        }
    } else {
        title.textContent = asDate(anchor, { year: "numeric", month: "long", day: "numeric" });
        dates.push(anchor);
    }

    const weekdays = Array.from({ length: 7 }, (_, index) => asDate(new Date(2026, 0, 4 + index), { weekday: "long" }));
    const grid = document.createElement("div");
    grid.className = `opus-todo-calendar view-${view}`;
    if (view !== "day") {
        weekdays.forEach((weekday, index) => {
            const label = document.createElement("div");
            label.className = `opus-todo-calendar-weekday day-${index}`;
            label.textContent = weekday;
            grid.appendChild(label);
        });
    }
    const tasksByDate = new Map();
    tasks.forEach(task => {
        const key = String(task.dueDate || "").slice(0, 10);
        const calendarKey = settings.todoDateBasis === "follow-up" ? String(task.followUpDate || "").slice(0, 10) : key;
        if (!calendarKey) return;
        if (!tasksByDate.has(calendarKey)) tasksByDate.set(calendarKey, []);
        tasksByDate.get(calendarKey).push(task);
    });
    dates.forEach(date => {
        const key = todoCalendarKey(date);
        const day = document.createElement("div");
        day.className = "opus-todo-calendar-day";
        if (key === todayKey) day.classList.add("is-today");
        if (view === "month" && date.getMonth() !== anchor.getMonth()) day.classList.add("is-outside");
        const dayLabel = document.createElement("div");
        dayLabel.className = "opus-todo-calendar-day-label";
        dayLabel.textContent = view === "day" ? weekdays[date.getDay()] : String(date.getDate());
        day.appendChild(dayLabel);
        let dayTasks = (tasksByDate.get(key) || []).sort((left, right) =>
            String(left.dueDate || "").localeCompare(String(right.dueDate || ""))
        );
        const sortPlugin = app.plugins?.getPlugin?.("servicenow-manage");
        if (sortPlugin?.sortTodoTasks) dayTasks = sortPlugin.sortTodoTasks(dayTasks);
        dayTasks.forEach(task => {
            const item = document.createElement("button");
            item.type = "button";
            item.className = `opus-todo-calendar-item status-${task.status}`;
            item.title = `${task.ticketId} · ${task.text}${task.status === "waiting" ? ` · ${task.waitingReason || "Pending"} · 다음 확인 ${task.followUpDate || "미지정"}` : ""}`;
            const ticket = document.createElement("span");
            ticket.textContent = task.ticketId;
            const text = document.createElement("strong");
            text.textContent = task.text;
            const time = settings.todoDateBasis === "follow-up" ? "" : String(task.dueDate || "").slice(11, 16);
            if (time) {
                const timeLabel = document.createElement("small");
                timeLabel.textContent = time;
                item.appendChild(timeLabel);
            }
            item.append(ticket, text);
            item.addEventListener("click", () => openTodoDetailModal(task));
            day.appendChild(item);
        });
        if (!dayTasks.length) {
            const empty = document.createElement("span");
            empty.className = "opus-todo-calendar-empty";
            empty.textContent = "일정 없음";
            day.appendChild(empty);
        }
        grid.appendChild(day);
    });
    shell.appendChild(grid);
    const move = direction => {
        settings.todoCalendarAnchor = todoCalendarKey(moveTodoCalendarAnchor(anchor, view, direction));
        saveSettings();
        renderTodoBoard();
    };
    previous.addEventListener("click", () => move(-1));
    next.addEventListener("click", () => move(1));
    todayButton.addEventListener("click", () => {
        settings.todoCalendarAnchor = todayKey;
        saveSettings();
        renderTodoBoard();
    });
    viewSelect.addEventListener("change", () => {
        settings.todoCalendarView = viewSelect.value;
        saveSettings();
        renderTodoBoard();
    });
    return shell;
}

function renderTodoBoard() {
    const pendingDetails = pages.filter(item => matchesTicketActivityScope(item, settings.todoSearchKeyword || "") && !item.detailsLoaded);
    if (pendingDetails.length) void Promise.all(pendingDetails.map(ensureTicketItemDetails)).then(async () => { await refreshAllTodoItems(); renderTodoBoard(); }).catch(error => console.warn("[ServiceNow Manage] To-Do 이력 읽기 실패", error));
    const activeStatuses = activeTodoStatuses();
    if (TODO_STATUSES.some(state => state.key === settings.todoQuickView && state.enabled === false)
        || (settings.todoQuickView === "follow-up" && !activeStatuses.some(state => state.key === "waiting"))) settings.todoQuickView = "all";
    todoBoardArea.innerHTML = "";

    const toolbar = document.createElement("div");
    toolbar.className = "opus-todo-board-toolbar";
    const boardFilters = document.createElement("div");
    boardFilters.className = "opus-todo-board-filters";
    const guide = document.createElement("span");
    guide.className = "opus-todo-board-guide";
    guide.textContent = "카드를 눌러 상세 내용을 확인하세요.";

    const search = document.createElement("input");
    search.className = "opus-todo-search";
    search.type = "search";
    search.placeholder = "티켓 번호 또는 할 일 검색";
    search.value = settings.todoSearchKeyword || "";
    search.addEventListener("input", () => {
        settings.todoSearchKeyword = search.value;
        const cursor = search.selectionStart;
        clearDashboardTimeout(todoSearchTimer);
        todoSearchTimer = dashboardTimeout(() => {
            saveSettings();
            resetTodoVisibleLimits();
            renderTodoBoard();
            dashboardTimeout(() => {
                const next = todoBoardArea.querySelector(".opus-todo-search");
                next?.focus();
                next?.setSelectionRange(cursor, cursor);
            }, 0);
        }, 140);
    });

    const quickView = document.createElement("select");
    quickView.className = "opus-todo-quick-view";
    [
        ["all", "전체"],
        ["open", "미완료"],
        ...activeStatuses.filter(state => state.key !== "done").map(state => [state.key, state.label]),
        ...(activeStatuses.some(state => state.key === "waiting") ? [["follow-up", dashboardCaption(`${todoStatusLabel("waiting")} · 확인 필요`)]] : []),
        ["today", "오늘까지"],
        ["overdue", "기한 지남"],
        ...activeStatuses.filter(state => state.key === "done").map(state => [state.key, state.label])
    ].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        if (activeStatuses.some(state => state.key === value) || value === "follow-up") option.setAttribute("data-no-interface-locale", "");
        option.selected = settings.todoQuickView === value;
        quickView.appendChild(option);
    });
    quickView.addEventListener("change", () => {
        settings.todoQuickView = quickView.value;
        saveSettings();
        resetTodoVisibleLimits();
        renderTodoBoard();
    });

    const dateFilter = document.createElement("div");
    dateFilter.className = "opus-todo-date-filter";
    const dateBasis = document.createElement("select");
    [
        ["created", "등록일"],
        ["due", "완료 예정일"],
        ["completed", "완료일"],
        ["follow-up", "다음 확인일"]
    ].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = settings.todoDateBasis === value;
        dateBasis.appendChild(option);
    });
    const dateFrom = document.createElement("input");
    dateFrom.type = "date";
    dateFrom.title = "시작일";
    dateFrom.value = settings.todoDateFrom || "";
    const dateSeparator = document.createElement("span");
    dateSeparator.className = "opus-todo-date-separator";
    dateSeparator.textContent = "~";
    const dateTo = document.createElement("input");
    dateTo.type = "date";
    dateTo.title = "종료일";
    dateTo.value = settings.todoDateTo || "";
    const clearDate = document.createElement("button");
    clearDate.className = "opus-todo-date-clear";
    clearDate.textContent = "날짜 지우기";
    const updateDateFilter = () => {
        settings.todoDateBasis = dateBasis.value;
        settings.todoDateFrom = dateFrom.value;
        settings.todoDateTo = dateTo.value;
        saveSettings();
        resetTodoVisibleLimits();
        renderTodoBoard();
    };
    dateBasis.addEventListener("change", updateDateFilter);
    dateFrom.addEventListener("change", updateDateFilter);
    dateTo.addEventListener("change", updateDateFilter);
    clearDate.addEventListener("click", () => {
        settings.todoDateFrom = "";
        settings.todoDateTo = "";
        saveSettings();
        resetTodoVisibleLimits();
        renderTodoBoard();
    });
    dateFilter.append(dateBasis, dateFrom, dateSeparator, dateTo, clearDate);
    boardFilters.append(search, quickView, dateFilter, guide);
    toolbar.appendChild(boardFilters);

    const boardActions = document.createElement("div");
    boardActions.className = "opus-todo-board-actions";
    const manageActions = document.createElement("div");
    manageActions.className = "opus-todo-manage-actions";
    const createActions = document.createElement("div");
    createActions.className = "opus-todo-create-group";
    const viewOptions = document.createElement("div");
    viewOptions.className = "opus-todo-view-options";
    const workflowPlugin = app.plugins?.getPlugin?.("servicenow-manage");
    if (workflowPlugin?.openTodoWorkflowSettings) {
        const configure = document.createElement("button");
        configure.className = "opus-note-action-button";
        configure.textContent = "상태 설정";
        configure.addEventListener("click", () => workflowPlugin.openTodoWorkflowSettings());
        manageActions.appendChild(configure);
        const inactiveTasks = todoItems.filter(task => !activeStatuses.some(state => state.key === task.status));
        if (inactiveTasks.length) {
            const inactive = document.createElement("button");
            inactive.className = "opus-note-action-button opus-todo-inactive-toggle";
            inactive.textContent = `비활성화 상태 보기 · ${inactiveTasks.length}개`;
            inactive.addEventListener("click", () => workflowPlugin.openInactiveTodoModal(inactiveTasks));
            manageActions.appendChild(inactive);
        }
    }

    workflowPlugin?.renderTodoSortControl?.(manageActions);
    const displaySelect = document.createElement("select");
    displaySelect.className = "opus-todo-view-select";
    displaySelect.setAttribute("aria-label", "To-Do 보기 방식");
    [["board", "보드"], ["calendar", "달력"]].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        displaySelect.appendChild(option);
    });
    displaySelect.value = settings.todoDisplayMode;
    displaySelect.addEventListener("change", () => {
        settings.todoDisplayMode = displaySelect.value;
        if (displaySelect.value === "calendar" && !settings.todoCalendarAnchor) settings.todoCalendarAnchor = formatDateTime().slice(0, 10);
        saveSettings();
        renderTodoBoard();
    });

    const addButton = document.createElement("button");
    addButton.className = "opus-todo-add-button";
    addButton.textContent = "＋ 새 To-Do";
    addButton.addEventListener("click", () => openTodoCreateModal());
    createActions.appendChild(addButton);

    const exportButton = document.createElement("button");
    exportButton.className = "opus-todo-export-button";
    exportButton.textContent = "Jira 용 Export";
    exportButton.addEventListener("click", () => openJiraExportModal());
    createActions.appendChild(exportButton);

    const savedReportButton = document.createElement("button");
    savedReportButton.className = "opus-todo-export-button";
    savedReportButton.textContent = "저장된 주간 보고";
    savedReportButton.addEventListener("click", () => openJiraWeeklyReportArchive(savedReportButton));
    createActions.appendChild(savedReportButton);

    const groupToggle = document.createElement("label");
    groupToggle.className = "opus-todo-group-toggle";
    const groupCheckbox = document.createElement("input");
    groupCheckbox.type = "checkbox";
    groupCheckbox.checked = settings.todoGroupByTicket;
    groupCheckbox.disabled = settings.todoDisplayMode === "calendar";
    groupToggle.title = groupCheckbox.disabled ? "티켓별 구분은 보드 보기에서 사용합니다." : "보드의 To-Do를 티켓별로 묶습니다.";
    groupCheckbox.addEventListener("change", () => {
        settings.todoGroupByTicket = groupCheckbox.checked;
        saveSettings();
        renderTodoBoard();
    });
    groupToggle.appendChild(groupCheckbox);
    groupToggle.appendChild(document.createTextNode("티켓별로 구분"));
    viewOptions.append(groupToggle, displaySelect);
    boardActions.append(manageActions, createActions, viewOptions);
    toolbar.appendChild(boardActions);
    todoBoardArea.appendChild(toolbar);

    const today = formatDateTime().slice(0, 10);
    const needle = String(settings.todoSearchKeyword || "").trim().toLowerCase();
    const searchActive = needle.length > 0;
    const quickFilter = settings.todoQuickView || "all";
    const dateFilterValue = task => {
        if (settings.todoDateBasis === "created") return String(task.dateTime || "").slice(0, 10);
        if (settings.todoDateBasis === "completed") return String(task.completedAt || "").slice(0, 10);
        if (settings.todoDateBasis === "follow-up") return String(task.followUpDate || "").slice(0, 10);
        return String(task.dueDate || "").slice(0, 10);
    };
    const filteredTodoItems = todoItems.filter(task => {
        if (!inTicketGroup(task.ticketId)) return false;
        if (!activeStatuses.some(state => state.key === task.status)) return false;
        const matchesSearch = !needle || [task.ticketId, task.text, task.details, task.result, task.waitingReason, task.followUpDate, task.dueDate, task.completedAt]
            .some(value => String(value || "").toLowerCase().includes(needle));
        if (!matchesSearch) return false;
        const taskDate = dateFilterValue(task);
        if (settings.todoDateFrom && (!taskDate || taskDate < settings.todoDateFrom)) return false;
        if (settings.todoDateTo && (!taskDate || taskDate > settings.todoDateTo)) return false;
        if (quickFilter === "open") return task.status !== "done";
        if (quickFilter === "pending") return task.status === "pending";
        if (quickFilter === "in-progress") return task.status === "in-progress";
        if (quickFilter === "waiting") return task.status === "waiting";
        if (quickFilter === "follow-up") return todoFollowUpInfo(task)?.needsFollowUp === true;
        if (quickFilter === "today") return task.status !== "done" && task.dueDate && task.dueDate.slice(0, 10) <= today;
        if (quickFilter === "overdue") return task.status !== "done" && task.dueDate && task.dueDate.slice(0, 10) < today;
        if (quickFilter === "done") return task.status === "done";
        return true;
    });

    const counts = Object.fromEntries(TODO_STATUSES.map(status => [
        status.key,
        filteredTodoItems.filter(task => task.status === status.key).length
    ]));
    const resultLabel = dashboardCaption(filteredTodoItems.length === todoItems.length
        ? `전체 ${todoItems.length}개`
        : `검색 ${filteredTodoItems.length}개 / 전체 ${todoItems.length}개`);
    const statusCounts = activeStatuses.map(state => `${state.label} ${counts[state.key]}`).join(" · ");
    summary.setAttribute("data-no-interface-locale", "");

    if (settings.todoDisplayMode === "calendar") {
        todoBoardArea.appendChild(renderTodoCalendar(filteredTodoItems));
        const scheduled = filteredTodoItems.filter(task => todoCalendarDate(settings.todoDateBasis === "follow-up" ? task.followUpDate : task.dueDate)).length;
        summary.textContent = dashboardCaption(`${resultLabel} · 달력 표시 ${scheduled}개 · ${statusCounts}`);
        return;
    }

    const board = document.createElement("div");
    board.className = "opus-todo-board";
    board.style.setProperty("--snm-todo-column-count", String(activeStatuses.length));

    for (const status of activeStatuses) {
        let tasks = filteredTodoItems
            .filter(task => task.status === status.key)
            .sort((left, right) => {
                if (status.key === "done") {
                    return String(right.completedAt || right.dateTime || "")
                        .localeCompare(String(left.completedAt || left.dateTime || ""));
                }
                const leftDue = (status.key === "waiting" ? left.followUpDate : left.dueDate) || "9999-12-31";
                const rightDue = (status.key === "waiting" ? right.followUpDate : right.dueDate) || "9999-12-31";
                return leftDue.localeCompare(rightDue)
                     || String(right.dateTime || "").localeCompare(String(left.dateTime || ""));
            });
        if (workflowPlugin?.sortTodoTasks) tasks = workflowPlugin.sortTodoTasks(tasks);
        const visibleLimit = Number(todoVisibleLimits[status.key] || TODO_PAGE_SIZE);
        const visibleTasks = searchActive ? tasks : tasks.slice(0, visibleLimit);
        const column = document.createElement("section");
        column.className = "opus-todo-column";
        column.dataset.todoStatus = status.key;
        const isCollapsed = settings.todoCollapsedColumns.includes(status.key);
        column.classList.toggle("is-collapsed", isCollapsed);

        const header = document.createElement("div");
        header.className = "opus-todo-column-header";
        const toggle = document.createElement("button");
        toggle.className = "opus-todo-column-toggle";
        toggle.type = "button";
        toggle.title = isCollapsed ? `${status.label} 펼치기` : `${status.label} 접기`;
        const chevron = document.createElement("span");
        chevron.className = "opus-todo-column-chevron";
        chevron.textContent = isCollapsed ? "▶" : "▼";
        const label = document.createElement("span");
        label.textContent = `${status.icon} ${status.label}`;
        label.setAttribute("data-no-interface-locale", "");
        toggle.append(chevron, label);
        const count = document.createElement("span");
        count.className = "opus-todo-count";
        count.textContent = String(tasks.length);
        toggle.addEventListener("click", () => {
            const collapsed = new Set(settings.todoCollapsedColumns);
            collapsed.has(status.key) ? collapsed.delete(status.key) : collapsed.add(status.key);
            settings.todoCollapsedColumns = [...collapsed];
            saveSettings();
            renderTodoBoard();
        });
        header.append(toggle, count);
        column.appendChild(header);

        if (tasks.length === 0) {
            const empty = document.createElement("div");
            empty.className = "opus-todo-empty";
            empty.textContent = "할 일이 없습니다.";
            column.appendChild(empty);
        } else if (settings.todoGroupByTicket) {
            const groups = new Map();
            for (const task of visibleTasks) {
                if (!groups.has(task.ticketId)) groups.set(task.ticketId, []);
                groups.get(task.ticketId).push(task);
            }
            for (const [ticketId, ticketTasks] of groups) {
                const group = document.createElement("div");
                group.className = "opus-todo-ticket-group";
                const heading = document.createElement("div");
                heading.className = "opus-todo-ticket-heading";
                const displayTitle = ticketId || "티켓 없음";
                heading.textContent = `${displayTitle} · ${ticketTasks.length}개`;
                heading.title = ticketId ? "티켓 노트 열기" : "To-Do 열기";
                heading.style.cursor = "pointer";
                heading.addEventListener("click", () => openTodoTicket(ticketTasks[0]));
                group.appendChild(heading);
                ticketTasks.forEach(task => group.appendChild(createTodoCard(task, false)));
                column.appendChild(group);
            }
        } else {
            visibleTasks.forEach(task => column.appendChild(createTodoCard(task, true)));
        }

        if (!searchActive && visibleTasks.length < tasks.length) {
            const remaining = tasks.length - visibleTasks.length;
            const increment = Math.min(TODO_PAGE_SIZE, remaining);
            const loadMore = document.createElement("button");
            loadMore.className = "opus-todo-load-more";
            loadMore.textContent = `${increment}개 더 보기 · ${remaining}개 남음`;
            loadMore.addEventListener("click", () => {
                todoVisibleLimits[status.key] = visibleLimit + TODO_PAGE_SIZE;
                renderTodoBoard();
            });
            column.appendChild(loadMore);
        }

        const quickAdd = document.createElement("button");
        quickAdd.type = "button";
        quickAdd.className = "opus-todo-column-add";
        quickAdd.textContent = "＋ To-Do 추가";
        quickAdd.title = `${status.label} 상태로 새 To-Do 추가`;
        quickAdd.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            openTodoCreateModal(null, status.key);
        });
        column.appendChild(quickAdd);

        column.addEventListener("dragover", event => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            column.classList.add("drag-over");
        });
        column.addEventListener("dragleave", event => {
            if (!column.contains(event.relatedTarget)) column.classList.remove("drag-over");
        });
        column.addEventListener("drop", event => {
            event.preventDefault();
            column.classList.remove("drag-over");
            const id = event.dataTransfer.getData("text/plain");
            const task = todoItems.find(item => item.id === id);
            if (task) changeTodoStatus(task, status.key);
        });
        board.appendChild(column);
    }

    todoBoardArea.appendChild(board);
    summary.textContent = `${resultLabel} · ${statusCounts}`;
}


// ================================================================
// 29. 전체 렌더링
// ================================================================

let meetingSearchKeyword = "";
const selectedMeetingKinds = new Set(["gemini", "analysis"]);
let meetingSortDirection = "desc";

function renderMeetingOverview() {
    meetingArea.innerHTML = "";
    const toolbar = document.createElement("div");
    toolbar.className = "opus-meeting-overview-toolbar";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "티켓 번호 또는 회의 제목 검색";
    search.value = meetingSearchKeyword;
    const kinds = document.createElement("details");
    kinds.className = "opus-meeting-kind-filter";
    const kindSummary = document.createElement("summary");
    kindSummary.textContent = "라벨 필터";
    const kindMenu = document.createElement("div");
    kindMenu.className = "opus-meeting-kind-filter-menu";
    kinds.append(kindSummary, kindMenu);
    [["gemini", "Gemini 회의록"], ["analysis", "AI 회의록 분석"]].forEach(([kind, labelText]) => {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedMeetingKinds.has(kind);
        checkbox.addEventListener("change", () => {
            checkbox.checked ? selectedMeetingKinds.add(kind) : selectedMeetingKinds.delete(kind);
            renderMeetingOverview();
        });
        label.append(checkbox, document.createTextNode(labelText));
        kindMenu.appendChild(label);
    });
    const actions = document.createElement("div");
    actions.className = "opus-meeting-overview-actions";
    const sort = document.createElement("button");
    sort.textContent = meetingSortDirection === "desc" ? "최신순 ↓" : "오래된순 ↑";
    sort.addEventListener("click", () => { meetingSortDirection = meetingSortDirection === "desc" ? "asc" : "desc"; renderMeetingOverview(); });
    const refresh = document.createElement("button");
    refresh.textContent = "새로고침";
    refresh.addEventListener("click", renderMeetingOverview);
    const drive = document.createElement("button");
    drive.textContent = "Drive에서 가져오기";
    drive.addEventListener("click", () => {
        const plugin = app.plugins.getPlugin("servicenow-manage");
        if (typeof plugin?.openGlobalDriveMeetingModal === "function") plugin.openGlobalDriveMeetingModal(renderMeetingOverview);
        else dashboardNotice("ServiceNow Manage 플러그인을 다시 활성화해 주세요.");
    });
    const add = document.createElement("button");
    add.className = "mod-cta";
    add.textContent = "＋ 파일로 추가";
    add.addEventListener("click", () => {
        const plugin = app.plugins.getPlugin("servicenow-manage");
        if (typeof plugin?.openGlobalMeetingImportModal === "function") plugin.openGlobalMeetingImportModal(renderMeetingOverview);
        else dashboardNotice("ServiceNow Manage 플러그인을 다시 활성화해 주세요.");
    });
    actions.append(sort, drive, refresh, add);
    toolbar.append(search, kinds, actions);
    meetingArea.appendChild(toolbar);
    const list = document.createElement("div");
    list.className = "opus-meeting-overview-list";
    const needle = meetingSearchKeyword.trim().toLowerCase();
    const meetings = app.vault.getMarkdownFiles().map(file => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter || {};
        const kind = String(fm.meeting_kind || "").toLowerCase();
        const ticketId = String(fm.ticket || "").toUpperCase();
        const rawTickets = Array.isArray(fm.tickets) ? fm.tickets : [ticketId];
        const ticketIds = dashboardActivityPlugin()?.meetingTicketIdsForFile?.(file) || [...new Set(rawTickets.map(value => String(value || "").replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim().toUpperCase()).filter(Boolean))];
        return { file, fm, kind, ticketId: ticketIds[0] || ticketId, ticketIds };
    }).filter(item => selectedMeetingKinds.has(item.kind))
      .filter(item => !needle || [...item.ticketIds, item.file.basename, item.fm.source_name].some(value => String(value || "").toLowerCase().includes(needle)))
      .sort((a, b) => {
          const compared = String(a.fm.meeting_date || a.file.stat.ctime).localeCompare(String(b.fm.meeting_date || b.file.stat.ctime));
          return meetingSortDirection === "asc" ? compared : -compared;
      });
    const groups = new Map();
    meetings.forEach(meeting => {
        const groupKeys = meeting.ticketIds.length ? meeting.ticketIds : ["티켓 없음"];
        groupKeys.forEach(groupKey => {
            if (!inTicketGroup(groupKey)) return;
            const rootItem = pages.find(item => String(item.page.id || item.page.file.name) === groupKey);
            if (rootItem && !matchesTicketActivityScope(rootItem, meetingSearchKeyword)) return;
            if (!rootItem && ["archived", "dormant"].includes(settings.ticketScope)) return;
            if (!groups.has(groupKey)) groups.set(groupKey, []);
            groups.get(groupKey).push(meeting);
        });
    });
    for (const [ticketId, groupMeetings] of groups) {
        const group = document.createElement("section");
        group.className = "opus-meeting-ticket-group";
        const heading = document.createElement("div");
        heading.className = "opus-meeting-ticket-title";
        heading.textContent = `${ticketId === "티켓 없음" ? "주간·공통 회의 (티켓 없음)" : ticketId} · ${groupMeetings.length}개`;
        group.appendChild(heading);
        groupMeetings.forEach(meeting => {
            const card = document.createElement("div");
            card.className = "opus-meeting-overview-card";
            const link = document.createElement("a");
            link.className = "opus-meeting-overview-card-link internal-link";
            link.href = meeting.file.path;
            link.dataset.href = meeting.file.path;
            const date = document.createElement("span");
            date.className = "opus-meeting-overview-date";
            date.textContent = String(meeting.fm.meeting_date || "일시 미지정").replace("T", " ");
            const kind = document.createElement("span");
            kind.className = "opus-meeting-overview-kind";
            kind.textContent = meeting.kind === "analysis" ? "AI 회의록 분석" : "Gemini 회의록";
            const title = document.createElement("span");
            title.textContent = meeting.file.basename;
            link.append(date, kind, title);
            const remove = document.createElement("button");
            remove.className = "opus-meeting-overview-delete";
            remove.textContent = "삭제";
            remove.type = "button";
            remove.title = `${meeting.file.basename} 삭제`;
            remove.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const plugin = app.plugins.getPlugin("servicenow-manage");
                if (typeof plugin?.confirmDeleteMeetingPath === "function") plugin.confirmDeleteMeetingPath(meeting.file.path, renderMeetingOverview);
            });
            card.appendChild(link);
            const cardActions = document.createElement("div");
            cardActions.className = "opus-meeting-card-actions";
            if (meeting.kind !== "analysis") {
                const edit = document.createElement("button"); edit.className = "opus-meeting-link-edit"; edit.textContent = "티켓 연결";
                edit.title = "연결 티켓 추가·변경·해제";
                edit.addEventListener("click", event => {
                    event.preventDefault(); event.stopPropagation();
                    const plugin = dashboardActivityPlugin();
                    if (typeof plugin?.openMeetingTicketLinksModal === "function") plugin.openMeetingTicketLinksModal(meeting.file.path, renderMeetingOverview);
                    else dashboardNotice("ServiceNow Manage 플러그인을 다시 활성화해 주세요.");
                });
                cardActions.appendChild(edit);
            }
            cardActions.appendChild(remove);
            card.appendChild(cardActions);
            group.appendChild(card);
        });
        list.appendChild(group);
    }
    if (!meetings.length) list.innerHTML = '<div class="opus-empty">조건에 맞는 회의록이 없습니다.</div>';
    meetingArea.appendChild(list);
    search.addEventListener("input", event => {
        meetingSearchKeyword = event.target.value;
        clearDashboardTimeout(searchTimer);
        searchTimer = dashboardTimeout(renderMeetingOverview, 180);
    });
}

function renderAll() {
    renderTicketActivitySummary();
    const tableMode = activeView === "table";
    const todoMode = activeView === "todo";
    const meetingMode = activeView === "meeting";

    tableViewButton.classList.toggle("active", tableMode);
    todoViewButton.classList.toggle("active", todoMode);
    meetingViewButton.classList.toggle("active", meetingMode);
    title.textContent = tableMode ? "📋 전체 업무 현황" : todoMode ? "✅ To-Do 보드" : "🗓️ 회의록";
    actions.classList.toggle("opus-hidden", !tableMode);
    const showControlBar =
        tableMode
        && (
            (settings.showAppliedFilters !== false && activeFilters.length > 0)
            || (settings.showAppliedSorts !== false && activeSorts.length > 0)
        );

    controlBar.classList.toggle("opus-hidden", !showControlBar);
    tableArea.classList.toggle("opus-hidden", !tableMode);
    todoBoardArea.classList.toggle("opus-hidden", !todoMode);
    meetingArea.classList.toggle("opus-hidden", !meetingMode);

    if (!tableMode) {
        sortMenuOpen = false;
        filterMenuOpen = false;
        fieldMenuOpen = false;
    }

    if (meetingMode) renderMeetingOverview();

    sortButton.classList.toggle(
        "active",
        sortMenuOpen
        || activeSorts.length > 0
    );

    filterButton.classList.toggle(
        "active",
        filterMenuOpen
        || activeFilters.length > 0
    );

    fieldButton.classList.toggle(
        "active",
        fieldMenuOpen
        || settings.visibleColumns.length
            < columns.length
    );

    sortMenu.style.display =
        sortMenuOpen
            ? "block"
            : "none";

    filterMenu.style.display =
        filterMenuOpen
            ? "block"
            : "none";

    fieldMenu.style.display =
        fieldMenuOpen
            ? "block"
            : "none";

    if (tableMode) {
        renderSortMenu();
        renderFilterMenu();
        renderFieldMenu();
        renderControlBar();
        renderTable();
    } else if (todoMode) {
        sortMenu.style.display = "none";
        filterMenu.style.display = "none";
        fieldMenu.style.display = "none";
        renderTodoBoard();
    } else {
        sortMenu.style.display = "none";
        filterMenu.style.display = "none";
        fieldMenu.style.display = "none";
        summary.textContent = dashboardCaption("티켓별 회의록을 검색하고 라벨로 필터링할 수 있습니다.");
    }
}


// ================================================================
// 30. 이벤트
// ================================================================

let searchTimer = null;

tableViewButton.addEventListener("click", () => {
    activeView = "table";
    settings.activeView = activeView;
    saveSettings();
    renderAll();
});

todoViewButton.addEventListener("click", () => {
    activeView = "todo";
    settings.activeView = activeView;
    saveSettings();
    renderAll();
});

meetingViewButton.addEventListener("click", () => {
    activeView = "meeting";
    settings.activeView = activeView;
    saveSettings();
    renderAll();
});

searchInput.addEventListener(
    "input",
    event => {
        searchKeyword =
            event.target.value;

        settings.searchKeyword =
            searchKeyword;

        saveSettings();

        clearDashboardTimeout(searchTimer);

        searchTimer = dashboardTimeout(
            async () => {
                const requested = searchKeyword;
                await ensureVisibleTicketDetails(requested);
                if (dashboardRun.disposed || requested !== searchKeyword) return;
                renderTable();
            },
            120
        );
    }
);

statusRefreshButton.addEventListener(
    "click",
    async () => {
        const plugin =
            app.plugins?.plugins?.[
                "servicenow-manage"
            ];

        if (
            typeof plugin?.syncAllTicketStatuses
            !== "function"
        ) {
            dashboardNotice(
                "ServiceNow Manage 플러그인을 켜 주세요."
            );
            return;
        }

        statusRefreshButton.disabled = true;
        statusRefreshButton.textContent =
            "상태 갱신 중…";

        try {
            await plugin.syncAllTicketStatuses({
                notify: true, activeOnly: settings.ticketScope === "active", ticketGroup: settings.ticketGroup
            });
        } finally {
            statusRefreshButton.disabled = false;
            statusRefreshButton.textContent =
                "↻ 상태 전체 갱신";
        }
    }
);

sortButton.addEventListener(
    "click",
    event => {
        event.stopPropagation();

        sortMenuOpen =
            !sortMenuOpen;

        filterMenuOpen = false;
        fieldMenuOpen = false;

        renderAll();
    }
);

filterButton.addEventListener(
    "click",
    event => {
        event.stopPropagation();

        filterMenuOpen =
            !filterMenuOpen;

        sortMenuOpen = false;
        fieldMenuOpen = false;

        renderAll();
    }
);

fieldButton.addEventListener(
    "click",
    event => {
        event.stopPropagation();

        fieldMenuOpen =
            !fieldMenuOpen;

        sortMenuOpen = false;
        filterMenuOpen = false;

        renderAll();
    }
);

sortMenu.addEventListener(
    "click",
    event =>
        event.stopPropagation()
);

filterMenu.addEventListener(
    "click",
    event =>
        event.stopPropagation()
);

fieldMenu.addEventListener(
    "click",
    event =>
        event.stopPropagation()
);

function outsideClickHandler(event) {
    if (
        (
            sortMenuOpen
            || filterMenuOpen
            || fieldMenuOpen
        )
        && !toolbar.contains(
            event.target
        )
    ) {
        sortMenuOpen = false;
        filterMenuOpen = false;
        fieldMenuOpen = false;

        renderAll();
    }
}

document.addEventListener(
    "click",
    outsideClickHandler
);


// ================================================================
// 31. 최초 렌더링
// ================================================================

onDashboardEvent("servicenow-manage:todo-workflow-changed", async () => {
    await refreshAllTodoItems();
    if (!dashboardRun.disposed) renderAll();
});
onDashboardEvent("servicenow-manage:interface-language-changed", () => renderAll());
onDashboardEvent("servicenow-manage:ai-wiki-changed", syncAiWikiButton);
onDashboardEvent("servicenow-manage:todo-sort-changed", () => renderAll());
onDashboardEvent("servicenow-manage:meeting-links-changed", () => { if (activeView === "meeting") renderMeetingOverview(); });
let ticketActivityRefreshTimer = null;
onDashboardEvent("servicenow-manage:ticket-activity-changed", () => {
    clearDashboardTimeout(ticketActivityRefreshTimer);
    ticketActivityRefreshTimer = dashboardTimeout(async () => {
        try {
            await ensureVisibleTicketDetails(settings.activeView === "todo" ? settings.todoSearchKeyword || "" : searchKeyword);
            if (dashboardRun.disposed) return;
            await refreshAllTodoItems();
            if (!dashboardRun.disposed) renderAll();
        } catch (error) { console.warn("[ServiceNow Manage] 보관 이력 갱신 실패", error); }
    }, 150);
});

renderAll();
})();
