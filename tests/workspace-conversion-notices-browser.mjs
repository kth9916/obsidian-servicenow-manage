// Offline Chromium check of the real notification code and separate documents.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const main = readFileSync(new URL("../main.js", import.meta.url), "utf8");
const fn = name => main.match(new RegExp("^function " + name + "\\([^]*?\\n\\}", "m"))[0];
const method = name => main.match(new RegExp("^  " + name + "\\([^]*?\\n  \\}", "m"))[0];
const source = ["isWorkspaceRenameLinkNotice", "watchWorkspaceRenameNotices", "createWorkspaceLocaleNotice", "summarizeTicketNotices"].map(fn).join("\n") +
  "\nclass Plugin {\n" + ["startWorkspaceLinkNoticeBatch", "queueTicketChangeNotice", "flushTicketChangeNotices"].map(method).join("\n") + "\n}\n" +
  "return { Plugin, createWorkspaceLocaleNotice };";

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setContent('<div id="first" class="notice-container"></div><div id="second" class="notice-container"></div><iframe id="settings"></iframe><iframe id="other-window"></iframe>');
  await page.evaluate(source => {
    const messages = [];
    const { Plugin, createWorkspaceLocaleNotice } = new Function("Notice", "interfaceCaption", source)(
      class { constructor(message) { messages.push(message); } }, (_locale, text) => text
    );
    const plugin = new Plugin();
    const settingsDoc = document.querySelector("#settings").contentDocument;
    const otherDoc = document.querySelector("#other-window").contentDocument;
    const makeLane = doc => {
      const lane = doc.createElement("div");
      lane.className = "notice-container";
      doc.body.append(lane);
      return lane;
    };
    const add = (lane, text) => {
      const item = lane.ownerDocument.createElement("div");
      item.className = "notice";
      item.append(text);
      lane.append(item);
      return item;
    };
    const exact = "1개 파일 의 1개 링크 링크를 업데이트했습니다.";
    const popupLane = makeLane(settingsDoc);
    const first = document.querySelector("#first"), second = document.querySelector("#second");
    const before = add(second, "Updated 1 link in 1 file.");
    plugin.ticketNoticeQueue = [];
    plugin.queueTicketChangeNotice({ kind: "worknotes", message: "Routine success queued before the change" });
    const progress = createWorkspaceLocaleNotice(settingsDoc, "ko", fragment => {
      const item = add(popupLane, fragment);
      return { noticeEl: item, hide: () => item.remove() };
    });
    assertHost(progress.ownerDocument === settingsDoc);
    plugin.workspaceLocaleNotice = progress;
    const finishBatch = plugin.startWorkspaceLinkNoticeBatch(settingsDoc);
    progress.phase("파일 이름과 링크 변환 중…", 235);
    for (let processed = 0; processed < 81; processed++) progress.advance();
    const popupNotice = add(popupLane, "");
    const delayedText = settingsDoc.createTextNode("");
    popupNotice.append(delayedText);
    delayedText.data = exact;
    const lateLane = makeLane(document);
    globalThis.activeDocument = otherDoc;
    plugin.refreshWorkspaceLinkNotices();
    const thirdWindowLane = makeLane(otherDoc);
    const hidden = [add(first, exact), add(second, "2개 파일 의 2개 링크 링크를 업데이트했습니다."),
      popupNotice, add(lateLane, "Updated 1 link in 1 file."), add(thirdWindowLane, "Đã cập nhật 1 liên kết trong 1 tập tin.")];
    const failure = add(popupLane, "1개 파일의 링크를 업데이트하지 못했습니다.");
    const unrelated = add(second, "Updated 1 ticket.");
    plugin.queueTicketChangeNotice({ kind: "worknotes", message: "Routine success during conversion" });
    plugin.queueTicketChangeNotice({ kind: "worknotes", message: "Work-note refresh failed", failed: true });
    plugin.queueTicketChangeNotice({ kind: "status", message: "Unrelated status update" });
    window.clearTimeout(plugin.ticketNoticeTimer);
    plugin.flushTicketChangeNotices();
    function assertHost(value) { if (!value) throw Error("Progress must be in the settings document."); }
    window.testBatch = { plugin, messages, before, hidden, failure, unrelated, popupLane, progress, finishBatch, add, exact };
  }, source);
  await page.waitForFunction(() => testBatch.hidden.every(item => item.hidden), null, { timeout: 2500 });
  const seen = await page.evaluate(() => {
    const t = testBatch, visible = el => el.getClientRects().length > 0;
    return {
      hiddenVisible: t.hidden.some(visible),
      preserved: [t.before, t.failure, t.unrelated].every(visible),
      count: t.popupLane.querySelector(".snm-workspace-progress small").textContent,
      progress: t.popupLane.querySelector("progress").value,
      messages: t.messages,
    };
  });
  assert.deepEqual(seen, { hiddenVisible: false, preserved: true, count: "81 / 235", progress: 81, messages: ["Work-note refresh failed", "Unrelated status update"] });
  await page.evaluate(() => {
    const t = testBatch;
    t.progress.finish({ names: 235 });
    t.finishBatch();
  });
  await page.waitForFunction(() => !testBatch.plugin.stopWorkspaceLinkNotices);
  const after = await page.evaluate(async () => {
    const t = testBatch, item = t.add(t.popupLane, t.exact);
    t.plugin.queueTicketChangeNotice({ kind: "worknotes", message: "Routine success outside conversion" });
    window.clearTimeout(t.plugin.ticketNoticeTimer);
    t.plugin.flushTicketChangeNotices();
    await Promise.resolve();
    return { hidden: item.hidden, latest: t.messages.at(-1), title: t.popupLane.querySelector(".snm-workspace-progress strong").textContent };
  });
  assert.deepEqual(after, { hidden: false, latest: "Routine success outside conversion", title: "언어 전환 완료" });
  console.log("PASS conversion notices: exact duplicate Korean text, multiple containers and windows, late notices, 81/235 progress, preserved errors, and scope cleanup.");
} finally {
  await browser.close();
}
