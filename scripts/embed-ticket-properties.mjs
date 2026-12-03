import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "resources", "ticket-properties.js"), "utf8");
const blocks = ["ACCESS", "RENAME"].map(name => {
  const pattern = new RegExp(`// BEGIN SHARED TICKET PROPERTY ${name}[^\\r\\n]*[\\s\\S]*?// END SHARED TICKET PROPERTY ${name}`);
  const content = source.match(pattern)?.[0];
  if (!content) throw Error(`Missing ticket-property ${name} source`);
  return { pattern, content };
});
for (const [relative, required] of [["main.js", blocks], ["resources/업무현황.md", blocks.slice(0, 1)]]) {
  const file = path.join(root, relative);
  const before = fs.readFileSync(file, "utf8");
  let next = before;
  for (const { pattern, content } of required) {
    if (!pattern.test(next)) throw Error(`Missing ticket-property markers in ${relative}`);
    next = next.replace(pattern, () => content);
  }
  if (next === before) continue;
  if (process.argv.includes("--check")) throw Error(`Regenerate the ticket-property blocks in ${relative}`);
  fs.writeFileSync(file, next, "utf8");
}
