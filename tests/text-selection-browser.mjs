// Optional Chromium check: node tests/text-selection-browser.mjs (Playwright required).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../resources/업무현황.md", import.meta.url), "utf8");
const createTodoCard = dashboard.match(/^function createTodoCard\([^]*?\n\}/m)[0];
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
    <section class="clt-ticket-mini-card"><p id="mini">Select the To-Do in the ticket note.</p></section>
    <section id="board"></section>
    <div id="drop">Drop task here</div>
  `);
  await page.evaluate(source => {
    window.opens = 0;
    window.dropped = "";
    const create = new Function("todoDueInfo", "renderTodoWaitingInfo", "fillDashboardTodoStatusSelect", "openTodoDetailModal",
      source + "\nreturn createTodoCard;")(() => null, () => {}, () => {}, () => { window.opens += 1; });
    document.querySelector("#board").append(create({ id: "test", text: "Select this To-Do board title." }, false));
    const drop = document.querySelector("#drop");
    drop.addEventListener("dragover", event => event.preventDefault());
    drop.addEventListener("drop", event => { window.dropped = event.dataTransfer.getData("text/plain"); });
  }, createTodoCard);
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
  for (const selector of ["#notes", "#jira", "#wiki", "#worklog", "#meeting", "#export", "#mini", "#board .opus-todo-card-text"]) {
    const result = await dragText(selector);
    assert.match(result.text, /Select/, `${selector}: ${JSON.stringify(result.box)}`);
  }
  assert.equal(await page.evaluate(() => window.opens), 0, "selecting text must not open the editor");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.locator("#board .opus-todo-card-text").click();
  assert.equal(await page.evaluate(() => window.opens), 1, "ordinary card clicks still open the editor");
  await page.dragAndDrop("#board .clt-todo-drag-handle", "#drop");
  assert.equal(await page.evaluate(() => window.dropped), "test");
  console.log("Chromium: drag selection in eight reading surfaces, scoped to plugin content, plus normal card click and handle drag/drop.");
} finally {
  await browser.close();
}
