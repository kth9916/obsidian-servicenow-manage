const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), crypto = require("node:crypto");
const schema = require("../resources/ticket-properties.js");
const main = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8");
const dashboard = fs.readFileSync(path.join(__dirname, "../resources/업무현황.md"), "utf8");
const methods = [
  "workspaceNotePath", "aiWikiNotePath", "saveWorkspaceUpgradeBackup", "upgradeLegacyTicketProperties",
  "workspaceLocalizedNoteSpecs", "workspaceUsesAutomaticLinkUpdates", "workspaceRenameMatchesSignature",
  "verifyRenamedTicketLink", "upgradeWorkspaceNoteNames", "reconcileWorkspaceLocale", "ensureDashboardRuntime",
  "dashboardPath", "ticketTemplatePath", "workNotesTemplatePath", "aiPromptTemplatePath",
  "jiraCommentArchiveNames", "relatedIndexNames", "rootTicketIdFromPathStructure", "createTicketNote", "createLocatedTicket", "ticketLocations", "setInterfaceLanguage"
];
function method(name) {
  const start = main.search(new RegExp(`^  (?:async )?${name}\\(`, "m"));
  assert(start >= 0, name);
  const rest = main.slice(start), end = rest.slice(1).search(/\n  (?:async )?\w+\(/);
  return rest.slice(0, end + 1);
}
const functionSource = name => main.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0];
const root = "CLV Example/Operations", tickets = `${root}/티켓`, id = "CR0000000";
class File {
  constructor(filePath, text) {
    this.setPath(filePath);
    this.extension = "md";
    this.stat = { mtime: 1 };
    this.text = text;
  }
  setPath(filePath) { this.path = filePath; this.parent = { path: path.posix.dirname(filePath) }; }
}
function fields(text) {
  const result = {};
  for (const line of text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]?.split(/\r?\n/) || []) {
    const match = /^([^:]+):\s*(.*)$/.exec(line);
    if (match) result[match[1]] = /^["[]/.test(match[2]) ? JSON.parse(match[2]) : match[2];
  }
  return result;
}
function fixture({ locale = "ko", autoLinks = true, backupFails = false, oldDashboard = true } = {}) {
  const notices = [], ops = [], opened = [], files = new Map(), privateFiles = new Map();
  const make = (name, text) => { const file = new File(name, text); files.set(name, file); return file; };
  const src = main.slice(main.indexOf("const WORK_NOTE_NAMES ="), main.indexOf("const WORKSPACE_PROPERTY_VERSION = 1;") + "const WORKSPACE_PROPERTY_VERSION = 1;".length);
  const context = vm.createContext({
    ...schema, crypto, activeInterfaceLanguage: "ko", PLUGIN_ID: "servicenow-manage", TFile: File, Notice: class { constructor(message) { notices.push(message); } },
    normalizePath: value => value.replaceAll("\\", "/"), normalizeTicketId: value => String(value || "").toUpperCase(),
    ticketCategory: id => id.match(/^(CR|SR|INC)/)?.[1] || "",
    interfaceLanguage: value => ["ko", "en", "vi"].includes(value) ? value : "ko",
    relatedNoteFrontmatter: fields
  });
  const helpers = ["cleanDashboardFrontmatter", "upgradeDashboardRuntime", "retargetWorkspaceWikiLinks", "ticketNoteSignature", "isManagedWorkspaceDashboard"];
  const plugin = vm.runInContext(src + "\nconst ticketActivityHash = value => crypto.createHash('sha256').update(String(value)).digest('hex');\n"
    + helpers.map(functionSource).join("\n") + ";\nnew (class {\n" + methods.map(method).join("\n") + "\n})();", context);
  const notePath = `${tickets}/${id}/${id}.md`;
  const original = '---\nid: CR0000000\ncategory: CR\n작업예정일: 2026-12-05\n워킹노트: "[[CR0000000 워킹노트]]"\n---\n# Existing ticket\n\nManual content.\n';
  const ticket = make(notePath, original);
  const other = make("Other root/티켓/CR0000000/CR0000000.md", original);
  const dashboardText = dashboard.replaceAll("__SERVICENOW_ROOT_FOLDER__", root);
  const stale = dashboardText.replace(/const DASHBOARD_RUNTIME_VERSION = "[^"]+";/, 'const DASHBOARD_RUNTIME_VERSION = "2.11.10";')
    .replace("?.ticketTemplatePath?.()", "?.oldTemplatePath?.()");
  const front = "---\nmy_tags: example\n---\n\nPersonal dashboard introduction.\n", end = "\nPersonal footer.\n";
  const home = make(`${root}/업무현황.md`, front + (oldDashboard ? stale : dashboardText) + end);
  const template = make(`${root}/Templates/티켓 템플릿.md`, '---\nid: "{{ticketId}}"\n---\ncustom ticket template\n');
  const work = make(`${tickets}/${id}/${id} 워킹노트.md`, "```servicenow-manage\nticket: CR0000000\n```\n\nPersonal work note text.");
  const related = make(`${tickets}/${id}/관련 문서/${id}_관련문서.md`, "type used by the fixture only");
  related.text = "type: unrelated manual note";
  const manual = make(`${root}/My Notes.md`, "Keep this note unchanged.");
  const state = { backupFails };
  const rename = async (file, next, mode) => {
    assert(!files.has(next), "No overwrite on rename");
    assert(privateFiles.size, "Must back up before renaming");
    ops.push({ event: mode, from: file.path, next });
    files.delete(file.path); file.setPath(next); files.set(next, file);
    // Deliberately leave frontmatter links unchanged to exercise repair.
  };
  const process = async (file, edit) => {
    const next = edit(file.text);
    if (next === file.text) return;
    assert(privateFiles.size, "Must back up before rewriting a note");
    ops.push({ event: "write", file: file.path });
    file.text = next; file.stat.mtime++;
  };
  plugin.settings = { rootFolder: root, interfaceLanguage: locale, aiWikiEnabled: false };
  plugin.data = { workspaceLocaleUpgrades: {} };
  plugin.rootFolder = () => plugin.settings.rootFolder;
  plugin.ticketsFolder = () => `${plugin.rootFolder()}/티켓`;
  plugin.ticketRelatedNotesFolder = ticketId => `${plugin.ticketsFolder()}/${ticketId}/관련 문서`;
  plugin.templateFolder = () => `${plugin.rootFolder()}/Templates`;
  plugin.readBundledDashboard = async () => dashboard;
  plugin.savePluginData = async () => {};
  plugin.ensureWorkspaceScaffold = async () => { throw Error("Reusing an existing ticket must not scaffold or fetch."); };
  plugin.app = {
    vault: {
      configDir: ".obsidian", getConfig: () => autoLinks,
      adapter: { exists: async key => privateFiles.has(key) || files.has(key), mkdir: async () => {},
        read: async key => privateFiles.get(key),
        write: async (key, value) => { if (state.backupFails) throw Error("simulated backup failure"); ops.push({ event: "backup", key }); privateFiles.set(key, value); } },
      getMarkdownFiles: () => [...files.values()], getAbstractFileByPath: key => files.get(key) || null,
      read: async file => file.text, process, rename: (file, next) => rename(file, next, "no-dialog rename")
    },
    fileManager: {
      renameFile: (file, next) => rename(file, next, "Obsidian rename"),
      processFrontMatter: (file, edit) => process(file, text => {
        const before = fields(text); edit(before);
        return text.replace(/^---\r?\n[\s\S]*?\r?\n---/, "---\n" +
          Object.entries(before).map(([key, value]) => key + ": " + JSON.stringify(value)).join("\n") + "\n---");
      })
    },
    metadataCache: { resolvedLinks: { [manual.path]: { [home.path]: 1 } } },
    workspace: { getLeaf: () => ({ openFile: async file => opened.push(file) }) }
  };
  return { plugin, files, ops, opened, notices, state, privateFiles, make, ticket, other, original, home, front, end, template, work, manual, related,
    noteSignature: vm.runInContext("ticketNoteSignature", context) };
}

(async () => {
  const f = fixture();
  const { plugin, files, home, ticket, work } = f;
  const beforeCount = files.size;
  await plugin.reconcileWorkspaceLocale(); // Normal upgrade, no user confirmation.
  assert.equal(home.path, `${root}/업무현황.md`);
  assert.equal(fields(ticket.text).scheduled_work_date, "2026-12-05");
  assert(!Object.hasOwn(fields(ticket.text), "작업예정일"));
  assert.equal(fields(ticket.text).work_notes, "[[CR0000000 워킹노트]]");
  assert.equal(f.other.text, f.original, "Never migrate a different work root.");
  assert(home.text.startsWith(f.front) && home.text.endsWith(f.end));
  assert.equal((home.text.match(/const DASHBOARD_RUNTIME_VERSION/g) || []).length, 1, "The managed runtime appears only once.");
  const afterUpgradeOps = f.ops.length;
  await plugin.reconcileWorkspaceLocale();
  assert.equal(f.ops.length, afterUpgradeOps, "Do not repeatedly migrate on startup.");
  for (const [locale, name] of [["en", "Work Dashboard.md"], ["vi", "Tổng quan công việc.md"], ["ko", "업무현황.md"]]) {
    const oldSignature = f.noteSignature(ticket.text, fields(ticket.text));
    await plugin.setInterfaceLanguage(locale);
    assert.equal(home.path, `${root}/${name}`);
    assert.equal(files.get(plugin.dashboardPath()), home, "Reuse the same file object.");
    assert.equal(files.size, beforeCount, "Never scaffold another dashboard, ticket, or archive.");
    assert.equal(files.get(`${tickets}/${id}/${id}.md`), ticket);
    assert.equal(fields(ticket.text).work_notes, `[[${path.posix.basename(work.path, ".md")}]]`, "Retarget the managed link if Obsidian didn't.");
    assert(plugin.workspaceRenameMatchesSignature(ticket.path, ticket.text, fields(ticket.text), oldSignature));
    assert(!plugin.workspaceRenameMatchesSignature(ticket.path, ticket.text + " New work.", fields(ticket.text), oldSignature));
    assert(home.text.startsWith(f.front) && home.text.endsWith(f.end));
    assert.equal(f.manual.text, "Keep this note unchanged.");
    assert.equal(f.related.text, "type: unrelated manual note");
    await plugin.createTicketNote(id);
    assert.equal(f.opened.at(-1), ticket, "Registering the same ticket opens the original.");
  }

  const existingEnglishUser = fixture({ locale: "en" });
  await existingEnglishUser.plugin.reconcileWorkspaceLocale();
  assert.equal(existingEnglishUser.home.path, `${root}/Work Dashboard.md`, "An update uses the saved language automatically.");
  assert.equal(existingEnglishUser.template.path, `${root}/Templates/Ticket Template.md`);
  assert.equal(fields(existingEnglishUser.ticket.text).scheduled_work_date, "2026-12-05");
  assert.equal(existingEnglishUser.plugin.aiPromptTemplatePath(), `${root}/지침/AI Prompt Template.md`);

  const collision = fixture({ locale: "en" });
  const separate = collision.make(`${root}/Work Dashboard.md`, "Do not overwrite this existing note.");
  collision.ticket.text = collision.ticket.text.replace("작업예정일: 2026-12-05", "작업예정일: 2026-12-05\nscheduled_work_date: 2026-12-06");
  await collision.plugin.reconcileWorkspaceLocale();
  assert.equal(collision.files.get(collision.plugin.dashboardPath()), collision.home);
  assert.equal(separate.text, "Do not overwrite this existing note.");
  assert.equal(fields(collision.ticket.text).scheduled_work_date, "2026-12-06");
  assert.equal(fields(collision.ticket.text)["작업예정일"], "2026-12-05", "Conflicting data is not overwritten.");

  const disabled = fixture({ locale: "en", autoLinks: false });
  await disabled.plugin.reconcileWorkspaceLocale();
  assert.equal(disabled.home.path, `${root}/업무현황.md`, "Respect disabled link updates for linked notes.");
  assert(!disabled.ops.some(op => op.event === "Obsidian rename"), "No rename confirmation dialog.");
  assert.equal(disabled.files.get(disabled.plugin.dashboardPath()), disabled.home);

  const bad = fixture({ locale: "en", backupFails: true, oldDashboard: false });
  await bad.plugin.reconcileWorkspaceLocale();
  assert.equal(bad.ticket.text, bad.original);
  assert.equal(bad.home.path, `${root}/업무현황.md`);
  bad.state.backupFails = false;
  await bad.plugin.reconcileWorkspaceLocale();
  assert.equal(bad.home.path, `${root}/Work Dashboard.md`, "A transient backup failure can recover on the next run.");
  assert.equal(fields(bad.ticket.text).scheduled_work_date, "2026-12-05");
  console.log("Workspace localization passed: automatic upgrade, same files across three locales, exact ticket reuse, backups, preserved manual notes, collisions, and no link prompts.");
})().catch(error => { console.error(error); process.exitCode = 1; });
