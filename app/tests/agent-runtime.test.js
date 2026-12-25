const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const runtimeSource = source.slice(source.indexOf("function describeAgentFailure("), source.indexOf("function serveStatic("));
const healthSource = source.slice(source.indexOf("function publicAgentHealth("), source.indexOf("function readJson("));

function setup(scenarios, options = {}) {
  const children = [];
  const payloads = [];
  const health = { status: "checking", checkedAt: null };
  const timers = new Set();
  const context = vm.createContext({
    agentHealth: health,
    agentHealthPromise: null,
    agentMaxRetries: 2,
    agentAttemptTimeoutMs: 90000,
    agentHealthTimeoutMs: 30000,
    agentProjectDir: "project",
    agentPythonBin: "python",
    agentBridgePath: "bridge.py",
    agentEnvPath: "project/.env",
    fs: { existsSync: () => true, readFileSync: () => "DASHSCOPE_API_KEY=configured" },
    path,
    process: { env: {} },
    console: { log() {}, error() {} },
    setTimeout(fn, delay) {
      const timer = setTimeout(() => { timers.delete(timer); fn(); }, delay >= 5000 ? (options.timeoutMs || 100) : 5);
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); },
    spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.killed = false;
      child.kill = () => {
        child.killed = true;
        setImmediate(() => child.emit("close", null));
      };
      let payload = "";
      child.stdin.on("data", (chunk) => { payload += chunk; });
      child.stdin.on("finish", () => { payloads.push(JSON.parse(payload)); });
      children.push(child);
      const scenario = scenarios[children.length - 1];
      if (scenario) setImmediate(() => scenario(child));
      return child;
    }
  });
  vm.runInContext(healthSource + runtimeSource, context);
  const response = new EventEmitter();
  response.events = [];
  response.writeHead = () => {};
  response.write = (text) => { response.events.push(JSON.parse(text.slice(6).trim())); };
  response.end = () => { response.writableEnded = true; response.emit("close"); };
  return { context, response, health, children, payloads, timers };
}

function emit(child, event, newline = true) {
  child.stdout.write(`DATA:${JSON.stringify(event)}${newline ? "\n" : ""}`);
}
function success(child) {
  emit(child, { type: "chunk", content: "answer" });
  emit(child, { type: "done" }, false);
  child.emit("close", 0);
}
function fail(detail) {
  return (child) => { child.stderr.write(detail); child.emit("close", 1); };
}
function chat(env) {
  return env.context.streamAgentAnswer(env.response, { message: "question", threadId: "s1" }, { id: 7 });
}

test("temporary failure retries and resumes without resending the question", async () => {
  const env = setup([fail('FAILURE:{"retryable":true}\nAPIConnectionError'), success]);
  await chat(env);
  assert.equal(env.children.length, 2);
  assert.equal(env.payloads[0].resume, false);
  assert.equal(env.payloads[1].resume, true);
  assert.equal(env.payloads[1].threadId, "user-7-s1");
  assert.deepEqual(env.response.events.map((item) => item.type), ["retrying", "chunk", "done"]);
  assert.equal(env.health.status, "healthy");
});

test("retry exhaustion emits one final error after three attempts", async () => {
  const failure = fail("ConnectError: Connection error.");
  const env = setup([failure, failure, failure]);
  await chat(env);
  assert.equal(env.children.length, 3);
  assert.equal(env.response.events.filter((item) => item.type === "retrying").length, 2);
  assert.equal(env.response.events.find((item) => item.type === "error").attempts, 3);
  assert.equal(env.health.status, "unhealthy");
});

test("permission and authentication errors do not retry", async () => {
  for (const detail of ["ConnectError: WinError 10013", "AuthenticationError: 401", "ModuleNotFoundError: missing"]) {
    const env = setup([fail(detail)]);
    await chat(env);
    assert.equal(env.children.length, 1);
    assert.equal(env.response.events[0].type, "error");
  }
});

test("partial output and tool execution are never replayed", async () => {
  for (const type of ["chunk", "tool_started"]) {
    const env = setup([(child) => {
      emit(child, { type, content: type === "chunk" ? "partial answer" : undefined });
      fail("ConnectError: Connection error.")(child);
    }]);
    await chat(env);
    assert.equal(env.children.length, 1);
    assert.equal(env.response.events.some((item) => item.type === "retrying"), false);
  }
});

test("hung requests are bounded by the attempt timeout", async () => {
  const env = setup([], { timeoutMs: 10 });
  await chat(env);
  assert.equal(env.children.length, 3);
  assert.equal(env.children.every((child) => child.killed), true);
  assert.equal(env.response.events.at(-2).type, "error");
});

test("disconnect cancels the child and resolves the request", async () => {
  const env = setup([]);
  const pending = chat(env);
  env.response.emit("close");
  await pending;
  assert.equal(env.children[0].killed, true);
  assert.equal(env.timers.size, 0);
});

test("empty or incomplete protocol output is reported as a failure", async () => {
  const env = setup([(child) => child.emit("close", 0)]);
  await chat(env);
  assert.equal(env.response.events[0].type, "error");
});

test("the student receives completion only once the server has saved the answer", async () => {
  const env = setup([success]);
  let finishSave;
  const saving = new Promise((resolve) => { finishSave = resolve; });
  let startSave;
  const waiting = new Promise((resolve) => { startSave = resolve; });
  const streaming = env.context.streamAgentAnswer(env.response, { message: "question" }, { id: 7 }, async (answer, status) => {
    startSave([answer, status]);
    await saving;
  });
  assert.deepEqual(await waiting, ["answer", "completed"]);
  assert.deepEqual(env.response.events.map(({ type }) => type), ["chunk"]);
  finishSave();
  await streaming;
  assert.deepEqual(env.response.events.at(-1), { type: "done", saved: true });
});

test("health checks coalesce and report final duration", async () => {
  const env = setup([(child) => {
    child.stdout.write('HEALTH:{"ok":true,"details":{"model":"example"}}\n');
    child.emit("close", 0);
  }]);
  const first = env.context.refreshAgentHealth();
  assert.equal(first, env.context.refreshAgentHealth());
  const health = await first;
  assert.equal(env.children.length, 1);
  assert.equal(health.status, "healthy");
  assert.equal(typeof health.durationMs, "number");
  assert.equal(env.context.publicAgentHealth().details, undefined);
  assert.equal(env.context.publicAgentHealth(true).details.model, "example");
});

test("a late process exit cannot overwrite a health timeout", async () => {
  const env = setup([], { timeoutMs: 10 });
  await env.context.refreshAgentHealth();
  const expected = env.health.message;
  env.children[0].stdout.write('HEALTH:{"ok":true}\n');
  env.children[0].emit("close", 0);
  assert.equal(env.health.status, "unhealthy");
  assert.equal(env.health.message, expected);
});
