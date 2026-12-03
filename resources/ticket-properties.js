// BEGIN SHARED TICKET PROPERTY ACCESS
// Stored keys are independent of the display language. Aliases are read for
// existing Vaults; new writes use the same English key in every language.
const TICKET_PROPERTY_ALIASES = Object.freeze({
  scheduled_work_date: Object.freeze(["작업예정일"]),
  last_checked: Object.freeze(["마지막확인", "마지막 확인"]),
  related_documents: Object.freeze(["관련 문서"]),
  test_documents: Object.freeze(["테스트 문서"]),
  work_notes: Object.freeze(["워킹노트"]),
  bs_translation: Object.freeze(["BS-한글"]),
  service_now_url: Object.freeze(["서비스나우"]),
  deployment_date: Object.freeze(["배포일", "deployment_finish"]),
  jira_comments: Object.freeze(["Jira 댓글"]),
  report_materials: Object.freeze(["보고자료"])
});
const LEGACY_TICKET_PROPERTY_KEYS = Object.freeze(Object.fromEntries(
  Object.entries(TICKET_PROPERTY_ALIASES).flatMap(([key, aliases]) => aliases.map(alias => [alias, key]))
));

function canonicalTicketProperty(key) {
  return Object.hasOwn(LEGACY_TICKET_PROPERTY_KEYS, key) ? LEGACY_TICKET_PROPERTY_KEYS[key] : key;
}

function ticketPropertyAliases(key) {
  return Object.hasOwn(TICKET_PROPERTY_ALIASES, key) ? TICKET_PROPERTY_ALIASES[key] : [];
}

function readTicketProperty(record, key) {
  const canonical = canonicalTicketProperty(key);
  if (Object.hasOwn(record || {}, canonical)) return record[canonical];
  // An explicitly emptied canonical field must not resurrect a stale alias.
  const aliases = ticketPropertyAliases(canonical);
  const present = aliases.filter(alias => Object.hasOwn(record || {}, alias));
  return present.length ? record[present.find(alias => hasTicketPropertyValue(record[alias])) ?? present[0]] : undefined;
}

function hasTicketPropertyValue(value) {
  return value != null && (typeof value !== "string" || value.trim() !== "")
    && (!Array.isArray(value) || value.length > 0);
}

function setTicketProperty(record, key, value) {
  const canonical = canonicalTicketProperty(key);
  const previous = readTicketProperty(record, canonical);
  record[canonical] = value;
  for (const alias of ticketPropertyAliases(canonical)) {
    if (!Object.hasOwn(record, alias)) continue;
    // An edit may retire the old representation of the very field it edits.
    // Preserve an independently set, conflicting value for manual resolution.
    const legacy = record[alias];
    if (!hasTicketPropertyValue(legacy) || JSON.stringify(legacy) === JSON.stringify(previous)) delete record[alias];
  }
}
// END SHARED TICKET PROPERTY ACCESS

// BEGIN SHARED TICKET PROPERTY RENAME
function planTicketPropertyRename(markdown) {
  const text = String(markdown);
  const start = /^(?:\uFEFF)?---[ \t]*\r?\n/.exec(text);
  if (!start) return { text, renamed: [], conflicts: [], hasFrontmatter: false };
  const end = /^---[ \t]*(?:\r?\n|$)/m.exec(text.slice(start[0].length));
  if (!end) return { text, renamed: [], conflicts: [], hasFrontmatter: false };

  const head = start[0].length, tail = head + end.index;
  const yaml = text.slice(head, tail);
  // Only replace top-level, single-line property keys, never YAML values,
  // nested properties, comments, code blocks, or the Markdown body.
  const pattern = /^(?:"([^"\\\r\n]+)"|'([^'\r\n]+)'|([^\s#?:\-"'][^:\r\n]*?))[ \t]*:(?=[ \t\r\n]|$)/gm;
  const keys = [...yaml.matchAll(pattern)].map(match => ({
    key: match[1] ?? match[2] ?? match[3],
    offset: match.index + (match[1] || match[2] ? 1 : 0)
  }));
  const groups = new Map();
  for (const item of keys) {
    const canonical = canonicalTicketProperty(item.key);
    if (!ticketPropertyAliases(canonical).length) continue;
    if (!groups.has(canonical)) groups.set(canonical, []);
    groups.get(canonical).push(item);
  }

  const edits = [], conflicts = [];
  for (const [canonical, items] of groups) {
    if (!items.some(item => item.key !== canonical)) continue;
    if (items.length > 1) {
      conflicts.push({ field: canonical, keys: items.map(item => item.key) });
    } else {
      edits.push({ ...items[0], canonical });
    }
  }
  edits.sort((a, b) => a.offset - b.offset);
  let output = text.slice(0, head), from = 0;
  for (const edit of edits) {
    output += yaml.slice(from, edit.offset) + edit.canonical;
    from = edit.offset + edit.key.length;
  }
  output += yaml.slice(from) + text.slice(tail);
  return {
    text: output,
    renamed: edits.map(({ key, canonical }) => ({ from: key, to: canonical })),
    conflicts,
    hasFrontmatter: true
  };
}
// END SHARED TICKET PROPERTY RENAME

module.exports = { TICKET_PROPERTY_ALIASES, canonicalTicketProperty, ticketPropertyAliases, readTicketProperty, setTicketProperty, planTicketPropertyRename };
