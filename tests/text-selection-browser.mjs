// Optional Chromium check: node tests/text-selection-browser.mjs (Playwright required).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../resources/업무현황.md", import.meta.url), "utf8");
const createTodoCard = dashboard.match(/^function createTodoCard\([^]*?\n\}/m)[0];
const boardSource = dashboard.slice(dashboard.indexOf("function renderTodoBoard("));
const bindDrop = boardSource.slice(boardSource.indexOf('        column.addEventListener("dragover"'), boardSource.indexOf("        board.appendChild(column);"));
assert.match(bindDrop, /changeTodoStatus\(task, status.key\)/);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1260, height: 1000 } });
  await page.setContent(`
    <style>
      body, .modal-content, .markdown-rendered { -webkit-user-select: none !important; user-select: none !important; }
      body { font: 16px monospace; }
      section, #drop { padding: 6px; }
      ${css}
      section.snm-jira-modal > .modal-content { min-height: 64px; }
    </style>
    <p id="unrelated">Outside of the plugin</p>
    <section class="snm-jira-modal"><div class="modal-content"><div class="clt-sn-root"><p id="notes">Select original work notes here.</p></div></div></section>
    <section class="snm-jira-modal"><div class="modal-content"><div class="snm-jira-embedded"><div class="markdown-rendered"><p id="jira">Select rendered Jira comments here.</p></div></div></div></section>
    <section class="snm-ai-detail-modal"><div class="modal-content"><p id="wiki">Select the saved AI Wiki report.</p></div></section>
    <section class="clt-ticket-worklog-panel"><p id="worklog">Select this ticket work log entry.</p></section>
    <section class="clt-meeting-list-modal"><button class="clt-meeting-card-open"><span id="meeting">Select this meeting card title.</span></button></section>
    <section class="opus-note-modal"><div class="opus-jira-export-preview"><table><tr><td id="export">Select this export preview cell.</td></tr></table></div></section>
    <section class="clt-todo-detail-modal"><p id="todo-detail">Select the text in the To-Do detail view.</p></section>
    <section id="board"></section>
    <div id="drop">Drop task here</div>
  `);
  await page.evaluate(({ source, bindDrop }) => {
    window.opens = 0;
    window.moves = [];
    const create = new Function("todoDueInfo", "renderTodoWaitingInfo", "fillDashboardTodoStatusSelect", "openTodoDetailModal", "app",
      source + "\nreturn createTodoCard;")(() => null, () => {}, () => {}, () => { window.opens += 1; }, { plugins: { getPlugin: () => null } });
    const task = { id: "test", text: "Drag this To-Do title.", details: "Drag this detail text too.", status: "pending" };
    document.querySelector("#board").append(create(task, false));
    new Function("column", "status", "todoItems", "changeTodoStatus", bindDrop)(document.querySelector("#drop"), { key: "in-progress" }, [task],
      (item, state) => window.moves.push([item.id, state]));
  }, { source: createTodoCard, bindDrop });
  async function dragText(selector) {
    const locator = page.locator(selector);
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.evaluate(el => {
      window.getSelection().removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(el);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      const y = (top + bottom) / 2;
      return { left, right, y, hit: document.elementFromPoint(left + 1, y)?.outerHTML.slice(0, 100), css: getComputedStyle(el).userSelect };
    });
    await page.mouse.move(box.left + 1, box.y);
    await page.mouse.down();
    await page.mouse.move(box.right - 1, box.y, { steps: 12 });
    await page.mouse.up();
    return { text: await page.evaluate(() => window.getSelection().toString()), box };
  }
  assert.equal((await dragText("#unrelated")).text, "");
  for (const selector of ["#notes", "#jira", "#wiki", "#worklog", "#meeting", "#export", "#todo-detail"]) {
    const result = await dragText(selector);
    assert.match(result.text, /Select/, `${selector}: ${JSON.stringify(result.box)}`);
  }
  assert.equal(await page.evaluate(() => window.opens), 0, "selecting text must not open the editor");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.locator("#board .opus-todo-card-text").click();
  assert.equal(await page.evaluate(() => window.opens), 1, "ordinary card clicks still open the editor");
  assert.equal(await page.locator("#board .opus-todo-card").getAttribute("draggable"), "true");
  await page.dragAndDrop("#board .opus-todo-card-text", "#drop");
  await page.dragAndDrop("#board .opus-todo-card-detail", "#drop");
  assert.deepEqual(await page.evaluate(() => window.moves), [["test", "in-progress"], ["test", "in-progress"]]);
  assert.equal(await page.evaluate(() => window.opens), 1, "dragging the card must not open the editor");
  console.log("Chromium: text selection in seven reading surfaces; To-Do title and detail drag into the production status drop handler.");
} finally {
  await browser.close();
}
