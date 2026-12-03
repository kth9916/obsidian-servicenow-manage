const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const first = source.indexOf("const INTERFACE_LANGUAGES"), last = source.indexOf("function localizedWorkNoteBasename", first);
const api = new Function(source.slice(first, last) + "return { bundledUserGuide, interfaceCaption };")();
for (const [locale, start, actual] of [
  ["ko", "시작하기", "사용자 가이드"], ["en", "Set up your workspace", "User Guide"],
  ["vi", "Thiết lập không gian làm việc", "Hướng dẫn sử dụng"]
]) {
  const guide = api.bundledUserGuide(locale);
  assert.equal(guide[0][0], start);
  assert.equal(guide.length, 7);
  assert(guide.every(([heading, body]) => heading.length && body.length > 60));
  assert.equal(api.interfaceCaption(locale, "사용자 가이드"), actual);
  assert.match(guide.flat().join(" "), /AI Wiki/);
  assert.match(guide.flat().join(" "), /Codex CLI.*Claude CLI/);
  if (locale !== "ko") assert.doesNotMatch(guide.flat().join(" "), /\p{Script=Hangul}/u);
}
assert.deepEqual(api.bundledUserGuide("unsupported"), api.bundledUserGuide("ko"));
assert.equal(api.interfaceCaption("en", "저장된 주간 보고"), "Saved weekly reports");
assert.equal(api.interfaceCaption("vi", "주간 보고 저장"), "Lưu báo cáo tuần");
assert.equal(api.interfaceCaption("en", "번역 설정 (선택)"), "Translation setup (optional)");
assert.equal(api.interfaceCaption("vi", "번역 설정 (선택)"), "Thiết lập dịch thuật (không bắt buộc)");
const dependencies = source.split("  renderDependencies(contentEl) {")[1].split("  renderDisplaySettings(contentEl) {")[0];
assert.match(dependencies, /createEl\("details"[\s\S]+if \(optional\.open.*\) renderTranslationEngine/);
assert.doesNotMatch(source.split("  renderWelcome(contentEl) {")[1].split("  renderDependencies(contentEl) {")[0], /renderDescriptionAutoTranslationToggle/);
assert.match(source, /id: "user-guide", name: "사용자 가이드", callback: \(\) => openBundledUserGuide/);
console.log("User guide: complete local KO/EN/VI onboarding, stable fallback, reversible captions, and command entry.");
