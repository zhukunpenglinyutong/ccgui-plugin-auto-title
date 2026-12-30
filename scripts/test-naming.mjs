// 通过打包入口重放宿主事件。所有 I/O 都由内存夹具代替。
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import activate from "../main.js";

const title = "🧩 搜索框｜修复输入";
const event = { engine: "codex", sessionId: "sid", runId: "r", seq: 4, kind: "done", data: { usage: null } };
const done = "usage://done";
const updated = "usage://updated";

function setup(t, config = {}, sdkVersion = "0.3.28") {
  const timers = new Map();
  let timerId = 0;
  globalThis.window = {
    setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; },
  };
  t.mock.method(globalThis, "clearTimeout", (id) => timers.delete(id));
  t.after(() => { delete globalThis.window; });

  const storage = new Map(Object.entries(config));
  const listeners = new Map();
  const calls = [];
  const snapshot = {
    found: true, indexed: true, cwd: "", existing_names: [], current_name: null, custom_name: null,
    turns: [{ role: "user", text: "修复搜索框" }], fingerprint: "first",
  };
  const responses = [];
  let menu;
  const dispose = activate({
    host: { sdkVersion, isWeb: false, locale: "zh-CN" },
    events: { on(topic, fn) { listeners.set(topic, fn); return () => listeners.delete(topic); } },
    storage: { async get(k) { return storage.get(k); }, async set(k, v) { storage.set(k, v); } },
    ui: {
      registerStatusBarItem() {}, registerSettingsSection() {}, registerCommand() {},
      registerSessionMenuItem(item) { menu = item.run; },
    },
    bridge: { async invoke(_, { bin, args }) {
      const op = bin === "python3" ? args[2] : "model";
      calls.push(op);
      const result = op === "snapshot" ? snapshot : op === "apply" ? { ok: true, rows: 1 }
        : await (responses.shift() ?? { action: "rename", title });
      return { code: 0, stdout: JSON.stringify(result), stderr: "" };
    } },
    sessions: { async refresh() { calls.push("refresh"); } },
  });
  t.after(dispose);
  return {
    calls, timers, snapshot, responses, storage, dispose,
    emit(topic = done, data = event) { listeners.get(topic)?.(data); },
    manual() { menu(event); },
    async flush() {
      const pending = [...timers.values()];
      timers.clear();
      for (const { fn } of pending) fn();
      await setImmediate();
    },
  };
}

test("现代宿主忽略中途用量、空 ID 和未适配引擎，每会话独立合并结束通知", async (t) => {
  const f = setup(t);
  f.emit(updated, { ...event, kind: "usage" });
  f.emit(done, { ...event, sessionId: null });
  f.emit(done, { ...event, engine: "grok" });
  await f.flush();
  assert.deepEqual(f.calls, []);
  f.emit();
  f.emit();
  f.emit(done, { ...event, engine: "pi" });
  await f.flush();
  assert.deepEqual(f.calls, ["snapshot", "model", "apply", "refresh", "snapshot", "model", "apply", "refresh"]);
  f.emit();
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "model").length, 2);
});

test("SDK 0.3.7 仍使用 8 秒防抖的用量更新", async (t) => {
  const f = setup(t, {}, "0.3.7");
  f.emit(updated, { ...event, kind: "usage" });
  f.emit(updated, { ...event, kind: "usage" });
  assert.deepEqual([...f.timers.values()].map((timer) => timer.ms), [8000]);
  await f.flush();
  assert.ok(f.calls.includes("apply"));
});

test("只命名一次时，keep 不会把默认标题锁死，成功后只允许主动重新评估", async (t) => {
  const f = setup(t, { "config.updateExisting": false });
  f.responses.push({ action: "keep" });
  f.emit();
  await f.flush();
  f.emit();
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "model").length, 1);
  f.snapshot.fingerprint = "second";
  f.emit();
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "apply").length, 1);
  f.snapshot.fingerprint = "third";
  f.emit();
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "model").length, 2);
  f.manual();
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "model").length, 3);
});

test("旧的满窗记录可以继续跟随话题，手改之后右键也不能覆盖", async (t) => {
  const f = setup(t, { named: { "codex/sid": { title, engine: "codex", lastCount: 9, at: 1, pinned: false } } });
  f.emit();
  await f.flush();
  assert.ok(f.calls.includes("apply"));
  f.calls.length = 0;
  f.snapshot.custom_name = "手动标题";
  f.emit();
  await f.flush();
  f.manual();
  await f.flush();
  assert.deepEqual(f.calls, ["snapshot"]);
  assert.equal(f.storage.get("named")["codex/sid"].pinned, true);
});

test("迟到的首轮转录可恢复，始终缺失也只重试一次", async (t) => {
  const f = setup(t);
  f.snapshot.found = false;
  f.emit();
  await f.flush();
  assert.deepEqual(f.calls, ["snapshot"]);
  f.snapshot.found = true;
  await f.flush();
  assert.ok(f.calls.includes("apply"));
  f.snapshot.found = false;
  f.emit(done, { ...event, sessionId: "missing" });
  await f.flush();
  await f.flush();
  assert.equal(f.timers.size, 0);
});

test("已暂停时，即使启动时收到结束通知也不调用助手", async (t) => {
  const f = setup(t, { paused: true });
  f.emit();
  await f.flush();
  assert.deepEqual(f.calls, []);
});

test("插件卸载后丢弃计时器、排队任务和模型晚到的结果", async (t) => {
  const f = setup(t);
  let resolve;
  f.responses.push(new Promise((r) => { resolve = r; }));
  f.emit();
  f.emit(done, { ...event, sessionId: "queued" });
  await f.flush();
  assert.deepEqual(f.calls, ["snapshot", "model"]);
  f.emit();
  f.dispose();
  assert.equal(f.timers.size, 0);
  resolve({ action: "rename", title });
  await f.flush();
  assert.deepEqual(f.calls, ["snapshot", "model"]);
});

test("旧版仅保留的首句不占用首次命名，已写过的有效标题仍受一次策略保护", async (t) => {
  const f = setup(t, {
    "config.updateExisting": false,
    named: {
      sid: { title: "临时需求", lastCount: 4, at: 1, pinned: false },
      "codex/other": { engine: "codex", title, lastCount: 9, at: 2, pinned: false },
    },
  });
  f.emit();
  f.emit(done, { ...event, sessionId: "other" });
  await f.flush();
  assert.equal(f.calls.filter((op) => op === "apply").length, 1);
  assert.equal(f.storage.get("named")["codex/sid"].title, title);
});

test("关闭自动命名时不调用助手", async (t) => {
  const f = setup(t, { "config.enabled": false });
  f.emit();
  await f.flush();
  assert.deepEqual(f.calls, []);
});

test("命名失败不登记、不自动空转，下一轮仍可重试", async (t) => {
  const f = setup(t);
  const errors = t.mock.method(console, "error", () => {});
  f.responses.push({ action: "rename", title: "" });
  f.emit();
  await f.flush();
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(f.storage.has("named"), false);
  assert.equal(f.timers.size, 0);
  f.emit();
  await f.flush();
  assert.equal(f.storage.get("named")["codex/sid"].title, title);
});
