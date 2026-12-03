const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const method = name => source.match(new RegExp("^  (?:async )?" + name + "\\([^]*?\\n  \\}", "m"))[0];
const fn = name => source.match(new RegExp("^function " + name + "\\([^]*?\\n\\}", "m"))[0];
const names = { ko: "업무현황.md", en: "Work Dashboard.md", vi: "Tổng quan công việc.md" };
const root = "Team/Work";
const managed = '```dataviewjs\nconst ROOT_FOLDER = "Team/Work";\n// opus-dashboard\n```';
const dashboardPath = lang => `${root}/${names[lang]}`;
class TFile {
  constructor(filePath, body) { this.path = filePath; this.body = body; this.stat = { mtime: 1 }; }
}
class Tab {
  constructor(file, pinned = false) {
    this.data = file ? { type: "markdown", state: { file, mode: "preview", source: false }, pinned } : { type: "empty" };
    this.events = [];
  }
  getViewState() { return this.data; } // A deferred tab need not have a loaded .view.file.
  setPinned(value) { this.events.push(["pin", value]); this.data.pinned = value; }
  async setViewState(state) { this.events.push(["restore", state.active]); this.data = state; }
  async openFile(file, view) {
    this.events.push(["open", view.active]);
    this.data = { type: "markdown", state: { file: file.path }, pinned: false };
  }
}

function fixture({ behavior = "drops-pin", locale = "ko", open = true, pinned = true, automatic = false, body = managed } = {}) {
  const file = new TFile(dashboardPath(locale), body);
  const tab = new Tab(file.path, pinned);
  const unrelated = new Tab("Other/Personal.md", true);
  const foreign = new Tab("Other/Work Dashboard.md", true);
  const tabs = open ? [unrelated, tab, foreign] : [unrelated, foreign];
  const files = new Map([[file.path, file]]);
  const events = [];
  const workspace = {
    layoutReady: true,
    iterateAllLeaves: fn => tabs.forEach(fn),
    getLeaf(kind) {
      assert.equal(kind, "tab", "Do not repurpose another tab");
      const fresh = new Tab();
      tabs.push(fresh);
      events.push("new-tab");
      return fresh;
    }
  };
  const context = vm.createContext({ TFile, console, normalizePath: value => value, WORKSPACE_NOTE_NAMES: { dashboard: names }, FIRST_RUN_SETUP_VERSION: 1,
    interfaceLanguage: value => value in names ? value : "ko", activeInterfaceLanguage: locale });
  const methods = ["dashboardTabStates", "capturePinnedDashboardTabs", "restorePinnedDashboardTabs", "pinDashboardFileTab",
    "ensurePinnedDashboardTab", "dashboardPath", "workspaceNotePath", "upgradeWorkspaceNoteNames", "setInterfaceLanguage"];
  const plugin = vm.runInContext(fn("isManagedWorkspaceDashboard") + "\nnew (class {\n" + methods.map(method).join("\n") + "\n})()", context);
  plugin.settings = { dashboardAutoPin: automatic, interfaceLanguage: locale, setupWizardVersion: 1 };
  plugin.rootFolder = () => root;
  plugin.savePluginData = async () => {};
  plugin.workspaceUsesAutomaticLinkUpdates = async () => true;
  plugin.workspaceLocalizedNoteSpecs = () => [{ names, folders: [root], owned: text => text === managed }];
  plugin.saveWorkspaceUpgradeBackup = async () => { events.push("backup"); };
  plugin.verifyRenamedTicketLink = async () => {};
  plugin.reconcileWorkspaceLocale = () => plugin.upgradeWorkspaceNoteNames([], root, plugin.settings.interfaceLanguage, () => true);
  plugin.app = { workspace,
    vault: { adapter: { exists: async key => files.has(key) }, getAbstractFileByPath: key => files.get(key), read: async item => item.body },
    fileManager: {
      async renameFile(item, next) {
        assert(events.includes("backup"), "Save a backup before renaming");
        const from = item.path;
        files.delete(from);
        item.path = next;
        files.set(next, item);
        const oldTab = tabs.find(leaf => leaf.data.state?.file === from);
        if (!oldTab) return;
        if (behavior === "drops-pin" || behavior === "native-keeps-pin") {
          // Mutate the state object in place, like a deferred view could.
          oldTab.data.state.file = next;
          if (behavior === "drops-pin") oldTab.data.pinned = false;
        }
        if (behavior === "empty") oldTab.data = { type: "empty" };
        if (behavior === "detached" || behavior === "already-open") tabs.splice(tabs.indexOf(oldTab), 1);
        if (behavior === "already-open") tabs.push(new Tab(next));
        if (behavior === "reused-by-user") oldTab.data = { type: "markdown", state: { file: "Other/Another Note.md" }, pinned: false };
      }
    }
  };
  return { plugin, file, tab, unrelated, foreign, tabs, files, events, workspace };
}

(async () => {
  const switcher = fixture();
  for (const locale of ["en", "vi", "ko"]) {
    await switcher.plugin.setInterfaceLanguage(locale);
    assert.equal(switcher.file.path, dashboardPath(locale));
    assert.equal(switcher.tabs[1], switcher.tab);
    assert.equal(switcher.tab.data.state.file, dashboardPath(locale));
    assert.equal(switcher.tab.data.state.mode, "preview");
    assert.equal(switcher.tab.data.pinned, true);
  }
  assert.equal(switcher.files.size, 1, "A language switch must keep one dashboard file");
  assert.equal(switcher.tabs.length, 3);
  assert.deepEqual(switcher.unrelated.events, []);
  assert.deepEqual(switcher.foreign.events, []);

  const stable = fixture({ behavior: "native-keeps-pin" });
  await stable.plugin.setInterfaceLanguage("en");
  assert.deepEqual(stable.tab.events, [], "Leave native tab and pin intact when there is nothing to repair");
  for (const behavior of ["stale", "empty"]) {
    const sameTab = fixture({ behavior });
    await sameTab.plugin.setInterfaceLanguage("en");
    assert.equal(sameTab.tabs[1], sameTab.tab);
    assert.equal(sameTab.tab.data.state.file, dashboardPath("en"));
    assert.equal(sameTab.tab.data.state.mode, "preview");
    assert.equal(sameTab.tab.data.pinned, true);
    assert.deepEqual(sameTab.tab.events, [["restore", false]]);
  }
  for (const behavior of ["detached", "already-open", "reused-by-user"]) {
    const recovery = fixture({ behavior });
    await recovery.plugin.setInterfaceLanguage("en");
    const matches = recovery.tabs.filter(tab => tab.data.state?.file === dashboardPath("en"));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].data.pinned, true);
    assert.equal(recovery.events.includes("new-tab"), behavior !== "already-open");
    if (behavior !== "already-open") assert.deepEqual(matches[0].events[0], ["open", false]);
    assert.deepEqual(recovery.unrelated.events, []);
    if (behavior === "reused-by-user") assert.equal(recovery.tab.data.state.file, "Other/Another Note.md");
  }
  const unpinned = fixture({ pinned: false });
  await unpinned.plugin.setInterfaceLanguage("en");
  assert.equal(unpinned.tab.data.pinned, false);
  assert(!unpinned.events.includes("new-tab"), "Manual unpinned tabs must stay unpinned without opting in");
  const startup = fixture({ locale: "vi", open: false, automatic: true });
  assert.deepEqual(await Promise.all([startup.plugin.ensurePinnedDashboardTab(), startup.plugin.ensurePinnedDashboardTab()]), [true, true]);
  const reopened = startup.tabs.find(tab => tab.data.state?.file === dashboardPath("vi"));
  assert.deepEqual(reopened.events, [["open", false], ["pin", true]]);
  await startup.plugin.ensurePinnedDashboardTab();
  assert.equal(startup.events.filter(event => event === "new-tab").length, 1);
  startup.plugin.settings.dashboardAutoPin = false;
  assert.equal(await startup.plugin.ensurePinnedDashboardTab(), false);
  assert.equal(reopened.data.pinned, true, "Turning off automatic pinning does not unpin a user's tab");

  const current = fixture({ locale: "en", pinned: false, automatic: true });
  assert.equal(await current.plugin.ensurePinnedDashboardTab(), true);
  assert.deepEqual(current.tab.events, [["pin", true]], "Pin the currently open unpinned dashboard instead of reopening it");
  const incompatible = fixture({ locale: "en", body: "Personal note with a similar name.", automatic: true });
  assert.equal(await incompatible.plugin.ensurePinnedDashboardTab(), false);
  assert.deepEqual(incompatible.tab.events, []);
  const loading = fixture({ open: false, automatic: true });
  loading.workspace.layoutReady = false;
  assert.equal(await loading.plugin.ensurePinnedDashboardTab(), false);
  assert(!loading.events.includes("new-tab"));
  const firstRun = fixture({ open: false, automatic: true });
  firstRun.plugin.settings.setupWizardVersion = 0;
  assert.equal(await firstRun.plugin.ensurePinnedDashboardTab(), false, "Wait for the user to see the first setup page");
  await firstRun.plugin.setInterfaceLanguage("vi");
  assert(!firstRun.events.includes("new-tab"), "Choosing a setup language does not open the dashboard early");
  firstRun.plugin.settings.setupWizardVersion = 1;
  assert.equal(await firstRun.plugin.ensurePinnedDashboardTab(), true);
  assert(firstRun.tabs.some(tab => tab.data.state?.file === dashboardPath("vi") && tab.data.pinned));
  assert.match(source, /await this\.ensureWorkspaceScaffold\(\);\s+await this\.ensurePinnedDashboardTab\(\);/);
  assert.match(source, /setName\("업무현황 탭 자동 고정"\)/);
  assert.match(source, /const DEFAULT_SETTINGS = \{\s+interfaceLanguage: "ko",\s+dashboardAutoPin: true,/);
  console.log("Dashboard pinning: three language switches, preserved/deferred/empty/reused tabs, native pin, background recovery, startup, opt-in and unrelated tabs.");
})().catch(error => { console.error(error); process.exitCode = 1; });
