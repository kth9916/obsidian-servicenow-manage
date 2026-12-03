// Offline Chromium QA: real dashboard, locale, date controls and notification code.
// Obsidian APIs and ticket contents are isolated fixtures.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const main = read("main.js");
const dashboard = read("resources/업무현황.md");
const fn = (source, name) => source.match(new RegExp("^function " + name + "\\([^]*?\\n\\}", "m"))[0];
const method = name => main.match(new RegExp("^  (?:async )?" + name + "\\([^]*?\\n  \\}", "m"))[0];
const slice = (source, from, until) => {
  const start = source.indexOf(from), end = source.indexOf(until, start + from.length);
  assert(start >= 0 && end > start, from);
  return source.slice(start, end);
};
const localeCode = slice(main, "const INTERFACE_LANGUAGES", "class InterfaceLocaleRenderChild");
const dashboardInit = slice(dashboard, "const container = dv.container;", "// BEGIN SHARED TICKET PROPERTY ACCESS");
const stylesheet = dashboard.match(/\.textContent = `\s*(\/\*[^]*?)`;/)?.[1];
const code = (localeCode.includes("let activeInterfaceLanguage") ? "" : 'let activeInterfaceLanguage = "ko";\n') +
  localeCode +
  slice(main, "const TODO_SORT_OPTIONS", "function sortTodoTasksBySetting") +
  slice(main, "const DEFAULT_TODO_WORKFLOW", "function fillTodoStatusSelect") +
  ["isWorkspaceRenameLinkNotice", "watchWorkspaceRenameNotices", "createWorkspaceLocaleNotice", "installDateTimeNowControls"]
    .map(name => fn(main, name)).join("\n") +
  "\nclass Plugin {\n" + ["getTodoWorkflow", "todoWorkflowLabel", "getTodoDisplayWorkflow", "uiCaption", "uiLocaleTag", "renderTodoSortControl", "setInterfaceLanguage",
    "mountInterfaceLocaleSurface", "dashboardTabStates", "pinDashboardFileTab", "bindDashboardInterfaceLocale"].map(method).join("\n") + "\n}\n" +
  slice(dashboard, "const TODO_STATUSES", "async function openTodoTicket") +
  ["dashboardCaption", "dashboardLocaleTag", "todoDueInfo", "todoFollowUpInfo", "renderTodoWaitingInfo",
    "createTodoCard", "todoCalendarDate", "todoCalendarKey", "moveTodoCalendarAnchor", "renderTodoCalendar", "renderTodoBoard"]
    .map(name => fn(dashboard, name)).join("\n");

const browser = await chromium.launch({ headless: true });
try {
  // The host stays Korean even while the plugin language changes.
  const page = await browser.newPage({ locale: "ko-KR", timezoneId: "Asia/Seoul", viewport: { width: 1460, height: 1000 } });
  await page.clock.setFixedTime(new Date("2026-12-03T09:00:00+09:00"));
  await page.setContent('<main class="opus-dashboard"><output id="summary"></output><div id="board"></div></main><section class="modal snm-jira-date-fixture"><input id="jira-date" aria-label="시작일" type="date" value="2026-12-01"></section><input id="external" type="date"><div class="notice-container"></div>');
  await page.addStyleTag({ content: (stylesheet || "") + "\n" + read("styles.css") });
  await page.evaluate(({ source, init }) => {
    const initialize = new Function("initializeDashboard", source + `
      let container = document.querySelector(".opus-dashboard");
      const jira = document.querySelector(".snm-jira-date-fixture");
      let todoBoardArea = document.querySelector("#board");
      let summary = document.querySelector("#summary");
      const pages = [];
      const todoItems = [
        { id: "a", ticketId: "CR0000001", text: "검토 준비", details: "확인한 원본 내용을 유지", result: "완료", status: "pending", dueDate: "2026-12-07T11:55" },
        { id: "b", ticketId: "CR0000002", text: "Date-only task", status: "in-progress", dueDate: "2026-12-04" },
        { id: "c", ticketId: "CR0000002", text: "Late task", status: "in-progress", dueDate: "2026-12-01T09:21" },
        { id: "d", ticketId: "CR0000003", text: "Already done", status: "done", dueDate: "2026-12-02T16:00", completedAt: "2026-12-02 17:00" }
      ];
      const settings = { todoDisplayMode: "board", todoCalendarView: "month", todoCalendarAnchor: "2026-12-03", todoDateBasis: "due", todoQuickView: "all", todoCollapsedColumns: [], todoGroupByTicket: true };
      const formatDateTime = () => "2026-12-03 09:00";
      const localIsoDateTime = () => "2026-12-03T09:00";
      const saveSettings = () => {};
      const openTodoWorkflowSettings = () => {};
      const openTodoCreateModal = () => {};
      const openTodoDetailModal = () => {};
      const openJiraExportModal = () => {};
      const plugin = new Plugin();
      const app = { plugins: { getPlugin: () => plugin }, workspace: { trigger: topic => {
        if (topic === "servicenow-manage:interface-language-changed") renderTodoBoard();
      } } };
      plugin.app = app;
      plugin.settings = { interfaceLanguage: "ko", todoWorkflow: normalizeTodoWorkflow([]).map(state => state.key === "waiting" ? { ...state, enabled: false } : state) };
      plugin.openTodoWorkflowSettings = openTodoWorkflowSettings;
      plugin.savePluginData = async () => {};
      const releaseOriginalDashboard = plugin.mountInterfaceLocaleSurface(container);
      plugin.mountInterfaceLocaleSurface(jira);
      const dashboardFile = { path: "Demo/Work Dashboard.md" };
      const dashboardCleanup = [];
      const dashboardComponent = { register(dispose) { dashboardCleanup.push(dispose); } };
      const redraw = () => {
        initializeDashboard(app, { container, component: dashboardComponent });
        summary = document.createElement("output"); summary.id = "summary";
        todoBoardArea = document.createElement("div"); todoBoardArea.id = "board";
        container.append(summary, todoBoardArea);
        renderTodoBoard();
      };
      const leaf = {
        getViewState() { return { type: "markdown", state: { file: dashboardFile.path }, pinned: this.pinned === true }; },
        setPinned(value) {
          this.pinned = value;
          releaseOriginalDashboard();
          // The host's Markdown scan can run before this plain container gets
          // a Dataview class. The new runtime itself must apply the locale.
          const next = document.createElement("main");
          container.replaceWith(next);
          container = next;
          redraw();
        },
      };
      app.workspace.iterateAllLeaves = visit => visit(leaf);
      plugin.dateTimeNowDocuments = new Map([[document, installDateTimeNowControls(document, () => plugin.settings.interfaceLanguage)]]);
      const addNotice = message => {
        const el = document.createElement("div");
        el.className = "notice";
        el.append(message);
        document.querySelector(".notice-container").append(el);
        return el;
      };
      const switcher = document.createElement("select");
      for (const lang of ["ko", "en", "vi"]) switcher.add(new Option(lang, lang));
      switcher.id = "test-language";
      switcher.addEventListener("change", () => plugin.setInterfaceLanguage(switcher.value));
      document.body.prepend(switcher);
      renderTodoBoard();
      return { plugin, addNotice, createWorkspaceLocaleNotice, watchWorkspaceRenameNotices, isWorkspaceRenameLinkNotice, renderTodoBoard, todoItems,
        pin: () => plugin.pinDashboardFileTab(dashboardFile), redraw,
        dashboardLocaleOwnerCount: () => dashboardCleanup.length,
        unloadDashboard: () => { dashboardCleanup.splice(0).forEach(dispose => dispose()); return plugin.interfaceLocaleSurfaces.has(container); } };
    `);
    window.harness = initialize(new Function("app", "dv", init));
  }, { source: code, init: dashboardInit });

  const matches = {
    ko: { state: ["진행 전", "진행 중", "완료"], sort: "기본 (기한·상태 기준)", result: "처리 내용", date: "날짜 선택", due: /12월 7일.*4일 남음/, relative: /내일/, late: /12월 1일.*지남/, month: /2026년 12월/, weekday: "일요일" },
    en: { state: ["Not started", "In progress", "Done"], sort: "Default (due date and status)", result: "Outcome", date: "Choose a date", due: /Dec 7.*4 days left/, relative: /Tomorrow/, late: /Dec 1.*overdue/, month: /December 2026/, weekday: "Sunday" },
    vi: { state: ["Chưa bắt đầu", "Đang thực hiện", "Hoàn tất"], sort: "Mặc định (hạn và trạng thái)", result: "Kết quả xử lý", date: "Chọn ngày", due: /7 thg 12.*Còn 4 ngày/i, relative: /Ngày mai/, late: /1 thg 12.*Quá hạn/i, month: /tháng 12.*2026/i, weekday: "Chủ Nhật" }
  };
  const original = await page.evaluate(() => JSON.stringify([harness.plugin.settings.todoWorkflow, harness.todoItems]));
  const observed = {};
  for (const lang of ["ko", "en", "vi", "ko"]) {
    const expected = matches[lang];
    await page.locator("#test-language").selectOption(lang);
    await page.waitForFunction(value => harness.plugin.settings.interfaceLanguage === value &&
      document.querySelector("#board input[type=date]")?.hasAttribute("data-snm-date-caption"), lang);
    const text = selector => page.locator(selector).first().textContent();
    const at = (id, suffix) => `[data-todo-id="${id}"] ${suffix}`;
    const headings = await page.locator(".opus-todo-column-toggle > span:last-child").allTextContents();
    assert.deepEqual(headings.map(value => value.slice(2)), expected.state, lang + " columns");
    assert.equal(await text('.snm-todo-sort-control option[value="smart"]'), expected.sort, lang + " sort");
    assert.equal(await text(at("a", ".opus-todo-card-result > strong")), expected.result);
    assert.equal(await text(at("a", ".opus-todo-card-result > div")), "완료");
    assert.equal(await text(at("a", ".opus-todo-card-text")), "검토 준비");
    assert.match(await text(at("a", ".opus-todo-due-badge")), expected.due);
    assert.match(await text(at("b", ".opus-todo-due-badge")), expected.relative);
    assert.match(await text(at("c", ".opus-todo-due-badge")), expected.late);
    for (const [index, state] of expected.state.entries()) {
      const key = ["pending", "in-progress", "done"][index];
      assert.match(await text(at("a", `select option[value="${key}"]`)), new RegExp(state));
      assert.equal(await text(`.opus-todo-quick-view option[value="${key}"]`), state);
    }
    const date = page.locator("#board input[type=date]").first();
    assert.equal(await date.getAttribute("data-snm-date-caption"), expected.date);
    assert.equal(await date.evaluate(el => getComputedStyle(el, "::before").content), JSON.stringify(expected.date));
    assert.equal(await date.evaluate(el => getComputedStyle(el, "::-webkit-calendar-picker-indicator").display), "block");
    if (lang !== "ko") {
      const captionVisible = await date.screenshot({ animations: "disabled" });
      await date.evaluate(el => el.setAttribute("data-snm-date-caption", ""));
      const captionBlank = await date.screenshot({ animations: "disabled" });
      await date.evaluate((el, value) => el.setAttribute("data-snm-date-caption", value), expected.date);
      assert(!captionVisible.equals(captionBlank), lang + " date caption is painted, not just set in CSS");
    }
    assert.equal(await page.locator("#external").getAttribute("data-snm-date-caption"), null);
    const jiraDate = await page.locator("#jira-date").getAttribute("data-snm-date-caption");
    const tag = { ko: "ko-KR", en: "en-US", vi: "vi-VN" }[lang];
    assert.equal(jiraDate, new Intl.DateTimeFormat(tag, { year: "numeric", month: "short", day: "numeric", timeZone: "Asia/Seoul" }).format(new Date("2026-12-01T00:00:00+09:00")));
    assert.equal(await page.locator("#jira-date").inputValue(), "2026-12-01");
    const buttons = await page.locator("#board button, #board option, #board .opus-todo-due-badge, #board .opus-todo-board-guide, #summary").allTextContents();
    if (lang !== "ko") assert(!/[가-힣]/.test(buttons.join(" ")), `${lang}: ${buttons.filter(value => /[가-힣]/.test(value)).join(", ")}`);
    observed[lang] = headings.join(" / ") + " | " + await text(at("c", ".opus-todo-due-badge"));
    await page.locator(".opus-todo-view-select").selectOption("calendar");
    assert.match(await text(".opus-todo-calendar-header strong"), expected.month);
    assert.equal(await text(".opus-todo-calendar-weekday"), expected.weekday);
    // Exercise all date header formats with the same selected language.
    for (const view of ["week", "day"]) {
      await page.locator(".opus-todo-calendar-header select").selectOption(view);
      if (lang !== "ko") assert(!/[가-힣]/.test(await text(".opus-todo-calendar-header")));
    }
    await page.locator(".opus-todo-calendar-header select").selectOption("month");
    await page.locator(".opus-todo-view-select").selectOption("board");
  }
  assert.equal(await page.evaluate(() => JSON.stringify([harness.plugin.settings.todoWorkflow, harness.todoItems])), original);
  await page.locator("#test-language").selectOption("en");
  assert.equal(await page.evaluate(() => harness.pin()), true);
  assert.equal(await page.evaluate(() => harness.plugin.settings.interfaceLanguage), "en");
  assert.equal(await page.locator(".opus-todo-date-clear").textContent(), "Clear dates", "Pin-triggered dashboard remount must stay in English");
  assert.equal(await page.locator(".opus-todo-search").getAttribute("placeholder"), "Search by ticket number or To-Do");
  await page.evaluate(() => { harness.redraw(); harness.redraw(); });
  assert.equal(await page.evaluate(() => harness.dashboardLocaleOwnerCount()), 1, "Dataview refreshes must not accumulate locale watchers");
  assert.equal(await page.locator(".opus-todo-date-clear").textContent(), "Clear dates");
  await page.locator("#test-language").selectOption("vi");
  assert(!/[가-힣]/.test(await page.locator(".opus-todo-date-clear").textContent()), "The remounted dashboard follows later language changes");
  assert.equal(await page.locator("[data-todo-id=a] .opus-todo-card-text").textContent(), "검토 준비");
  await page.locator("#test-language").selectOption("en");
  await page.evaluate(() => {
    // A custom label identical to another built-in caption is still user text.
    harness.plugin.settings.todoWorkflow.find(state => state.key === "pending").label = "완료";
    harness.renderTodoBoard();
  });
  assert.equal(await page.locator('.opus-todo-quick-view option[value="pending"]').textContent(), "완료");
  assert.match(await page.locator('.opus-todo-column[data-todo-status="pending"] .opus-todo-column-toggle').textContent(), /완료/);
  // Exercise the native field without changing locale or date representation in storage.
  await page.locator("#jira-date").fill("2026-12-04");
  await page.locator("#jira-date").blur();
  assert.equal(await page.locator("#jira-date").getAttribute("data-snm-date-caption"), "Dec 4, 2026");

  for (const [lang, label] of Object.entries({ en: "Converting workspace to English…", vi: "Đang chuyển không gian làm việc sang tiếng Việt…", ko: "업무공간을 한국어로 변환 중…" })) {
    await page.evaluate(locale => {
      document.querySelector(".notice-container").replaceChildren();
      const keep = harness.addNotice("Updated 2 links in 1 file.");
      keep.id = "previous";
      const stop = harness.watchWorkspaceRenameNotices(document);
      const progress = harness.createWorkspaceLocaleNotice(document, locale, fragment => {
        const el = harness.addNotice(fragment);
        return { hide: () => el.remove() };
      });
      progress.phase("파일 이름과 링크 변환 중…", 100);
      harness.addNotice("Updated 1 link in 1 file.");
      harness.addNotice("2개 파일 의 4개 링크를 업데이트했습니다.");
      harness.addNotice("Đã cập nhật 3 liên kết trong 2 tập tin.");
      harness.addNotice("Could not update links.");
      progress.advance();
      window.noticeBatch = { stop, progress };
    }, lang);
    const progress = page.locator(".snm-workspace-progress");
    assert.equal(await progress.count(), 1);
    assert.equal(await progress.locator("strong").textContent(), label);
    assert.equal(await progress.locator("progress").getAttribute("value"), "1");
    assert.equal(await progress.locator("progress").getAttribute("max"), "100");
    assert.equal(await page.locator(".notice.snm-batched-link-notice").count(), 3);
    assert.equal(await page.locator(".notice.snm-batched-link-notice:visible").count(), 0);
    assert.equal(await page.locator("#previous").isVisible(), true);
    assert.equal(await page.getByText("Could not update links.", { exact: true }).isVisible(), true);
    await page.evaluate(() => {
      noticeBatch.stop();
      noticeBatch.progress.finish({ names: 100, properties: 12 });
      harness.addNotice("Updated 3 links in 1 file.").id = "after";
    });
    assert.equal(await progress.count(), 1);
    assert.equal(await progress.locator("progress").isVisible(), false);
    assert.equal(await page.locator("#after").isVisible(), true);
    await page.evaluate(() => noticeBatch.progress.close());
  }
  assert.equal(await page.evaluate(() => harness.unloadDashboard()), false, "Release the dashboard locale observer when Dataview unloads");
  console.log("Chromium workspace language switch: board, calendar, dates, pin-triggered remount, refresh cleanup, original text and batched link notices.");
  console.log(JSON.stringify(observed, null, 2));
} finally {
  await browser.close();
}
