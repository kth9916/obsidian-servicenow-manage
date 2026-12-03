import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "main.js");
const main = fs.readFileSync(file, "utf8");
const directory = path.join(root, "resources", "interface-locales");
const marker = /\/\/ BEGIN GENERATED INTERFACE LOCALES[\s\S]*?\/\/ END GENERATED INTERFACE LOCALES/;
const read = value => value.replace(/\\n/g, "\n");
const bindings = text => [...text.matchAll(/\{\{(\d+)!?\}\}/g)].map(m => Number(m[1])).sort((a, b) => a - b);
if (!marker.test(main)) throw new Error("Interface locale marker is missing");

const labels = new Map();
for (const entry of fs.readdirSync(directory).filter(name => name.endsWith(".tsv")).sort()) {
  for (const [index, row] of fs.readFileSync(path.join(directory, entry), "utf8").split(/\r?\n/).entries()) {
    if (!row || row.startsWith("#")) continue;
    const where = `${entry}:${index + 1}`;
    const parts = row.split("\t").map(read);
    const [ko, en, vi] = parts;
    if (parts.length !== 3 || parts.some(label => !label.trim())) throw new Error(`Expected Korean, English and Vietnamese at ${where}`);
    if (labels.has(ko)) throw new Error(`Duplicate interface key at ${where}: ${ko}`);
    const slots = bindings(ko).join();
    if (bindings(en).join() !== slots || bindings(vi).join() !== slots) throw new Error(`Interface placeholders differ at ${where}`);
    labels.set(ko, [en, vi]);
  }
}

const rows = [...labels].map(([ko, pair]) => `  ${JSON.stringify([ko, ...pair])},`).join("\n");
const next = main.replace(marker, () => `// BEGIN GENERATED INTERFACE LOCALES\nconst INTERFACE_LOCALE_ROWS = [\n${rows}\n];\n// END GENERATED INTERFACE LOCALES`);
if (process.argv.includes("--check")) {
  if (next.replace(/\r\n/g, "\n") !== main.replace(/\r\n/g, "\n")) throw new Error("Interface locale bundle is stale");
} else fs.writeFileSync(file, next, "utf8");
console.log(`Interface locale bundle: ${labels.size} Korean, English and Vietnamese entries.`);
