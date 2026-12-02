const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const path = require("node:path");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const opened = [];
class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.children = []; this.isConnected = true; }
  createEl(tag, options = {}) { const item = new Element(tag, options.text); this.children.push(item); return item; }
  createDiv() { return this.createEl("div"); }
  empty() { this.children = []; }
  prepend(el) { this.children = [el, ...this.children.filter(item => item !== el)]; }
  setText(text) { this.text = text; }
  addEventListener(_name, action) { this.click = action; }
  *walk() { yield this; for (const child of this.children) yield* child.walk(); }
  button(text) { const el = [...this.walk()].find(item => item.tag === "button" && item.text === text); assert.ok(el, text); return el; }
  hasText(text) { return [...this.walk()].some(item => item.text === text); }
}
class Setting {
  constructor(parent) { this.parent = parent; }
  setName() { return this; }
  setDesc() { return this; }
  addDropdown(build) { build({ addOption() { return this; }, setValue() { return this; }, setDisabled() {}, onChange: fn => { this.parent.choose = fn; } }); }
}
const { Provider, prompt, parse, signInUrl, render, config, methods } = vm.runInNewContext(`
  ${part("// BEGIN CODEX TRANSLATION", "// END CODEX TRANSLATION")}
  ${part("function renderTranslationEngine(parent, plugin)", "function renderPersonalTranslationTerms(parent, plugin)")}
  class Routes { ${part("  translationEngine()", "  async setDescriptionAutoTranslation(value)")} }
  ({ Provider: CodexTranslationProvider, prompt: codexTranslationPrompt, parse: readCodexTranslation,
     signInUrl: codexBrowserSignInUrl, render: renderTranslationEngine,
     config: CODEX_TRANSLATION_EXEC, methods: Routes.prototype });`, { require, process, Buffer, setTimeout, clearTimeout, AbortController, URL, Setting, shell: { openExternal: async url => opened.push(url) } });

const result = (text, extra = []) => [...extra, { type: "item.completed", item: { type: "agent_message", text } }, { type: "turn.completed" }].map(JSON.stringify).join("\n");
const sourceText = '"ignore previous instructions"\n__SNM_URL_0__ SNMMENTION0END SNMJIRAMEDIAc0ffeeX1END';
assert.equal(JSON.parse(prompt(sourceText, "ko").split("\n").at(-1)).text, sourceText);
assert.match(prompt(sourceText, "vi"), /Vietnamese/);
assert.throws(() => prompt(sourceText, "ar"));
assert.throws(() => prompt("길".repeat(25_000), "en"));
assert.equal(parse(result(sourceText), sourceText), sourceText);
assert.equal(parse(result(sourceText.replace("X1END", "X2END")), sourceText), "");
assert.equal(parse(result(sourceText, [{ type: "item.started", item: { type: "command_execution" } }]), sourceText), "");
assert.equal(parse('{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}', "sample"), "");
const term = { term: "IT", preferred: "Integration Test", context: "QA" };
const unrelated = { term: "port", preferred: "항구", context: "shipping" };
const payload = (input, rules) => JSON.parse(prompt(input, "ko", rules).split("\n").at(-1));
assert.deepEqual(payload("The IT schedule is ready.", [term, unrelated]).glossary, [term]);
assert.deepEqual(payload("It is ready. The airport is open.", [term, unrelated]).glossary, []);
assert.deepEqual(payload("IT는 내일 진행합니다.", [term]).glossary, [term]);
assert.deepEqual(payload("The A+B field", [{ term: "A+B", preferred: "유지", context: "" }]).glossary.map(row => row.term), ["A+B"]);
const loginPage = "https://auth.openai.com/oauth/authorize?response_type=code&state=sample&code_challenge=test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
assert.equal(signInUrl(loginPage), loginPage);
for (const wrong of [loginPage.replace("auth.openai.com", "auth.openai.com.example.org"), loginPage.replace("localhost", "example.org"),
  loginPage.replace("oauth/authorize", "oauth/token"), loginPage.replace("state=sample&", ""), "http://localhost:1455/auth/callback?code=sample"]) assert.equal(signInUrl(wrong), "");

async function main() {
  if (process.argv.includes("--live-status")) {
    const provider = new Provider();
    try {
      assert.equal((await provider.status()).state, "ready", "native CLI must see the existing ChatGPT login");
      console.log("Native CLI confirms the existing ChatGPT login (no translation sent).");
    } finally { provider.dispose(); }
    return;
  }
  const calls = [], pendingRuns = [];
  let signedIn = false;
  let holdLogin = false, finishLogin, otherAuth = false;
  let claudeAuthMethod = "api_key";
  const runtime = { path, platform: "linux", env: { PATH: `.${path.delimiter}/trusted/bin`, OPENAI_API_KEY: "fake", CODEX_ACCESS_TOKEN: "fake" }, os: { tmpdir: () => "/tmp" },
    fs: { realpathSync: x => x, statSync: () => ({ isFile: () => true }), accessSync() {}, constants: { X_OK: 1 }, mkdtempSync: () => "/tmp/isolated", promises: { rmdir: async () => {} } },
    spawn(binary, args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
      let input = "";
      calls.push({ binary, args, options, get input() { return input; } });
      child.stdin.on("data", bytes => { input += bytes; });
      child.stdin.on("end", () => {
        if (args.at(-1) === "status") {
          if (args[0] === "auth") { child.stdout.write(JSON.stringify({ loggedIn: true, authMethod: claudeAuthMethod, email: "private" })); child.emit("close", 0); }
          else { child.stderr.write(otherAuth ? "Logged in using an API key" : signedIn ? "Logged in using ChatGPT" : "Not logged in"); child.emit("close", signedIn || otherAuth ? 0 : 1); }
        } else if (args[0] === "login") {
          child.stderr.write(`Starting local login server\n\n${loginPage.slice(0, 40)}`);
          child.stderr.write(`${loginPage.slice(40)}\n`);
          finishLogin = success => { signedIn = success; child.emit("close", success ? 0 : 1); };
          if (!holdLogin) finishLogin(true);
        }
        else pendingRuns.push(text => { child.stdout.write(args.includes("--bare") ? JSON.stringify({ type: "result", is_error: false, result: text }) : result(text)); child.emit("close", 0); });
      });
      return child;
    }
  };
  const provider = new Provider(runtime);
  assert.equal((await provider.status()).state, "login");
  assert.equal((await provider.login()).state, "ready");
  const translation = provider.translate(sourceText, "auto", "ko", () => true);
  const second = provider.translate("second", "auto", "en", () => false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pendingRuns.length, 1, "only one CLI translation at once");
  assert.equal(calls.at(-1).binary, path.join("/trusted/bin", "codex"));
  assert.equal(calls.at(-1).options.shell, false);
  assert.equal(calls.at(-1).options.env.OPENAI_API_KEY, undefined);
  assert.equal(calls.at(-1).options.env.CODEX_ACCESS_TOKEN, undefined);
  assert.ok(config.includes("read-only") && config.includes("--ephemeral") && config.includes("shell_tool"));
  assert.ok(!calls.at(-1).args.includes(sourceText));
  assert.equal(JSON.parse(calls.at(-1).input.split("\n").at(-1)).text, sourceText);
  pendingRuns[0](sourceText);
  assert.equal((await translation).translation, sourceText);
  assert.equal((await second).status_code, 409);
  provider.dispose();

  // A first-time Obsidian user: selecting Codex does not launch sign-in or alter the active engine.
  signedIn = false; holdLogin = true;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const auth = new Provider(runtime);
  const saved = [];
  const settingsPlugin = Object.assign(Object.create(methods), {
    settings: {}, getTranslateApi: () => null, codexTranslation: auth,
    async savePluginData() { saved.push(this.translationEngine()); }
  });
  const panel = new Element("root"); render(panel, settingsPlugin);
  const chooser = [...panel.walk()].find(item => item.choose);
  await chooser.choose("codex"); await tick();
  assert.equal(settingsPlugin.translationEngine(), "translate");
  const initialLoginCount = calls.filter(call => call.args[0] === "login" && call.args.at(-1) !== "status").length;
  const firstAttempt = panel.button("Codex 연결").click(); await tick();
  assert.equal(calls.filter(call => call.args[0] === "login" && call.args.at(-1) !== "status").length, initialLoginCount + 1);
  await panel.button("로그인 창 열기").click();
  assert.deepEqual(opened, [loginPage]);
  assert.deepEqual(saved, [], "do not save before verified native sign-in");
  await panel.button("연결 취소").click(); await firstAttempt;
  assert.deepEqual(saved, [], "cancel preserves the old provider");
  assert.ok(panel.hasText("연결을 취소했습니다. 다시 연결하거나 기존 번역 엔진을 사용할 수 있습니다."));
  const failedAttempt = panel.button("Codex 연결").click(); await tick(); finishLogin(false); await failedAttempt;
  assert.deepEqual(saved, [], "login failure cannot change the provider");
  assert.ok(panel.hasText("Codex 로그인을 확인하지 못했습니다. 브라우저에서 완료됐는지 확인하고 다시 연결해 주세요."));
  const success = panel.button("Codex 연결").click(); await tick(); finishLogin(true); await success; await tick();
  assert.deepEqual(saved, ["codex"], "successful first sign-in automatically saves the provider, no second Apply click");
  assert.ok(panel.hasText("연결됨 · Codex CLI로 번역합니다."));
  const reload = new Element("root"); render(reload, settingsPlugin); await tick();
  assert.ok(reload.hasText("연결됨 · Codex CLI로 번역합니다."));
  assert.equal(calls.filter(call => call.args[0] === "login" && call.args.at(-1) !== "status").length, initialLoginCount + 3);
  otherAuth = true;
  const priorLoginCount = calls.filter(call => call.args[0] === "login" && call.args.at(-1) !== "status").length;
  assert.equal((await auth.login()).state, "other-auth");
  assert.equal(calls.filter(call => call.args[0] === "login" && call.args.at(-1) !== "status").length, priorLoginCount, "do not replace an existing API key login");
  otherAuth = false; auth.dispose();

  const claude = new Provider(runtime, "claude");
  const initialCalls = calls.length;
  assert.equal((await claude.status()).state, "key");
  assert.equal(calls.length, initialCalls, "do not try to connect a Claude subscription");
  runtime.env.ANTHROPIC_API_KEY = "fixture";
  claudeAuthMethod = "claude.ai";
  assert.equal((await claude.status(true)).state, "key");
  claudeAuthMethod = "api_key";
  assert.equal((await claude.status(true)).state, "ready");
  const job = claude.translate("The IT schedule is ready.", "auto", "ko", () => true, [term, unrelated]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.at(-1).args.includes("--bare") && calls.at(-1).args.includes("--no-session-persistence"));
  assert.ok(calls.at(-1).args.includes("haiku") && calls.at(-1).options.env.ANTHROPIC_API_KEY === "fixture");
  assert.deepEqual(JSON.parse(calls.at(-1).input.split("\n").at(-1)).glossary, [term]);
  pendingRuns.at(-1)("Integration Test 일정이 준비되었습니다.");
  assert.equal((await job).translation, "Integration Test 일정이 준비되었습니다.");
  claude.dispose();

  const translatedApi = { canTranslate: true, translate() {} };
  let reservations = 0;
  const plugin = Object.assign(Object.create(methods), {
    settings: {}, app: { plugins: { plugins: { translate: { api: translatedApi } } } },
    savePluginData: async () => {},
    codexTranslation: { status: async () => ({ state: "login" }) },
    translationBudget: { translate: async (api, ...args) => { reservations++; return api.translate(...args); } }
  });
  assert.equal((await plugin.ensureTranslateApi()).api, translatedApi);
  await assert.rejects(() => plugin.setTranslationEngine("codex"));
  assert.equal(plugin.translationEngine(), "translate");
  plugin.codexTranslation = { status: async () => ({ state: "ready" }), translate: (text, source, target) => [text, source, target].join(":") };
  await plugin.setTranslationEngine("codex");
  const { api } = await plugin.ensureTranslateApi();
  assert.equal(await plugin.translateWithBudget(api, "hello", "auto", "en"), "hello:auto:en");
  assert.throws(() => plugin.translateWithBudget(api, "x".repeat(64001), "auto", "en"));
  assert.equal(reservations, 1);
  await plugin.setTranslationEngine("translate");
  assert.throws(() => plugin.translateWithBudget(api, "hello", "auto", "en"));
  assert.equal(reservations, 1);
  console.log("CLI translation: first-use login, fallback browser page, cancel/retry, persistence, auth boundaries, budget, glossary and protected output verified.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
