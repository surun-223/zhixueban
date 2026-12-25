const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const vm = require("node:vm");
const { test } = require("node:test");
const { transcribeQuestionImage, validateQuestionImage } = require("../image-question-service");

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/6kAAAAASUVORK5CYII=";
const frontend = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");

function mockBridge(result, exitCode = 0) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false });
  child.kill = () => { child.killed = true; setImmediate(() => child.emit("close", null)); };
  const options = { spawnProcess: () => child, pythonBin: "python", bridgePath: "bridge.py" };
  let input = "";
  child.stdin.on("data", (chunk) => { input += chunk; });
  child.stdin.on("finish", () => {
    assert.equal(JSON.parse(input).image, png);
    if (result) setImmediate(() => {
      child.stdout.write(JSON.stringify(result));
      child.emit("close", exitCode);
    });
  });
  return { child, options };
}

test("image validation rejects remote URLs, invalid Base64, mislabeled files and oversized images", () => {
  assert.equal(validateQuestionImage(png), true);
  assert.equal(validateQuestionImage("https://example.com/question.png"), false);
  assert.equal(validateQuestionImage(png.replace("png", "jpeg")), false);
  assert.equal(validateQuestionImage(`${png}====`), false);
  assert.equal(validateQuestionImage(`data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64")}`), false);
});

test("transcription preserves newlines, math and review status", async () => {
  const result = { text: "题目：求 $x^2$。\nA. 16\nB. [看不清]", needsReview: true };
  assert.deepEqual(await transcribeQuestionImage(png, mockBridge(result).options), result);
});

test("unreadable, malformed responses and rate limits return actionable errors", async () => {
  await assert.rejects(transcribeQuestionImage(png, mockBridge({ error: "UNREADABLE" }).options), { statusCode: 422 });
  await assert.rejects(transcribeQuestionImage(png, mockBridge({ text: 9 }).options), { statusCode: 502 });
  await assert.rejects(transcribeQuestionImage(png, mockBridge({ error: "RateLimitError", status: 429 }, 1).options), { code: "IMAGE_RATE_LIMIT" });
});

test("timeout and client cancellation terminate the recognition child", async () => {
  const timeout = mockBridge();
  await assert.rejects(transcribeQuestionImage(png, { ...timeout.options, timeoutMs: 15 }), { code: "IMAGE_TIMEOUT" });
  assert.equal(timeout.child.killed, true);
  const cancelled = mockBridge();
  const controller = new AbortController();
  const task = transcribeQuestionImage(png, { ...cancelled.options, signal: controller.signal });
  controller.abort();
  await assert.rejects(task, { code: "IMAGE_CANCELLED" });
  assert.equal(cancelled.child.killed, true);
});

test("image submission sends the photo directly with no typed text, using a default instruction", async () => {
  const session = { id: "s1", messages: [] };
  const state = { inputMode: "image", imageQuestion: { image: png, text: "", status: "ready" }, stage: "初中", subject: "化学", mode: "explain" };
  const requests = [];
  const ctx = vm.createContext({
    state, Date, JSON, console,
    getCurrentSession: () => session,
    clearImageQuestion: () => { state.imageQuestion = null; },
    renderApp() {}, toast() {}, createSessionTitle: (value) => value,
    createRecommendations: () => [],
    logQuestionToAnalytics: async (_, payload) => { requests.push(["history and retrieval", payload]); return 42; },
    streamAgentAnswer: async (_, payload) => requests.push(["agent", payload])
  });
  const readySource = frontend.slice(frontend.indexOf("function imageQuestionReady("), frontend.indexOf("function renderMessage("));
  const submitSource = frontend.slice(frontend.indexOf("async function sendQuestion("), frontend.indexOf("async function logQuestionToAnalytics("));
  vm.runInContext(readySource + submitSource, ctx);
  await ctx.sendQuestion();
  // 无补充文字也应直接发图：默认指令 + 原图，且历史/adapter 都标记带图
  assert.equal(requests.length, 2);
  assert.match(requests[0][1].question, /图片/);
  assert.equal(requests[0][1].imageAttached, true);
  assert.equal(requests[0][1].captureSources, true);
  assert.match(requests[1][1].message, /图片/);
  assert.equal(requests[1][1].image, png);
  assert.equal(requests[1][1].recordId, 42);
});

test("image submission uses optional typed note when provided", async () => {
  const session = { id: "s2", messages: [] };
  const text = "请讲第 2 小题";
  const state = { inputMode: "image", imageQuestion: { image: png, text, status: "ready" }, stage: "初中", subject: "化学", mode: "explain" };
  const requests = [];
  const ctx = vm.createContext({
    state, Date, JSON, console,
    getCurrentSession: () => session,
    clearImageQuestion: () => { state.imageQuestion = null; },
    renderApp() {}, toast() {}, createSessionTitle: (value) => value,
    createRecommendations: () => [],
    logQuestionToAnalytics: async (_, payload) => { requests.push(["history", payload]); return 42; },
    streamAgentAnswer: async (_, payload) => requests.push(["agent", payload])
  });
  const readySource = frontend.slice(frontend.indexOf("function imageQuestionReady("), frontend.indexOf("function renderMessage("));
  const submitSource = frontend.slice(frontend.indexOf("async function sendQuestion("), frontend.indexOf("async function logQuestionToAnalytics("));
  vm.runInContext(readySource + submitSource, ctx);
  await ctx.sendQuestion();
  assert.equal(requests[0][1].question, text);
  assert.equal(requests[1][1].message, text);
  assert.equal(requests[1][1].image, png);
});
