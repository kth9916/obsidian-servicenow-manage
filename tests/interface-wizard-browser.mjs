// Optional, offline Chromium test: node tests/interface-wizard-browser.mjs
// The renderer and locale code are real; the Obsidian host and connections are fixtures.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const main = readFileSync(new URL("../main.js", import.meta.url), "utf8");
const slice = (start, end) => {
  const offset = main.indexOf(start), stop = main.indexOf(end, offset + start.length);
  assert(offset >= 0 && stop > offset, start);
  return main.slice(offset, stop);
};
const defaultDashboardPin = /^  dashboardAutoPin: true,$/m.test(main);
const source = "const FIRST_RUN_SETUP_VERSION = 1;\n" + slice("const INTERFACE_LANGUAGES", "class InterfaceLocaleRenderChild") +
  slice("function renderInterfaceLanguageSetting(", "const DESCRIPTION_TRANSLATION_LANGUAGES") +
  slice("class FirstRunSetupModal extends Modal", "\nclass ") +
  "return { FirstRunSetupModal, createInterfaceLocaleSurface, watchDashboardInterfaceDialogs };";

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 740 } });
  await page.setContent('<main id="fixture"></main><aside id="other">설정 완료</aside>');
  await page.addStyleTag({ content: readFileSync(new URL("../styles.css", import.meta.url), "utf8") });
  await page.evaluate(({ code, defaultDashboardPin }) => {
    Object.assign(HTMLElement.prototype, {
      createEl(tag, options = {}) {
        const el = document.createElement(tag);
        if (options.cls) el.className = options.cls;
        if (options.text != null) el.textContent = options.text;
        if (options.type) el.type = options.type;
        for (const [key, value] of Object.entries(options.attr || {})) el.setAttribute(key, value);
        this.append(el);
        return el;
      },
      createDiv(o) { return this.createEl("div", o); },
      createSpan(o) { return this.createEl("span", o); },
      empty() { this.replaceChildren(); },
      addClass(c) { this.classList.add(c); },
      setText(t) { this.textContent = t; },
      setAttr(k, v) { this.setAttribute(k, v); },
    });
    class Modal {
      constructor(app) {
        this.app = app;
        this.modalEl = document.querySelector("#fixture").createDiv({ cls: "modal snm-setup-modal" });
        this.titleEl = this.modalEl.createDiv({ cls: "modal-title" });
        this.contentEl = this.modalEl.createDiv({ cls: "modal-content" });
      }
    }
    class Setting {
      constructor(parent) {
        this.settingEl = parent.createDiv({ cls: "setting-item" });
        this.nameEl = this.settingEl.createDiv({ cls: "setting-item-name" });
        this.descEl = this.settingEl.createDiv({ cls: "setting-item-description" });
      }
      setName(value) { this.nameEl.setText(value); return this; }
      setDesc(value) { this.descEl.setText(value); return this; }
      add(tag, type, fn) {
        const el = this.settingEl.createEl(tag, { type });
        const api = {
          inputEl: el, selectEl: el, buttonEl: el, toggleEl: el,
          setValue(value) { if (type === "checkbox") el.checked = value; else el.value = value; return api; },
          setPlaceholder(value) { el.setAttribute("placeholder", value); return api; },
          setButtonText(value) { el.setText(value); return api; },
          setDisabled(value) { el.disabled = value; return api; },
          addOption(value, text) { el.createEl("option", { text, attr: { value } }); return api; },
          onChange(callback) { el.addEventListener("change", () => void callback(type === "checkbox" ? el.checked : el.value)); return api; },
          onClick(callback) { el.addEventListener("click", callback); return api; },
          setCta() { return api; },
        };
        fn(api); return this;
      }
      addText(fn) { return this.add("input", "text", fn); }
      addToggle(fn) { return this.add("input", "checkbox", fn); }
      addDropdown(fn) { return this.add("select", "", fn); }
      addButton(fn) { return this.add("button", "button", fn); }
    }
    const api = new Function("Modal", "Setting", "Notice", "ACCESS_TOKEN_KEY", "GOOGLE_CLIENT_SECRET_KEY", "GOOGLE_ACCESS_TOKEN_KEY", "GOOGLE_REFRESH_TOKEN_KEY", code)(Modal, Setting, class {}, "sn", "drive", "drive-auth", "drive-refresh");
    const plugin = {
      app: { plugins: { plugins: { dataview: { settings: { enableDataviewJs: true } } } } },
      settings: { rootFolder: "Demo", authMode: "bearer", interfaceLanguage: "ko", dashboardAutoPin: defaultDashboardPin, setupWizardVersion: 0 },
      saved: [], pinChecks: [],
      async savePluginData() { this.saved.push({ ...this.settings }); },
      async ensureWorkspaceScaffold() {},
      async ensurePinnedDashboardTab() { this.pinChecks.push({ enabled: this.settings.dashboardAutoPin, setupVersion: this.settings.setupWizardVersion }); },
      isReadingViewDefault: () => true, getSecret: () => "", hasOrganizationPack: () => false,
      getGooglePermissionInfo: () => ({ badge: "", hasDownloadPermission: false, permissionLabel: "", needsReauth: false }),
      rootFolder: () => "Demo", aiWikiFolder: () => "Demo/LLM WIKI",
      async setInterfaceLanguage(locale) { this.settings.interfaceLanguage = locale; surface.setLanguage(locale); },
    };
    const wizard = new api.FirstRunSetupModal(plugin.app, plugin);
    const surface = api.createInterfaceLocaleSurface(wizard.modalEl);
    const next = (step, locale) => { wizard.step = step; wizard.render(); surface.setLanguage(locale); };
    window.localeHarness = { api, plugin, wizard, surface, next };
    next(0, "ko");
  }, { code: source, defaultDashboardPin });

  const title = page.locator("#fixture .modal-title");
  const selector = page.locator("#fixture select").first();
  await selector.selectOption("en");
  assert.equal(await title.textContent(), "ServiceNow Manage setup · Start");
  assert.equal(await selector.inputValue(), "en");
  assert.equal(await page.locator("#fixture progress").getAttribute("aria-label"), "Setup progress");
  assert.equal(await page.locator("#other").textContent(), "설정 완료");
  const pinToggle = page.locator("#fixture .setting-item")
    .filter({ has: page.getByText("Automatically pin Work Dashboard", { exact: true }) }).locator('input[type="checkbox"]');
  assert.equal(await pinToggle.isChecked(), true, "Automatically pin is on by default on page one");
  await pinToggle.uncheck();
  await page.waitForFunction(() => localeHarness.plugin.saved.at(-1)?.dashboardAutoPin === false);
  assert.equal(await page.evaluate(() => localeHarness.plugin.pinChecks.length), 0, "The first setup step must not open an automatic tab");
  await selector.selectOption("vi");
  assert.equal(await page.locator("#fixture .setting-item").filter({ has: page.getByText("Tự động ghim Tổng quan công việc", { exact: true }) }).locator('input[type="checkbox"]').isChecked(), false);

  const leftovers = [];
  for (const locale of ["en", "vi"]) {
    for (let step = 0; step < 8; step++) {
      const captions = await page.evaluate(async ([step, locale]) => {
        window.localeHarness.next(step, locale);
        await Promise.resolve();
        const root = document.querySelector("#fixture");
        return [...root.innerText.split("\n"), ...Array.from(root.querySelectorAll("option,[placeholder],[aria-label]"), n => n.getAttribute("placeholder") || n.getAttribute("aria-label") || n.textContent)];
      }, [step, locale]);
      for (const caption of new Set(captions.map(text => text.trim()))) {
        if (/[가-힣]/.test(caption)) leftovers.push(`${locale} step ${step + 1}: ${caption}`);
      }
    }
  }
  assert.deepEqual(leftovers, []);
  for (const [locale, expected] of [["en", "Enabled"], ["vi", "Đã bật"]]) {
    const pinSummary = await page.evaluate(async locale => {
      const { plugin, next } = localeHarness;
      plugin.settings.dashboardAutoPin = true;
      next(7, locale);
      await Promise.resolve();
      const value = document.querySelectorAll("#fixture .snm-setup-summary-row")[1].querySelector("span").textContent;
      plugin.settings.dashboardAutoPin = false;
      return value;
    }, locale);
    assert.equal(pinSummary, expected);
  }

  for (const locale of ["en", "vi"]) {
    const configured = await page.evaluate(async locale => {
      const { plugin, next } = window.localeHarness;
      plugin.settings.googleClientId = "fixture-client";
      plugin.settings.googleAccountEmail = "reader@example.test";
      plugin.getSecret = () => "fixture-only";
      plugin.getGooglePermissionInfo = () => ({
        badge: "⚠ 메타데이터 전용 (재인증 필요)",
        hasDownloadPermission: false, needsReauth: true,
        permissionLabel: "메타데이터 전용 (drive.metadata.readonly · 다운로드 권한 없음)",
      });
      plugin.organizationPack = { name: "Fixture Pack", version: "1.0", packId: "fixture" };
      plugin.hasOrganizationPack = () => true;
      next(4, locale);
      await Promise.resolve();
      const drive = document.querySelector("#fixture").innerText;
      next(5, locale);
      await Promise.resolve();
      const pack = document.querySelector("#fixture").innerText;
      plugin.rootFolder = () => "설정 완료";
      next(7, locale);
      const rawFolder = document.querySelector("#fixture .snm-setup-summary-row [data-no-interface-locale]").textContent;
      return { drive, pack, rawFolder };
    }, locale);
    assert.match(configured.drive, /reader@example\.test/);
    assert.doesNotMatch(configured.drive, /[가-힣]/);
    assert.match(configured.pack, /Fixture Pack/);
    assert.doesNotMatch(configured.pack, /[가-힣]/);
    assert.equal(configured.rawFolder, "설정 완료");
  }

  const portal = await page.evaluate(async () => {
    const { api, wizard, surface, next } = window.localeHarness;
    next(0, "vi");
    const dispose = api.watchDashboardInterfaceDialogs(document, root => {
      const layer = api.createInterfaceLocaleSurface(root); layer.setLanguage("vi");
      return () => layer.dispose();
    });
    const modal = document.body.createDiv({ cls: "opus-modal-backdrop" });
    modal.createEl("h3", { text: "3. 미리보기" });
    modal.createEl("button", { text: "메모 입력" });
    const userValue = modal.createEl("p", { text: "메모 입력", attr: { "data-no-interface-locale": "" } });
    await new Promise(resolve => setTimeout(resolve, 0));
    const seen = [modal.querySelector("h3").textContent, modal.querySelector("button").textContent, userValue.textContent];
    modal.remove(); dispose();
    surface.setLanguage("ko");
    return [...seen, wizard.titleEl.textContent];
  });
  assert.deepEqual(portal, ["3. Xem trước", "Nhập ghi chú", "메모 입력", "ServiceNow Manage 초기 설정 · 시작"]);
  const completion = await page.evaluate(async () => {
    const { wizard, plugin } = localeHarness;
    wizard.close = () => {};
    await wizard.complete(true);
    plugin.settings.dashboardAutoPin = true;
    await wizard.complete(false);
    return plugin.pinChecks;
  });
  assert.deepEqual(completion, [{ enabled: false, setupVersion: 1 }, { enabled: true, setupVersion: 1 }]);
  console.log("PASS localized Chromium wizard: 8 steps in English and Vietnamese, default dashboard pin and opt-out, connected branches, immediate switch, portal, and original text.");
} finally { await browser.close(); }
