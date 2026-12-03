import { createHash, randomBytes } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import schema from "../resources/ticket-properties.js";

const { TICKET_PROPERTY_ALIASES, planTicketPropertyRename } = schema;
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const idPattern = /^(?:CR|SR|INC)\d+$/i;

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function verifyFile(vault, target) {
  if (!isInside(vault, target) || !fs.lstatSync(target).isFile() || path.relative(target, fs.realpathSync(target)) !== "") {
    throw Error(`Not a regular file in the selected vault: ${path.relative(vault, target)}`);
  }
}

function propertyTypeUpdate(text) {
  const config = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!config?.types || Array.isArray(config.types) || typeof config.types !== "object") throw Error("Unknown Obsidian property types format.");
  const added = [], conflicts = [];
  for (const [field, aliases] of Object.entries(TICKET_PROPERTY_ALIASES)) {
    const matches = [...new Set(Object.entries(config.types)
      .filter(([key]) => aliases.some(alias => alias.toLowerCase() === key.toLowerCase()))
      .map(([, type]) => type))];
    if (!matches.length) continue;
    const existing = config.types[field];
    if (matches.length > 1 || (existing && existing !== matches[0])) {
      conflicts.push({ field, keys: aliases });
    } else if (!existing) {
      config.types[field] = matches[0];
      added.push({ from: aliases[0], to: field });
    }
  }
  // Preserve legacy registrations; they may still type unrelated notes.
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return {
    text: added.length ? (JSON.stringify(config, null, 2) + "\n").replaceAll("\n", newline) : text,
    renamed: added,
    conflicts
  };
}

function dashboardBlock(text) {
  const matches = [...text.matchAll(/^```dataviewjs[ \t]*\r?\n[\s\S]*?^```[ \t]*(?=\r?$)/gm)];
  if (matches.length !== 1) throw Error("Expected exactly one DataviewJS block in the dashboard.");
  return matches[0];
}

export function mergeDashboardCode(current, baseline, bundled) {
  const liveBlock = dashboardBlock(current), baseBlock = dashboardBlock(baseline), newBlock = dashboardBlock(bundled);
  const normalized = text => text.replaceAll("\r\n", "\n");
  let merged = normalized(newBlock[0]) + "\n";
  if (normalized(liveBlock[0]) !== normalized(baseBlock[0])) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snm-dashboard-merge-"));
    const files = ["current.md", "baseline.md", "updated.md"].map(name => path.join(temp, name));
    try {
      [liveBlock, baseBlock, newBlock].forEach(([block], i) => fs.writeFileSync(files[i], normalized(block) + "\n", { flag: "wx" }));
      const result = spawnSync("git", ["merge-file", "-p", "--", ...files], { encoding: "utf8", maxBuffer: 5 * 1024 * 1024 });
      if (result.status !== 0) throw Error("Dashboard merge needs manual review; the live file was not overwritten.");
      merged = result.stdout;
    } finally {
      for (const file of files) if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(temp);
    }
  }
  const code = merged.replace(/\n$/, "");
  const formatted = liveBlock[0].includes("\r\n") ? code.replaceAll("\n", "\r\n") : code;
  return current.slice(0, liveBlock.index) + formatted + current.slice(liveBlock.index + liveBlock[0].length);
}

export function buildMigrationPlan({ vaultDir, rootName, commonTemplate, analysisGuides, dashboardCommit, install = false }) {
  const vault = fs.realpathSync(vaultDir);
  const configured = String(rootName).replaceAll("\\", "/");
  if (configured.split("/").some(segment => !segment || segment === "." || segment === ".." || /[:\r\n]/.test(segment))) {
    throw Error("Choose a work-root folder relative to the vault.");
  }
  const root = path.resolve(vault, configured), tickets = path.join(root, "티켓");
  if (!isInside(vault, tickets) || path.relative(tickets, fs.realpathSync(tickets)) !== "") {
    throw Error("Ticket folder is outside the selected work root.");
  }
  const files = [], conflicts = [], counts = { tickets: 0, properties: 0, templates: 0, guides: 0, dashboard: 0, types: 0, plugin: 0 };
  const seen = new Set();
  function add(target, kind, transform) {
    if (seen.has(target)) throw Error("A migration target was selected twice.");
    seen.add(target);
    verifyFile(vault, target);
    const before = fs.readFileSync(target);
    const result = transform(before);
    const relative = path.relative(vault, target).split(path.sep).join("/");
    for (const conflict of result.conflicts || []) conflicts.push({ file: relative, ...conflict });
    const after = Buffer.isBuffer(result.text) ? result.text : Buffer.from(result.text, "utf8");
    if (before.equals(after)) return;
    files.push({ target, relative, kind, before, after, beforeSha: digest(before), afterSha: digest(after) });
    counts[kind]++;
    if (kind === "tickets") counts.properties += result.renamed.length;
  }
  function addNote(target, kind) {
    add(target, kind, before => {
      const input = before.toString("utf8");
      if (!Buffer.from(input, "utf8").equals(before)) throw Error("A note is not valid UTF-8; no changes were applied.");
      const result = planTicketPropertyRename(input);
      if (!result.hasFrontmatter) throw Error(`No delimited frontmatter: ${path.relative(vault, target)}`);
      return result;
    });
  }
  let scannedTickets = 0;
  for (const folder of fs.readdirSync(tickets, { withFileTypes: true }).filter(entry => entry.isDirectory() && idPattern.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(tickets, folder.name, folder.name + ".md");
    if (!fs.existsSync(file)) continue;
    addNote(file, "tickets");
    scannedTickets++;
  }
  if (!scannedTickets) throw Error("No ticket originals were found in the selected work root.");
  const pluginTemplate = path.join(root, "Templates", "티켓 템플릿.md");
  if (fs.existsSync(pluginTemplate)) addNote(pluginTemplate, "templates");
  if (commonTemplate) addNote(path.join(vault, "Templates", "템플릿.md"), "templates");
  if (analysisGuides) {
    for (const name of ["AI 내용.md", "CR_TEMPLATE.md", "SR_TEMPLATE.md", "INC_TEMPLATE.md"]) {
      const guide = path.join(root, "지침", name);
      if (fs.existsSync(guide)) add(guide, "guides", before => ({
        // Only update explicit property instructions, not existing filenames.
        text: before.toString("utf8")
          .replace(/`BS-한글`(?= +property\b)/g, "`bs_translation`")
          .replace(/BS-한글(?= +(필드|속성))/g, "bs_translation")
      }));
    }
  }
  const propertyTypes = path.join(vault, ".obsidian", "types.json");
  if (fs.existsSync(propertyTypes)) add(propertyTypes, "types", before => propertyTypeUpdate(before.toString("utf8")));

  if (dashboardCommit) {
    if (!/^[0-9a-f]{7,40}$/i.test(dashboardCommit)) throw Error("Pass the verified previous dashboard commit hash.");
    const asset = "resources/업무현황.md";
    const configure = text => text.replaceAll("__SERVICENOW_ROOT_FOLDER__", configured);
    const baseline = configure(execFileSync("git", ["show", `${dashboardCommit}:${asset}`], { cwd: pluginDir, encoding: "utf8", maxBuffer: 5 * 1024 * 1024 }));
    const bundled = configure(fs.readFileSync(path.join(pluginDir, asset), "utf8"));
    add(path.join(root, "업무현황.md"), "dashboard", before => ({ text: mergeDashboardCode(before.toString("utf8"), baseline, bundled) }));
  }
  if (install) {
    for (const filename of ["main.js", "styles.css", "manifest.json"]) {
      add(path.join(vault, ".obsidian", "plugins", "servicenow-manage", filename), "plugin",
        () => ({ text: fs.readFileSync(path.join(pluginDir, filename)) }));
    }
  }
  const planHash = digest(JSON.stringify({
    vault, configured, scannedTickets, conflicts,
    files: files.map(({ relative, beforeSha, afterSha }) => [relative, beforeSha, afterSha])
  }));
  return { vault, scannedTickets, files, conflicts, counts, planHash };
}

function writeChecked(target, contents, expectedBefore) {
  const temp = path.join(path.dirname(target), ".snm-properties-" + randomBytes(12).toString("hex") + ".tmp");
  try {
    fs.writeFileSync(temp, contents, { flag: "wx" });
    if (digest(fs.readFileSync(target)) !== expectedBefore) throw Error("A target changed after preview; regenerate the plan.");
    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function applyMigration(plan, approvalHash, backupDir) {
  if (plan.planHash !== approvalHash) throw Error("Preview digest changed; review the new plan first.");
  if (plan.conflicts.length) throw Error("Resolve conflicting fields before applying; no values were overwritten.");
  const backup = path.resolve(backupDir);
  const parent = fs.realpathSync(path.dirname(backup));
  if (parent === plan.vault || isInside(plan.vault, parent)) throw Error("Keep the backup outside the vault to avoid indexing duplicate notes.");
  if (!plan.files.length) return { applied: 0 };

  // Back up every target before changing any of them and compare all hashes.
  for (const item of plan.files) {
    verifyFile(plan.vault, item.target);
    if (digest(fs.readFileSync(item.target)) !== item.beforeSha) throw Error("A target changed after preview; regenerate the plan.");
  }
  fs.mkdirSync(backup);
  for (const item of plan.files) {
    const destination = path.join(backup, item.relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, item.before, { flag: "wx" });
    if (digest(fs.readFileSync(destination)) !== item.beforeSha) throw Error("Backup verification failed; nothing was changed.");
  }
  fs.writeFileSync(path.join(backup, "migration-manifest.json"), JSON.stringify({
    vault: plan.vault, planHash: plan.planHash,
    files: plan.files.map(({ relative, kind, beforeSha, afterSha }) => ({ relative, kind, beforeSha, afterSha }))
  }, null, 2) + "\n", { flag: "wx" });

  const applied = [];
  try {
    for (const item of plan.files) {
      verifyFile(plan.vault, item.target);
      writeChecked(item.target, item.after, item.beforeSha);
      applied.push(item);
      if (digest(fs.readFileSync(item.target)) !== item.afterSha) throw Error("Readback verification did not match the migration plan.");
    }
  } catch (error) {
    const retained = [];
    for (const item of applied.reverse()) {
      try { writeChecked(item.target, item.before, item.afterSha); }
      catch (_) { retained.push(item.relative); }
    }
    throw Error(`${error.message} ${retained.length ? "Review these files against the backup: " + retained.join(", ") : "Applied files were restored from the plan."}`);
  }
  return { applied: applied.length, backup };
}

function run() {
  const [, , vaultDir, rootName, ...options] = process.argv;
  if (!vaultDir || !rootName) throw Error('Usage: migrate-ticket-properties.mjs "<vault>" "<work root>" [--common-template] [--analysis-guides] [--dashboard-from <commit>] [--install] [--apply <digest> --backup <new directory>]');
  const flags = {};
  for (let i = 0; i < options.length; i++) {
    const name = options[i];
    if (["--common-template", "--analysis-guides", "--install"].includes(name)) {
      flags[name] = true;
    } else if (["--dashboard-from", "--apply", "--backup"].includes(name) && options[i + 1] && !options[i + 1].startsWith("--")) {
      flags[name] = options[++i];
    } else {
      throw Error("Unknown or incomplete migration option.");
    }
  }
  if (Boolean(flags["--apply"]) !== Boolean(flags["--backup"])) throw Error("Applying requires both the preview digest and a new backup directory.");
  const plan = buildMigrationPlan({ vaultDir, rootName, commonTemplate: flags["--common-template"], analysisGuides: flags["--analysis-guides"], dashboardCommit: flags["--dashboard-from"], install: flags["--install"] });
  const summary = {
    ticketsScanned: plan.scannedTickets, planned: plan.counts,
    conflicts: plan.conflicts, digest: plan.planHash
  };
  if (flags["--apply"]) Object.assign(summary, applyMigration(plan, flags["--apply"], flags["--backup"]));
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { run(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
