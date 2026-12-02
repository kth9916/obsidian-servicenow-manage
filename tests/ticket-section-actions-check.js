const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

function sourceBetween(from, to) {
  const start = main.indexOf(from);
  const end = main.indexOf(to, start + from.length);
  assert(start >= 0 && end > start);
  return main.slice(start, end);
}

class Element {
  constructor(tag, text = "", classes = []) {
    this.tag = tag;
    this.text = text;
    this.classes = new Set(classes);
    this.classList = { add: name => this.addClass(name) };
    this.children = [];
    this.handlers = {};
  }
  get isConnected() { return this.tag === "body" || Boolean(this.parentElement?.isConnected); }
  get childNodes() { return [{ textContent: this.text }, ...this.children]; }
  get textContent() { return this.childNodes.map(node => node.textContent).join(""); }
  get previousElementSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) - 1] || null;
  }
  addClass(name) { this.classes.add(name); }
  removeClass(name) { this.classes.delete(name); }
  matches(selector) {
    return selector.split(/,\s*/).some(term => term.startsWith(".") ? this.classes.has(term.slice(1)) : this.tag === term);
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  querySelectorAll(selector) {
    return this.children.flatMap(el => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  appendChild(node) { node.remove(); this.children.push(node); node.parentElement = this; return node; }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(el => el !== this);
    this.parentElement = null;
  }
  createEl(tag, options) { return this.appendChild(new Element(tag, options.text, [options.cls])); }
  addEventListener(name, fn) { this.handlers[name] = fn; }
}

const frames = new Map();
let sequence = 0;
const window = {
  requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence; },
  cancelAnimationFrame(id) { frames.delete(id); }
};
function flushFrame() {
  for (const [id, fn] of [...frames]) { frames.delete(id); fn(); }
}
const observers = [];
class Observer {
  constructor(fn) { this.notify = fn; observers.push(this); }
  observe(root) { this.root = root; }
  disconnect() { this.root = null; }
}
const mount = new Function("window", "MutationObserver",
  sourceBetween("function normalizedHeadingText(", "function matchTodoHeading(") +
  sourceBetween("const TICKET_SECTION_HEADING_SELECTOR", "class TicketTodoActionsRenderChild") +
  "return ({" + sourceBetween("  renderTicketSectionAction(el,", "  decorateTicketNote(el,") + "}).renderTicketSectionAction;"
)(window, Observer);

function layout() {
  const body = new Element("body");
  const preview = body.appendChild(new Element("div", "", ["markdown-preview-section"]));
  const addHeading = (tag, title) => preview.appendChild(new Element("div")).appendChild(new Element(tag, title));
  const addBlock = () => preview.appendChild(new Element("div")).appendChild(new Element("div"));
  return { body, preview, addHeading, addBlock };
}

const callbacks = [], file = {};
const plugin = {
  openTicketTodoEntry(...args) { callbacks.push(args); },
  openTodoWorkflowSettings() { callbacks.push("settings"); },
  openTicketWorkLogEntry(...args) { callbacks.push(args); }
};
const attach = (block, type = "todo") => mount.call(plugin, block, file, "CR0000000", type);
const hidden = block => block.classes.has("clt-ticket-heading-action-mounted");

{
  const { addHeading, addBlock, preview } = layout();
  const history = addHeading("h2", "📝 작업 일지");
  const block = addBlock();
  const { button, configure, unmount } = attach(block);
  assert.equal(button.parentElement, block, "must not attach to work log when heading fragment is late");
  assert.equal(configure.parentElement, block);
  assert.equal(hidden(block), false);

  const heading = addHeading("h2", "✅ To-Do");
  // The heading fragment reaches the preview before an existing action block.
  preview.children.unshift(preview.children.pop());
  preview.children.splice(1, 0, preview.children.shift());
  observers.at(-1).notify();
  flushFrame();
  assert.deepEqual(heading.children, [button, configure]);
  assert.equal(hidden(block), true);
  assert.equal(history.children.length, 0);
  button.handlers.click();
  configure.handlers.click();
  assert.deepEqual(callbacks.splice(0), [[file, "CR0000000"], "settings"]);

  const wrapper = heading.parentElement;
  heading.remove();
  observers.at(-1).notify();
  flushFrame();
  assert.equal(hidden(block), false);
  assert.deepEqual(block.children, [button, configure]);
  const newHeading = wrapper.appendChild(new Element("h2", "To-Do"));
  observers.at(-1).notify();
  flushFrame();
  assert.deepEqual(newHeading.children, [button, configure]);
  newHeading.text = "다른 제목";
  observers.at(-1).notify();
  flushFrame();
  assert.equal(button.parentElement, block, "a renamed heading no longer owns the action");
  unmount();
  assert.equal(block.children.length, 0);
  assert.equal(observers.at(-1).root, null);
}

for (const boundary of ["To-Do 참고 자료", "다른 섹션"]) {
  const { addHeading, addBlock } = layout();
  const earlier = addHeading("h2", "To-Do");
  addHeading("h3", boundary);
  const block = addBlock();
  const view = attach(block);
  assert.equal(view.button.parentElement, block, "must not cross a different section boundary");
  assert.equal(earlier.children.length, 0);
  view.unmount();
}
{
  const { addHeading, addBlock } = layout();
  addHeading("h2", "To-Do");
  const block = addBlock();
  const worklog = attach(block, "worklog");
  assert.equal(worklog.button.parentElement, block, "work-log actions must not attach to To-Do");
  worklog.unmount();
}
{
  const { addHeading, addBlock } = layout();
  const embedded = addHeading("h2", "To-Do");
  embedded.parentElement.addClass("internal-embed");
  const block = addBlock();
  const view = attach(block);
  assert.equal(view.button.parentElement, block, "a heading from an embedded note is not a target");
  view.unmount();
}

function checkNote(markdown, label) {
  const { addHeading, addBlock } = layout();
  const lines = markdown.split(/\r?\n/);
  const blockLine = lines.findIndex(line => line === "```clt-ticket-todo-actions");
  assert(blockLine >= 0, label + ": missing action block");
  let heading = null;
  let fenced = false;
  for (const line of lines.slice(0, blockLine)) {
    if (/^```/.test(line)) { fenced = !fenced; continue; }
    const m = !fenced && line.match(/^(#{1,6})\s+(.+)$/);
    if (m) heading = addHeading("h" + m[1].length, m[2]);
  }
  const block = addBlock();
  const view = attach(block);
  assert.match(heading?.text || "", /to[- ]?do/i, label + ": unexpected closest heading");
  assert.deepEqual(heading.children, [view.button, view.configure], label + ": both buttons go beside To-Do");
  assert.equal(hidden(block), true);
  view.unmount();
  assert.equal(heading.children.length, 0);
}

for (const title of ["## To-Do", "## ✅ To-Do", "### To Do", "## To-Do]"]) {
  checkNote(["## 작업 일지", "### 2026-01-01 | 이전 기록", title, "", "```clt-ticket-todo-actions", "ticket: CR0000000", "```"].join("\n"), title);
}
for (const filePath of JSON.parse(process.env.SNM_TICKET_LAYOUT_FILES || "[]")) {
  const ticket = path.basename(filePath, ".md");
  checkNote(fs.readFileSync(filePath, "utf8"), ticket);
  console.log("Verified heading buttons from local note structure: " + ticket);
}
console.log("PASS ticket section actions: correct heading, both clicks, late/replaced headings, boundary and embed isolation, and unload.");
