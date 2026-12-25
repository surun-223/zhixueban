const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const source = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const section = (code, start, end) => code.slice(code.indexOf(start), code.indexOf(end));
const server = source("server.js");
const app = source("app.js");
const backend = vm.createContext({ path, Buffer, documentTextLimit: 24 * 1024 * 1024 });
vm.runInContext(section(server, "function parseDocumentInput(", "function documentFromRow("), backend);

test("PDF chunks do not cross page boundaries and keep numbering across blank pages", () => {
  const input = backend.parseDocumentInput({
    name: "pages.pdf", stage: "初中", subject: "数学",
    pages: [{ pageNumber: 1, text: "甲".repeat(1000) }, { pageNumber: 2, text: "" }, { pageNumber: 3, text: "丙" }]
  });
  const chunks = backend.splitDocumentPages(input);
  assert.deepEqual(Array.from(chunks, (chunk) => chunk.pageNumber), [1, 1, 3]);
  assert.deepEqual(Array.from(chunks, (chunk) => chunk.title.slice(0, 9)), ["Chunk 001", "Chunk 002", "Chunk 003"]);
  assert.equal(chunks[2].content, "丙");
});

test("malformed page numbers are rejected and flat uploads never guess page numbers", () => {
  const metadata = { name: "old.pdf", stage: "初中", subject: "数学" };
  for (const pages of [
    [{ pageNumber: 0, text: "x" }],
    [{ pageNumber: 1.5, text: "x" }],
    [{ pageNumber: 2, text: "x" }, { pageNumber: 2, text: "y" }],
    [{ pageNumber: 3, text: "x" }, { pageNumber: 1, text: "y" }]
  ]) assert.ok(backend.parseDocumentInput({ ...metadata, pages }).message);
  for (const name of ["old.pdf", "notes.txt"]) {
    const input = backend.parseDocumentInput({ ...metadata, name, text: "页码未保存的文本" });
    assert.equal(backend.splitDocumentPages(input)[0].pageNumber, null);
  }
});

test("PDF upload extraction keeps the reader's original page number", async () => {
  const pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({
    promise: Promise.resolve({
      numPages: 3,
      getPage: async (n) => ({ getTextContent: async () => ({ items: n === 2 ? [] : [{ str: `Page ${n}`, hasEOL: true }] }) })
    })
  }) };
  const frontend = vm.createContext({ window: { pdfjsLib }, TextDecoder });
  vm.runInContext(section(app, "async function extractDocumentText(", "function uploadAdminDocument("), frontend);
  const input = await frontend.extractDocumentText({ name: "notes.pdf", arrayBuffer: async () => new ArrayBuffer(0) });
  assert.deepEqual(Array.from(input.pages, (item) => item.pageNumber), [1, 3]);
});

test("history restores exact snapshot, renders only valid reference labels and escapes source content", () => {
  const snapshot = [
    { reference: "S1", title: "<notes>.pdf", chunk: "Chunk 001", text: "第一行\n第二行", pageNumber: 3, fileType: "PDF" },
    { reference: "S2", title: "old.pdf", chunk: "Chunk 010", text: "旧片段", pageNumber: null, fileType: "PDF" }
  ];
  const hex = (value) => Buffer.from(JSON.stringify(value)).toString("hex");
  assert.equal(backend.decodeSourceSnapshot("\\N"), null);
  assert.equal(backend.decodeSourceSnapshot("NULL"), null);
  assert.equal(backend.decodeSourceSnapshot(Buffer.from('{"truncated":').toString("hex")), null);
  assert.equal(backend.decodeHex("NULL"), null);
  assert.equal(backend.decodeSourceSnapshot(hex([])).length, 0);
  assert.equal(JSON.stringify(backend.decodeSourceSnapshot(hex(snapshot))), JSON.stringify(snapshot));

  const frontend = vm.createContext({ state: { sessions: [] }, createSessionTitle: (value) => value, formatRecordDate: () => "", renderEmpty: (_, value) => value });
  vm.runInContext(
    section(app, "function mergePersistedAnswerRecord(", "function formatRecordDate(") +
    section(app, "function renderSources(", "function renderRecommendations(") +
    app.slice(app.indexOf("function escapeHtml("), app.indexOf("\n}", app.indexOf("function escapeHtml(")) + 2),
    frontend
  );
  frontend.mergePersistedAnswerRecord({ id: 1, sessionId: "test", question: "题目", answer: "回答 [S1] [S999]", status: "completed", sources: snapshot });
  const answer = frontend.state.sessions[0].messages[1];
  assert.equal(answer.sources, snapshot);
  const html = frontend.renderSources(answer.sources, answer.content);
  assert.match(html, /S1 · 回答已标注/);
  assert.match(html, /S2 · 当轮检索片段/);
  assert.match(html, /PDF 第 3 页/);
  assert.match(html, /页码未记录/);
  assert.match(html, /&lt;notes&gt;.pdf/);
  assert.match(html, /第一行\n第二行/);
  assert.doesNotMatch(html, /S999/);
  assert.match(frontend.renderSources(null), /没有保存来源/);
  assert.match(frontend.renderSources([]), /暂无高匹配度/);
});

test("creating a question captures server sources once and Agent reloads only the owner's snapshot", async () => {
  const source = { title: "notes.pdf", text: "独立原文", chunkId: 42, pageNumber: 3 };
  const saved = [{ ...source, reference: "S1" }];
  const question = { question: "原问题", sessionId: "session", stage: "初中", subject: "数学", mode: "讲解", captureSources: true };
  let searchCalls = 0;
  let agentCalls = 0;
  const hex = (value) => Buffer.from(value).toString("hex");
  const context = vm.createContext({
    Buffer, dbConfig: { database: "test" },
    getSessionUser: ({ user }) => user,
    requireSessionUser: ({ user }) => user,
    readJson: async ({ body }) => body,
    sendJson: (res, status, body) => Object.assign(res, { status, body }),
    sendError: (res, status) => Object.assign(res, { status }),
    positiveId: Number,
    knowledgeService: { search: async (query) => {
      assert.equal(query, question.question);
      searchCalls += 1;
      return { sources: [source], warning: null };
    } },
    runMysql: async (sql) => {
      if (sql.startsWith("INSERT")) {
        assert.ok(sql.includes("source_snapshot"));
        assert.ok(sql.includes(JSON.stringify(saved)));
        return "15";
      }
      assert.match(sql, /FROM qa_records WHERE id = 15 AND user_id = [12] LIMIT 1/);
      return sql.includes("user_id = 1")
        ? [question.question, question.stage, question.subject, question.mode, question.sessionId, JSON.stringify(saved)].map(hex).join("\t")
        : "";
    },
    streamAgentAnswer: async (_, payload) => {
      agentCalls += 1;
      assert.equal(payload.message, question.question);
      assert.equal(payload.threadId, question.sessionId);
      assert.equal(JSON.stringify(payload.retrieveDocs), JSON.stringify(saved));
    }
  });
  vm.runInContext(
    section(server, "function sqlString(", "function runMysql(") +
    section(server, "function parseRows(", "function parseCookies(") +
    section(server, "function parseAnalyticsInput(", "function parseDocumentInput(") +
    section(server, "function decodeHex(", "function documentFromRow(") +
    section(server, "async function handleApi(", "function isRetryableAgentFailure("),
    context
  );
  const post = async (id, pathname, body) => {
    const response = {};
    await context.handleApi({ method: "POST", user: { id, role: "student" }, body }, response, { pathname });
    return response;
  };
  const response = await post(1, "/api/analytics/questions", { ...question, retrieveDocs: [{ text: "client" }] });
  assert.equal(response.status, 201);
  assert.equal(response.body.recordId, 15);
  assert.equal(JSON.stringify(response.body.sources), JSON.stringify(saved));
  const payload = { recordId: 15, message: "client", threadId: "client", retrieveDocs: [{ text: "client" }] };
  assert.equal((await post(2, "/api/ai/chat/stream", payload)).status, 404);
  await post(1, "/api/ai/chat/stream", payload);
  assert.equal(searchCalls, 1);
  assert.equal(agentCalls, 1);
});
