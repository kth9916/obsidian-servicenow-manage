import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";

const src = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
const range = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a) + a.length));
const { parse, pack, skill, rules, updateSkill } = new Function(
  range("function normalizedHeadingText(", "function matchTodoHeading(") +
  range("function stripWorkLogEntryPrefix(", "function mergeDeploymentFinishField(") +
  range("function extractTicketWorkLogs(", "function richInlineMarkdown(") +
  range("function aiWikiRecordingRules(", "function aiWikiFolderPreparationPrompt(") +
  "return { parse: extractTicketWorkLogs, pack: packTicketWorkLogs, skill: aiWikiSkill, rules: aiWikiRecordingRules, updateSkill: updateAiWikiSkill };"
)();
const idPattern = /^(CR|SR|INC)\d+$/;
const hash = buffer => createHash("sha256").update(buffer).digest("hex");
const relative = (base, file) => path.relative(base, file).replaceAll("\\", "/");
function inside(base, file) {
  const rel = path.relative(base, file);
  return rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
function resolveInside(base, ...parts) {
  const wanted = path.resolve(base, ...parts);
  if (!inside(base, wanted)) throw Error("경로가 승인된 Vault 밖입니다.");
  const actual = fs.realpathSync(wanted);
  if (!inside(base, actual) || path.relative(wanted, actual)) throw Error("Vault 안의 직접 경로만 사용할 수 있습니다.");
  return actual;
}
function readText(file) {
  const bytes = fs.readFileSync(file);
  const value = bytes.toString("utf8");
  if (!Buffer.from(value).equals(bytes)) throw Error("파일이 올바른 UTF-8이 아닙니다.");
  return value;
}
function verifyTicket(note, ticket) {
  const head = note.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!head || !new RegExp(`^id:\\s*["']?${ticket}["']?\\s*$`, "mi").test(head)) throw Error("원본 노트의 id가 경로와 일치하지 않습니다.");
  const action = parse(note).workLogActions?.[0];
  const line = action && note.split(/\r?\n/)[action.start + 1];
  if (line && !new RegExp(`^ticket:\\s*${ticket}\\s*$`, "i").test(line)) throw Error("작업 일지 대상이 다른 티켓입니다.");
}
function makeEdit(file, before, after) { return { file, before, after, digest: hash(before) }; }
function replaceFile(edit) {
  if (hash(fs.readFileSync(edit.file)) !== edit.digest) throw Error("노트가 동시에 수정되었습니다: " + path.basename(edit.file));
  const temp = path.join(path.dirname(edit.file), `.snm-worklog-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, edit.after, { flag: "wx" });
    if (hash(fs.readFileSync(edit.file)) !== edit.digest) throw Error("노트가 동시에 수정되었습니다: " + path.basename(edit.file));
    fs.renameSync(temp, edit.file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  if (readText(edit.file) !== edit.after) throw Error("저장 결과 확인 실패: " + path.basename(edit.file));
}
const [vaultArg, mode, ...args] = process.argv.slice(2);
if (!vaultArg || !["audit", "write"].includes(mode)) {
  throw Error('audit: "<vault>" audit [--wiki-guidance] [--apply <digest>]; write: "<vault>" write <ticket> "<entry.md>" [--apply <digest>]');
}
const vault = fs.realpathSync(vaultArg);
const data = resolveInside(vault, ".obsidian", "plugins", "servicenow-manage", "data.json");
const settings = JSON.parse(readText(data).replace(/^\uFEFF/, "")).settings;
const tickets = resolveInside(vault, settings.rootFolder, "티켓");
const edits = [], issues = [], watched = new Map(), count = { scanned: 0, notes: 0, records: 0, raw: 0, workLogLinks: 0 };
const watch = (file, value) => watched.set(relative(vault, file), hash(value));
const applyIndex = args.indexOf("--apply");
function collectTickets(dir, found = new Map()) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory() || item.isSymbolicLink()) continue;
    const child = path.join(dir, item.name);
    const id = item.name.toUpperCase();
    if (!idPattern.test(id)) {
      collectTickets(child, found);
      continue;
    }
    const file = path.join(child, id + ".md");
    if (fs.existsSync(file)) found.set(id, found.has(id) ? null : file);
  }
  return found;
}
const locations = collectTickets(tickets);

if (mode === "write") {
  const [ticket, entryPath] = args;
  if (!idPattern.test(ticket || "") || !entryPath) throw Error("티켓 번호와 일지 요약 파일을 지정해 주세요.");
  if (!locations.get(ticket)) throw Error("원본 티켓이 없거나 중복되었습니다: " + ticket);
  const file = resolveInside(tickets, locations.get(ticket));
  const before = readText(file), entry = readText(entryPath).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trimEnd();
  verifyTicket(before, ticket);
  const fields = ["요청", "결과", "근거", "미확인", "다음 조치", "상세"];
  const rows = entry.split("\n");
  if (rows.length !== 7 || entry.length > 2400 || !/^- 20\d{2}-\d{2}-\d{2} \d{2}:\d{2} : \S/.test(rows[0]) ||
      !fields.every((field, i) => rows[i + 1].startsWith("    - " + field + ": ") && rows[i + 1].slice(field.length + 8).trim()) ||
      /<!--|-->/.test(entry)) throw Error("날짜·제목 한 줄과 네 칸 들여쓴 요약 여섯 줄만 허용합니다.");
  const previous = parse(before).filter(record => record.sourceMarkdown.split("\n")[0] === rows[0]);
  if (previous.length > 1 || previous[0] && previous[0].sourceMarkdown.trimEnd() !== entry) throw Error("같은 날짜·제목의 일지가 다릅니다. 기존 기록부터 확인해 주세요.");
  if (previous[0]?.managed) {
    console.log(JSON.stringify({ ticket, verified: true, entries: 1, alreadyPresent: true }));
    process.exit(0);
  }
  edits.push(makeEdit(file, before, pack(before, previous.length ? "" : entry)));
} else {
  for (const [name, expected] of locations) {
    if (!expected) throw Error("중복 티켓: " + name);
    const dir = { name };
    count.scanned++;
    try {
      const file = resolveInside(tickets, expected), before = readText(file);
      watch(file, before);
      const records = parse(before), raw = records.filter(record => !record.managed);
      count.records += records.length; count.raw += raw.length;
      count.workLogLinks += raw.filter(record => record.sourceMarkdown.includes("/작업기록/")).length;
      if (!raw.length) continue;
      verifyTicket(before, dir.name);
      const after = pack(before);
      if (after !== before) edits.push(makeEdit(file, before, after));
      count.notes++;
    } catch (error) { issues.push({ ticket: dir.name, error: error.message }); }
  }
  if (args.includes("--wiki-guidance")) {
    if (!settings.aiWikiEnabled) throw Error("AI Wiki가 사용 안 함 상태입니다.");
    const wiki = resolveInside(vault, settings.rootFolder, settings.aiWikiSubfolder);
    const begin = "<!-- snm-ai-wiki:begin -->", end = "<!-- snm-ai-wiki:end -->";
    const config = { settings, rootFolder: () => settings.rootFolder, aiWikiFolder: () => relative(vault, wiki), ticketsFolder: () => relative(vault, tickets) };
    const ruleFile = resolveInside(wiki, "기록 규칙.md"), oldRules = readText(ruleFile);
    if (oldRules.split(begin).length !== 2 || oldRules.split(end).length !== 2 || oldRules.indexOf(begin) > oldRules.indexOf(end)) throw Error("Wiki 기록 규칙의 관리 범위가 모호합니다.");
    const eol = oldRules.includes("\r\n") ? "\r\n" : "\n";
    const newRules = [begin, "# AI Wiki 기록 규칙", "", rules(config), end].join("\n").replace(/\n/g, eol);
    const revised = oldRules.slice(0, oldRules.indexOf(begin)) + newRules + oldRules.slice(oldRules.indexOf(end) + end.length);
    if (oldRules !== revised) edits.push(makeEdit(ruleFile, oldRules, revised));
    const skillFile = resolveInside(wiki, "스킬", "ai-wiki-recorder", "SKILL.md"), oldSkill = readText(skillFile);
    const generated = skill(config);
    const newLine = generated.split("\n").find(line => line.startsWith("- 티켓 원본에 직접 Markdown"));
    if (!oldSkill.includes(newLine)) {
      const updated = updateSkill(oldSkill, generated);
      if (updated === oldSkill) throw Error("기록 스킬의 기존 사용자 내용을 병합해야 합니다.");
      edits.push(makeEdit(skillFile, oldSkill, updated));
    }
  }
}
// Unrelated usage/cache counters change while Obsidian is open; only the
// settings that determine this plan belong in its approval fingerprint.
watch(data, JSON.stringify([settings.rootFolder, settings.aiWikiSubfolder, settings.aiWikiEnabled, settings.aiWikiAllowWrites]));
const digest = hash(JSON.stringify({ edits: edits.map(e => [relative(vault, e.file), e.digest, hash(e.after)]).sort(), watched: [...watched].sort() }));
console.log(JSON.stringify({ mode, ...count, changes: edits.length, digest, issues }, null, 2));
if (applyIndex >= 0) {
  if (args[applyIndex + 1] !== digest) throw Error("미리 확인한 변경 내역과 현재 내역이 다릅니다. 다시 점검해 주세요.");
  if (issues.length) throw Error("안전하게 옮길 수 없는 파일을 먼저 확인해 주세요.");
  if (!edits.length) process.exit(0);
  const backup = fs.mkdtempSync(path.join(os.tmpdir(), "snm-managed-worklogs-"));
  for (const edit of edits) {
    const copy = path.join(backup, relative(vault, edit.file));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, edit.before, { flag: "wx" });
    if (hash(fs.readFileSync(copy)) !== edit.digest) throw Error("원본 백업 확인 실패");
  }
  console.log(JSON.stringify({ backup, planned: edits.length }));
  for (const edit of edits) replaceFile(edit);
  console.log(JSON.stringify({ saved: edits.length, verified: true }));
}
