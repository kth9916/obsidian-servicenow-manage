// Read-only by default. Apply is permitted only to an exact, reviewed plan digest.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const src = fs.readFileSync(fileURLToPath(new URL("../main.js", import.meta.url)), "utf8");
const range = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a) + a.length));
const helpers = new Function(
  range("function normalizedHeadingText(", "function matchTodoHeading(") +
  range("function stripWorkLogEntryPrefix(", "function mergeDeploymentFinishField(") +
  range("function extractTicketWorkLogs(", "function richInlineMarkdown(") +
  "return { extractTicketWorkLogs, normalizedHeadingText };"
)();
const { extractTicketWorkLogs: parse, normalizedHeadingText: norm } = helpers;
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const ticketPattern = /^(CR|SR|INC)\d+$/;
const flatten = value => String(value || "").replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").trim();
const absoluteMdLink = relative => relative.replace(/\.md$/i, "").replaceAll("\\", "/");
const rel = (vault, file) => path.relative(vault, file).replaceAll("\\", "/");
const within = (parent, child) => {
  const remainder = path.relative(parent, child);
  return Boolean(remainder && remainder !== ".." && !remainder.startsWith(".." + path.sep) && !path.isAbsolute(remainder));
};

function noteLines(text) {
  const lines = text.split(/\r?\n/);
  let on = 0;
  const offsets = lines.map(line => {
    const position = on;
    on += line.length + (text.slice(on + line.length, on + line.length + 2) === "\r\n" ? 2 : 1);
    return Math.min(text.length, position);
  });
  return { lines, offsets, slice: (a, b) => text.slice(offsets[a] ?? text.length, offsets[b] ?? text.length) };
}

function stamp(raw) {
  const match = String(raw).match(/(?<!\d)(20\d{2}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?(?!\d)/);
  if (!match) return null;
  const date = new Date(match[1] + "T00:00:00Z");
  if (Number.isNaN(+date) || date.toISOString().slice(0, 10) !== match[1]) return null;
  if (match[2] && (+match[2] > 23 || +match[3] > 59 || +(match[4] || 0) > 59)) return null;
  return {
    day: match[1],
    at: match[2] ? `${match[1]} ${match[2].padStart(2, "0")}:${match[3]}` : "",
    title: flatten(raw.replace(match[0], "").replace(/\bKST\b/g, "").replace(/^[\s|:–—-]+|[\s|:–—-]+$/g, "").replace(/\(\s*\)/g, ""))
  };
}

function structuralHeadings(lines) {
  const headings = [], dateBullets = [];
  let frontmatter = /^\uFEFF?---\s*$/.test(lines[0]), fence = null, comment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (frontmatter) { if (i > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) frontmatter = false; continue; }
    if (fence) {
      if (new RegExp(`^[ \\t]*${fence.char}{${fence.width},}\\s*$`).test(line)) fence = null;
      continue;
    }
    if (!comment && /^\s*(?:`{3,}|~{3,})/.test(line)) {
      const delim = line.trimStart().match(/^`+|^~+/)[0];
      fence = { char: delim[0], width: delim.length };
      continue;
    }
    const wasComment = comment;
    for (const part of line.matchAll(/<!--|-->/g)) comment = part[0] === "<!--";
    if (wasComment || comment || line.trimStart().startsWith("<!--")) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) headings.push({ at: i, level: heading[1].length, text: heading[2], date: stamp(heading[2]) });
    const bullet = line.match(/^[-+*]\s+(20\d{2}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2})?\s*[:：|].+)/);
    if (bullet) dateBullets.push({ at: i, text: bullet[1] });
  }
  return { headings, dateBullets };
}

function workLogPlan(text, id) {
  const src = noteLines(text);
  const parsed = parse(text);
  const { headings, dateBullets } = structuralHeadings(src.lines);
  const header = headings.find(h => norm(h.text) === "작업일지");
  if (!header) return { id, parsed, candidates: [], watch: ["missing work-log heading"] };
  const end = headings.find(h => h.at > header.at && h.level <= header.level)?.at ?? src.lines.length;
  const candidates = [], watch = [];
  for (const record of parsed) {
    const first = src.lines[record.startLine];
    const date = stamp(first.replace(/^(?:#{1,6}|[-+*])\s+/, ""));
    const canonical = /^[-+*]\s+20\d{2}-\d{2}-\d{2} \d{2}:\d{2}\s*:/.test(first)
      && ["요청", "결과", "근거", "미확인", "다음 조치", "상세"].every(label => record.sourceMarkdown.includes(`    - ${label}:`));
    if (record.kind !== "heading" && (canonical || record.raw.length <= 1400 && record.sourceMarkdown.split("\n").length <= 16)) continue;
    if (date) candidates.push({ start: record.startLine, end: record.endLine, date, kind: record.kind === "heading" ? "legacy-heading" : "long-legacy-bullet" });
    else watch.push(`unconfirmed work-log item L${record.startLine + 1}`);
  }
  for (const head of headings) {
    if (head.at >= header.at && head.at < end || !head.date) continue;
    // Only structurally identifiable dated investigation/work records, not
    // templates, project headings, meetings, task lists or personal memos.
    if (!/^20\d{2}-\d{2}-\d{2}/.test(head.text) && !/검토|확인|검증|조사|분석|사전점검|IT 준비/.test(head.text)) {
      watch.push(`unclassified dated heading L${head.at + 1}`);
      continue;
    }
    if (!head.date.title || head.at <= header.at) { watch.push(`ambiguous dated heading L${head.at + 1}`); continue; }
    const next = headings.find(h => h.at > head.at && (h.level <= head.level || h.date && h.level <= 3));
    const tail = next?.at ?? src.lines.length;
    if (tail <= head.at + 1 || !src.lines.slice(head.at + 1, tail).some(line => line.trim())) {
      watch.push(`empty dated heading L${head.at + 1}`); continue;
    }
    candidates.push({ start: head.at, end: tail, date: head.date, kind: "outside-heading" });
  }
  for (const bullet of dateBullets) {
    if ((bullet.at < header.at || bullet.at >= end) && !candidates.some(item => bullet.at >= item.start && bullet.at < item.end)) {
      watch.push(`dated bullet outside work log L${bullet.at + 1}`);
    }
  }
  candidates.sort((a, b) => a.start - b.start);
  for (let i = 1; i < candidates.length; i++) if (candidates[i - 1].end > candidates[i].start) {
    throw new Error(`Overlapping ranges in ${id}: ${candidates[i - 1].start + 1} and ${candidates[i].start + 1}`);
  }
  return { id, src, parsed, candidates, workEnd: end, watch };
}

function clip(value) {
  const text = flatten(value).replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target, alias) => alias || target.split("/").at(-1))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|`/g, "").replace(/^[-*#>\s]+/, "");
  return [...text].length > 180 ? [...text].slice(0, 179).join("") + "…" : text;
}

function summarize(lines, date) {
  const body = lines.slice(1).filter(line => !/^\s*(?:<!--|#{1,6}\s+|`{3,}|~{3,}|\|)/.test(line));
  const pick = labels => {
    const re = new RegExp(`^\\s*(?:[-+*]\\s+)?(?:\\*\\*)?(?:${labels})(?:\\*\\*)?\\s*[:：]\\s*(.+)`);
    for (const line of body) { const match = line.match(re); if (match) return clip(match[1]); }
    return "";
  };
  return {
    request: pick("요청|사용자 요청|요청 범위|Rationale") || clip(date.title),
    result: pick("결과|확인|확인 결과|결론|판정|현재 판단") || body.map(clip).find(Boolean) || "이전 기록의 확인 내용은 상세 원문을 참조하세요.",
    basis: pick("근거|증적|출처") || "상세 노트에 보존한 원기록과 기존 근거 링크.",
    unknown: pick("미확인|미실행|제약|한계") || "상세 원문의 확인 범위와 미확인 사항을 그대로 따릅니다.",
    next: pick("다음 조치|다음|후속 조치|후속|다음 액션") || "원기록의 후속 조치 및 완료 여부를 상세에서 확인."
  };
}

function repairDetailLinks(raw, vault, original, detail, anchors) {
  const resolve = target => {
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return "";
    const based = path.resolve(path.dirname(original), target);
    if (!within(vault, based)) return "";
    if (fs.existsSync(based) && fs.statSync(based).isFile()) return based;
    if (!path.extname(based) && fs.existsSync(based + ".md")) return based + ".md";
    return "";
  };
  const input = noteLines(raw).lines;
  let fence = null;
  const converted = input.map(line => {
    const delim = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (delim?.[0] === fence[0] && delim.length >= fence.length && line.trim() === delim) fence = null;
      return line;
    }
    if (delim) { fence = delim; return line; }
    return line.replace(/(!?)\[\[([^\]\n|]+)(\|[^\]\n]+)?\]\]/g, (full, bang, target, alias) => {
      const hash = target.indexOf("#"), link = hash < 0 ? target : target.slice(0, hash), fragment = hash < 0 ? "" : target.slice(hash);
      if (!link && fragment) {
        const key = fragment.slice(1).trim();
        return `${bang}[[${anchors.has(key) ? absoluteMdLink(rel(vault, detail)) + "#" + anchors.get(key) : absoluteMdLink(rel(vault, original)) + fragment}${alias || ""}]]`;
      }
      if (link.includes("/") && fs.existsSync(path.join(vault, link)) || link.includes("/") && fs.existsSync(path.join(vault, link + ".md"))) return full;
      const dest = resolve(link);
      return dest ? `${bang}[[${absoluteMdLink(rel(vault, dest))}${fragment}${alias || ""}]]` : full;
    }).replace(/(!?)\[([^\]\n]+)\]\(([^\s()<>]+)\)/g, (full, bang, label, target) => {
      let decoded;
      try { decoded = decodeURIComponent(target); } catch (_) { return full; }
      const dest = resolve(decoded);
      if (!dest) return full;
      const url = rel(path.dirname(detail), dest).split("/").map(encodeURIComponent).join("/");
      return `${bang}[${label}](${url})`;
    });
  });
  return converted.join(raw.includes("\r\n") ? "\r\n" : "\n");
}

function buildFiles(plan, vault, sourceFile, detailFile, asOf) {
  const eol = plan.src.lines.length > 1 && plan.src.offsets[1] - plan.src.lines[0].length === 2 ? "\r\n" : "\n";
  const archive = absoluteMdLink(rel(vault, detailFile));
  const original = absoluteMdLink(rel(vault, sourceFile));
  const title = path.basename(detailFile, ".md");
  const items = plan.candidates.map((candidate, i) => ({
    ...candidate, anchor: `원기록 ${String(i + 1).padStart(2, "0")}`,
    raw: plan.src.slice(candidate.start, candidate.end)
  }));
  const anchors = new Map(items.map(item => [plan.src.lines[item.start].replace(/^#{1,6}\s+/, ""), item.anchor]));
  const sections = [], edits = [], outside = [];
  for (const item of items) {
    const initialDate = item.date.at || `${item.date.day} (시간 미확인)`;
    const summary = summarize(item.raw.split(/\r?\n/), item.date);
    const note = [
      `- ${item.date.at || asOf} : ${clip(item.date.title) || "과거 작업 기록 정리"}`,
      `    - 요청: ${summary.request || "원기록을 작업 일지 형식으로 정리."}`,
      `    - 결과: ${summary.result}`,
      `    - 근거: ${item.date.at ? "" : `원기록 ${initialDate}; 현재 정리 시각으로 등록. `}${summary.basis}`,
      `    - 미확인: ${summary.unknown}`,
      `    - 다음 조치: ${summary.next}`,
      `    - 상세: [[${archive}#${item.anchor}|${initialDate} 상세 원문]]`,
      ...(!item.date.at ? [`    <!-- snm-worklog-original-date:${item.date.day} -->`] : [])
    ].join(eol);
    sections.push(`## ${item.anchor}\n\n- 원기록: ${initialDate}\n- 원본 위치: [[${original}]] (정리 전 ${item.start + 1}–${item.end}줄)\n\n${repairDetailLinks(item.raw, vault, sourceFile, detailFile, anchors).trimEnd()}\n`);
    edits.push({ start: item.start, end: item.end, value: item.kind === "outside-heading" ? "" : note + eol + eol });
    if (item.kind === "outside-heading") outside.push({ note, date: item.date.at || asOf, sort: item.date.day });
  }
  if (outside.length) {
    outside.sort((a, b) => a.sort.localeCompare(b.sort) || a.date.localeCompare(b.date));
    edits.push({ start: plan.workEnd, end: plan.workEnd, value: eol + outside.map(item => item.note).join(eol + eol) + eol + eol });
  }
  let originalText = plan.src.slice(0, plan.src.lines.length);
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    const start = plan.src.offsets[edit.start] ?? originalText.length, end = plan.src.offsets[edit.end] ?? originalText.length;
    originalText = originalText.slice(0, start) + edit.value + originalText.slice(end);
  }
  const parsed = parse(originalText);
  const generated = parsed.filter(record => record.raw.includes(`[[${archive}#`));
  if (generated.length !== items.length || parsed.length !== plan.parsed.length + outside.length) throw new Error(`Card reconciliation failed: ${plan.id} (${parsed.length} total, ${generated.length} migrated)`);
  for (const item of items) if (!generated.some(record => record.raw.includes(`#${item.anchor}|`)
    && (item.date.at ? record.dateTime === item.date.at : record.dateTime === item.date.day && record.recordedAt === asOf))) {
    throw new Error(`Date/link verification failed: ${plan.id} ${item.anchor}`);
  }
  const detailText = [
    "---", "type: ai-wiki-record", "schema_version: 1", `record_id: "worklog-archive-${plan.id.toLowerCase()}-${asOf.slice(0,10)}"`,
    'chat_id: ""', 'task_id: ""', `title: ${JSON.stringify(title)}`, `created: ${asOf}`, `updated: ${asOf}`, `tickets: [${plan.id}]`,
    'topic: "작업 일지 원문 보존"', 'scope: "과거 기록의 위치와 양식 정리"', `summary: "정리 전 기록 ${items.length}건의 내용과 근거 링크를 보존합니다."`,
    'next_action: "티켓 작업 일지에서 원래 날짜와 연결된 기록을 확인합니다."', 'unknowns: "일부 원기록의 시각·작성 도구는 미확인입니다."',
    "verification: needs-review", `sources: [ "[[${original}]]" ]`, "---", "", `# ${title}`, "",
    "이 노트는 과거 자료의 보존본입니다. 새로운 실행·검증이나 운영 변경을 뜻하지 않습니다. 시간 미확인 기록에는 임의의 과거 시각을 쓰지 않았습니다.", "", sections.join("\n")
  ].join("\n");
  return { originalText, detailText, outside: outside.length };
}

const [vaultArg, asOf, flag, approval] = process.argv.slice(2);
if (!vaultArg || !/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}$/.test(asOf || "") || flag && flag !== "--apply") {
  throw new Error('Usage: node organize-ticket-worklogs.mjs "<vault>" "YYYY-MM-DD HH:mm" [--apply <reviewed-digest>]');
}
const vault = fs.realpathSync(vaultArg);
const settingsFile = path.join(vault, ".obsidian", "plugins", "servicenow-manage", "data.json");
const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, "")).settings;
const tickets = fs.realpathSync(path.resolve(vault, settings.rootFolder, "티켓"));
const details = fs.realpathSync(path.resolve(vault, settings.rootFolder, settings.aiWikiSubfolder, "작업기록"));
if (!within(vault, tickets) || !within(vault, details) || !settings.aiWikiEnabled || !settings.aiWikiAllowWrites) throw new Error("Configured vault paths/AI Wiki write permission are not verified.");
const plans = [], watched = [], counts = { scanned: 0, workLogs: 0, inside: 0, outside: 0, noTime: 0 };
for (const id of fs.readdirSync(tickets).filter(name => ticketPattern.test(name)).sort()) {
  const file = path.join(tickets, id, id + ".md");
  if (!fs.existsSync(file)) throw new Error(`Expected ticket note missing: ${id}`);
  if (!within(tickets, fs.realpathSync(file))) throw new Error(`Unexpected file location: ${id}`);
  const data = fs.readFileSync(file);
  const text = data.toString("utf8"), plan = workLogPlan(text, id);
  counts.scanned++; counts.workLogs += plan.parsed.length;
  if (plan.watch.length) watched.push({ id, watch: plan.watch });
  if (!plan.candidates.length) continue;
  const detail = path.join(details, `${id} 과거 작업 일지 상세 보존 ${asOf.slice(0,10)}.md`);
  if (fs.existsSync(detail)) { watched.push({ id, watch: ["archive already exists; not overwritten"] }); continue; }
  const result = buildFiles(plan, vault, file, detail, asOf);
  counts.inside += plan.candidates.length - result.outside;
  counts.outside += result.outside;
  counts.noTime += plan.candidates.filter(item => !item.date.at).length;
  plans.push({ file, detail, id, source: sha(data), data, ...result,
    candidates: plan.candidates.map(item => ({ line: item.start + 1, through: item.end, day: item.date.day, time: item.date.at, kind: item.kind })) });
}
const digest = sha(JSON.stringify(plans.map(p => [p.id, p.source, sha(p.originalText), sha(p.detailText)])));
console.log(JSON.stringify({ counts, digest, tickets: plans.map(p => ({ id: p.id, items: p.candidates })), watched }));
if (flag !== "--apply") process.exit(0);
if (approval !== digest || !plans.length || watched.length) throw new Error("Plan has changed or has unresolved candidates; refusing to write.");
const backup = fs.mkdtempSync(path.join(os.tmpdir(), "snm-worklog-originals-"));
for (const p of plans) {
  if (sha(fs.readFileSync(p.file)) !== p.source || fs.existsSync(p.detail)) throw new Error(`Preflight storage conflict: ${p.id}`);
  fs.writeFileSync(path.join(backup, p.id + ".md"), p.data, { flag: "wx" });
  if (sha(fs.readFileSync(path.join(backup, p.id + ".md"))) !== p.source) throw new Error(`Backup verification failed: ${p.id}`);
}
for (const p of plans) {
  fs.writeFileSync(p.detail, p.detailText, { flag: "wx" });
  if (sha(fs.readFileSync(p.detail)) !== sha(p.detailText)) throw new Error(`Detail note verification failed: ${p.id}`);
}
for (const p of plans) {
  if (sha(fs.readFileSync(p.file)) !== p.source) throw new Error(`Concurrent source modification: ${p.id}`);
  const temporary = path.join(path.dirname(p.file), `.snm-worklog-${crypto.randomUUID()}.tmp`);
  fs.writeFileSync(temporary, p.originalText, { flag: "wx" });
  fs.renameSync(temporary, p.file);
  if (sha(fs.readFileSync(p.file)) !== sha(p.originalText)) throw new Error(`Edited note verification failed: ${p.id}`);
}
fs.writeFileSync(path.join(backup, "manifest.json"), JSON.stringify(plans.map(p => ({ id: p.id, before: p.source, after: sha(p.originalText), detail: sha(p.detailText), imported: p.candidates.length })), null, 2), { flag: "wx" });
console.log(JSON.stringify({ applied: plans.length, backup, counts, linkAndDateVerification: "passed" }));
