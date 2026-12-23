import fs from "node:fs";
import path from "node:path";

const idPattern = /^(?:CR|SR|INC)\d+$/;
// Stop at ticket boundaries. A null location signals an ambiguous ID.
export function collectTickets(dir, found = new Map()) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
    if (!item.isDirectory() || item.isSymbolicLink()) continue;
    const child = path.join(dir, item.name);
    const id = item.name.toUpperCase();
    if (!idPattern.test(id)) {
      collectTickets(child, found);
      continue;
    }
    const file = path.join(child, item.name + ".md");
    if (fs.existsSync(file)) found.set(id, found.has(id) ? null : file);
  }
  return found;
}
