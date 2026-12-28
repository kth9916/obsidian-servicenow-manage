const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../resources/업무현황.md'), 'utf8');
const extract = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    for (const kind of ['memo', 'cell']) {
      const page = await browser.newPage();
      await page.setContent('<style>.opus-modal-backdrop{position:fixed;inset:0;display:grid;place-items:center}.opus-note-modal{padding:20px;width:400px}textarea{width:350px;height:90px;display:block}</style>');
      await page.addScriptTag({content: `
        let closeActiveExportEditor;
        const editButton = document.createElement('button'), renderPreview = () => {};
        const exportTasks = () => [{ticketId:'SR0000001'}], exportFields = [{key:'ticket'}];
        const memoKey = task => task.ticketId, jiraExportValue = (_, task) => task.ticketId;
        const jiraMemoValues = new Map([['SR0000001','Original text']]);
        ${extract('function createExportEditor(', 'async function applyExportChanges(')}
        ${extract('function openMemoEditor()', 'function syncFilterActions(')}
        if ('${kind}' === 'memo') openMemoEditor();
        else {
          const field = document.createElement('textarea');
          field.value = 'Original text';
          createExportEditor('Memo').content.append(field);
        }
      `});
      const input = page.locator('textarea');
      const box = await input.boundingBox();
      await page.mouse.move(box.x + box.width - 8, box.y + 9);
      await page.mouse.down();
      await page.mouse.move(5, 5, {steps:20});
      await page.mouse.up();
      assert.equal(await input.count(), 1, kind + ': drag outside closed editor');
      assert.equal(await input.evaluate(el => el.selectionEnd - el.selectionStart), 13);
      await page.keyboard.press('Backspace');
      assert.equal(await input.inputValue(), '');
      await page.keyboard.insertText('새 메모');
      assert.equal(await input.inputValue(), '새 메모');
      await page.mouse.click(5, 5);
      assert.equal(await input.count(), 1);
      await page.locator('.opus-note-close').click();
      assert.equal(await input.count(), 0);
      console.log(kind + ': drag, delete, replace and explicit close passed');
      await page.close();
    }
    assert.doesNotMatch(extract('function openJiraExportModal(', 'function todoCalendarDate('), /backdrop\.addEventListener\("click"/i);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
