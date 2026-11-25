const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snm-worklog-test-"));
const vault = path.join(temp, "vault");
const config = path.join(vault, ".obsidian", "plugins", "servicenow-manage");
const ticket = path.join(vault, "Work", "티켓", "SR0000001");
const wiki = path.join(vault, "Work", "Wiki", "작업기록");
for (const folder of [config, ticket, wiki, path.join(ticket, "assets")]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(config, "data.json"), JSON.stringify({ settings: {
  rootFolder: "Work", aiWikiSubfolder: "Wiki", aiWikiEnabled: true, aiWikiAllowWrites: true
} }));
fs.writeFileSync(path.join(ticket, "assets", "sample.txt"), "evidence");
const note = path.join(ticket, "SR0000001.md");
const original = [
  "---", "id: SR0000001", "---", "", "## 📝 작업 일지", "",
  "```clt-ticket-worklog-actions", "ticket: SR0000001", "```", "",
  "- 2026-01-02 12:34 : Retain me <!-- stable-id -->",
  "    - 요청: Todo", "    - 결과: Done", "    - 근거: Safe", "    - 미확인: None", "    - 다음 조치: Review", "    - 상세: [[Somewhere]]", "",
  "### 2026-01-01 13:20 KST | Legacy investigation",
  "- 확인: Legacy detail with [[assets/sample.txt|local proof]] and [evidence](assets/sample.txt).", "",
  "## To-Do", "- [ ] Keep original tasks untouched", "", "# 요약", "One-line manual summary.", "",
  "### 2026-01-03 ITO 검토", "- 확인: This older investigation is outside the work log and has no time."
].join("\r\n") + "\r\n";
fs.writeFileSync(note, original);
const audit = (...args) => cp.spawnSync(process.execPath,
  [path.join(__dirname, "..", "scripts", "organize-ticket-worklogs.mjs"), vault, "2026-02-01 16:02", ...args],
  { encoding: "utf8", env: { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp } });
try {
  const dry = audit();
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.readFileSync(note, "utf8"), original);
  assert.equal(fs.readdirSync(wiki).length, 0);
  const evidence = JSON.parse(dry.stdout);
  assert.deepEqual(evidence.counts, { scanned: 1, workLogs: 2, inside: 1, outside: 1, noTime: 1 });
  assert.equal(audit("--apply", "not-reviewed").status, 1);
  assert.equal(fs.readFileSync(note, "utf8"), original);
  const actual = audit("--apply", evidence.digest);
  assert.equal(actual.status, 0, actual.stderr);
  const [plan, result] = actual.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(plan.digest, evidence.digest);
  assert.equal(result.applied, 1);
  assert.equal(fs.readFileSync(path.join(result.backup, "SR0000001.md"), "utf8"), original, "backup is byte-exact");
  const updated = fs.readFileSync(note, "utf8");
  assert.match(updated, /- 2026-01-01 13:20 : Legacy investigation/);
  assert.match(updated, /- 2026-02-01 16:02 : ITO 검토/);
  assert.match(updated, /원기록 2026-01-03 \(시간 미확인\)/);
  assert(updated.includes("## To-Do\r\n- [ ] Keep original tasks untouched\r\n\r\n# 요약\r\nOne-line manual summary."));
  assert(updated.includes("Retain me <!-- stable-id -->"));
  assert(!/(?<!\r)\n/.test(updated), "unrelated source and line endings remain intact");
  const detail = fs.readFileSync(path.join(wiki, fs.readdirSync(wiki)[0]), "utf8");
  assert.match(detail, /\[\[Work\/티켓\/SR0000001\/assets\/sample.txt\|local proof\]\]/);
  assert.match(detail, /\[evidence\]\(\.\.\/\.\.\/%ED%8B%B0%EC%BC%93\/SR0000001\/assets\/sample.txt\)/);
  assert.equal(JSON.parse(audit().stdout).tickets.length, 0, "repeat scan schedules no duplicate migrations");
  console.log("PASS worklog migration: checked dry-run, old dates/unknown times, protected original bytes and links, approved plan and idempotence.");
} finally {
  const resolved = fs.realpathSync(temp);
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  if (path.dirname(resolved) === temporaryRoot && path.basename(resolved).startsWith("snm-worklog-test-")) fs.rmSync(resolved, { recursive: true, force: true });
}
