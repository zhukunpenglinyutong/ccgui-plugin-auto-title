// 只在临时目录运行打包产物的 Python 助手。模型返回固定结果，不调用真实 CLI。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import activate from "../main.js";

const sid = "test-session";
const title = "🧩 搜索框｜修复输入";
const text = "请修复搜索框输入";
const claudeRow = (role, content) => ({ type: role, message: { role, content } });
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

async function setup(t, engine) {
  const root = mkdtempSync(join(tmpdir(), "auto-title-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: root, USERPROFILE: root, PYTHONIOENCODING: "utf-8",
    CCGUI_APP_DB: join(root, "app.db"), CODEX_HOME: join(root, ".codex"),
    CLAUDE_CONFIG_DIR: join(root, ".claude"), PI_CODING_AGENT_DIR: join(root, `.${engine}`, "agent"),
  };
  const python = (args) => execFileSync("python3", args, { cwd: root, env, encoding: "utf8", timeout: 10000 });
  python(["-c", `
import sqlite3, sys
with sqlite3.connect("app.db") as db:
    db.execute("CREATE TABLE sessions(engine, session_id, title, custom_title, native_title)")
    db.execute("INSERT INTO sessions VALUES(?, ?, ?, NULL, NULL)", sys.argv[1:])
`, engine, sid, "新对话"]);

  const file = engine === "codex" ? join(env.CODEX_HOME, "sessions", `rollout-${sid}.jsonl`)
    : engine === "claude" ? join(env.CLAUDE_CONFIG_DIR, "projects", "project", `${sid}.jsonl`)
    : join(env.PI_CODING_AGENT_DIR, "sessions", "project", `test_${sid}.jsonl`);
  const rows = engine === "codex" ? [{ type: "event_msg", payload: { type: "user_message", message: text } }]
    : engine === "claude" ? [claudeRow("user", text)]
    : [{ type: "title", title: "", pad: " ".repeat(256) },
       { type: "message", message: { role: "user", content: [{ type: "text", text }] } }];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, jsonl(rows));

  const listeners = new Map();
  const storage = new Map([["config.updateExisting", true]]);
  const calls = { refreshes: 0, prompts: [] };
  const errors = t.mock.method(console, "error");
  globalThis.window = { setTimeout: queueMicrotask };
  t.after(() => { delete globalThis.window; });
  const dispose = activate({
    host: { sdkVersion: "0.3.28", locale: "zh-CN", isWeb: false },
    events: { on(topic, fn) { listeners.set(topic, fn); return () => listeners.delete(topic); } },
    ui: {
      registerStatusBarItem() {}, registerSettingsSection() {},
      registerCommand() {}, registerSessionMenuItem() {},
    },
    storage: {
      async get(key) { return storage.get(key); },
      async set(key, value) { storage.set(key, value); },
    },
    sessions: { async refresh() { calls.refreshes++; } },
    bridge: { async invoke(command, { bin, args }) {
      assert.equal(command, "plugin_exec_run");
      if (bin === "python3") {
        // 与宿主 plugin_exec_run 一样按字节截断，不能把半条 JSON 当成快照。
        const stdout = Buffer.from(python(args)).subarray(0, 64 * 1024).toString("utf8");
        return { code: 0, stdout, stderr: "" };
      }
      assert.equal(bin, "claude");
      calls.prompts.push(args.join("\n"));
      calls.beforeResult?.();
      return { code: 0, stdout: JSON.stringify({ action: "rename", title, reason: "测试" }), stderr: "" };
    } },
  });
  t.after(dispose);
  await setImmediate();
  const listener = listeners.get("usage://done");
  assert.equal(typeof listener, "function", "插件应订阅 usage://done");
  async function done(runId = "run-1") {
    listener({ kind: "done", engine, sessionId: sid, runId, seq: 4, data: { usage: null } });
    await setImmediate();
    assert.equal(errors.mock.callCount(), 0, "插件运行时不应报错");
  }
  return { done, calls, storage, python, file, rows, index: join(env.CODEX_HOME, "session_index.jsonl") };
}

for (const engine of ["codex", "claude", "pi", "omp"]) {
  test(`${engine} 仅收到 done 且无用量时，自动写入标题并刷新会话`, async (t) => {
    const { done, calls, storage, python, file, rows, index } = await setup(t, engine);
    await done();
    assert.equal(calls.prompts.length, 1);
    assert.ok(calls.prompts[0].includes(text));
    assert.equal(calls.refreshes, 1);
    assert.equal(storage.get("named")[`${engine}/${sid}`].title, title);
    if (engine === "codex") {
      assert.deepEqual(JSON.parse(readFileSync(index, "utf8")), { id: sid, thread_name: title });
    } else {
      const stored = python(["-c", `
import sqlite3
with sqlite3.connect("app.db") as db:
    print(db.execute("SELECT custom_title FROM sessions").fetchone()[0])
`]);
      assert.equal(stored.trim(), title);
      if (engine === "pi" || engine === "omp") {
        const [header, message] = readFileSync(file, "utf8").trimEnd().split("\n");
        assert.equal(JSON.parse(header).title, title);
        assert.deepEqual(JSON.parse(message), rows[1]);
      }
    }
  });
}

test("中文满窗快照在 64 KiB 内可解析，同样条数的新内容仍可命名", async (t) => {
  const { done, calls, file } = await setup(t, "claude");
  const rows = Array.from({ length: 9 }, (_, i) =>
    claudeRow(i % 3 === 2 ? "assistant" : "user", `第${i}条`.padEnd(1500, "中")));
  writeFileSync(file, jsonl(rows));
  await done();
  assert.equal(calls.prompts.length, 1);
  assert.ok(calls.prompts[0].includes("第8条"));
  await done("run-2");
  assert.equal(calls.prompts.length, 1, "快照不变，重复事件不消耗模型调用");
  appendFileSync(file, jsonl([claudeRow("user", "转向修复登录错误".padEnd(1500, "文"))]));
  await done("run-3");
  assert.equal(calls.prompts.length, 2);
  assert.ok(calls.prompts[1].includes("转向修复登录错误"));
});

test("Codex 原生手动名尚未同步到宿主时也不调模型或写入索引", async (t) => {
  const { done, calls, python, index } = await setup(t, "codex");
  python(["-c", `
import sqlite3, sys
with sqlite3.connect(".codex/state_5.sqlite") as db:
    db.execute("CREATE TABLE threads(id, name, title)")
    db.execute("INSERT INTO threads VALUES(?, ?, ?)", sys.argv[1:])
`, sid, "我手动起的名字", text]);
  await done();
  assert.equal(calls.prompts.length, 0);
  assert.equal(calls.refreshes, 0);
  assert.equal(existsSync(index), false);
});

test("Codex 自动生成的 title 不阻止命名，原索引末行无换行也保留", async (t) => {
  const { done, python, index } = await setup(t, "codex");
  python(["-c", `
import sqlite3, sys
with sqlite3.connect(".codex/state_10.sqlite") as db:
    db.execute("CREATE TABLE threads(id, name, title)")
    db.execute("INSERT INTO threads VALUES(?, NULL, ?)", sys.argv[1:])
`, sid, "派生标题"]);
  const previous = { id: "other", thread_name: "此前的名字" };
  writeFileSync(index, JSON.stringify(previous));
  await done();
  const names = readFileSync(index, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(names, [previous, { id: sid, thread_name: title }]);
});

for (const engine of ["codex", "omp"]) {
  test(`${engine} 模型返回前用户改名时，不写入、不登记为插件标题`, async (t) => {
    const { done, calls, python, storage, index, file, rows } = await setup(t, engine);
    const manuallyNamed = { id: sid, thread_name: "自定义名称" };
    calls.beforeResult = () => {
      if (engine === "codex") writeFileSync(index, jsonl([manuallyNamed]));
      else python(["-c", `
import sqlite3
with sqlite3.connect("app.db") as db:
    db.execute("UPDATE sessions SET custom_title='manual'")
`]);
    };
    await done();
    assert.equal(calls.prompts.length, 1);
    assert.equal(calls.refreshes, 0);
    assert.equal(storage.has("named"), false);
    if (engine === "codex") assert.equal(readFileSync(index, "utf8"), jsonl([manuallyNamed]));
    else {
      assert.equal(readFileSync(file, "utf8"), jsonl(rows));
      assert.equal(python(["-c", 'import sqlite3; print(sqlite3.connect("app.db").execute("SELECT custom_title FROM sessions").fetchone()[0])']).trim(), "manual");
    }
  });
}
