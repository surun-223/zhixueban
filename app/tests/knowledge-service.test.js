const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { createKnowledgeService, cosineSimilarity, rankChunks, validateVectors, embeddingText, searchTerms } = require("../knowledge-service");

function chunk(id, content, vector = null, extra = {}) {
  return { chunkId: id, chunkIndex: id, chunkTitle: "教材", content, vector, stage: "初中", subject: "化学", ...extra };
}

test("cosine rejects invalid vectors and distinguishes opposite directions", () => {
  assert.equal(cosineSimilarity([1, 0], [2, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), null);
  assert.equal(cosineSimilarity([1], [1, 0]), null);
  assert.equal(cosineSimilarity([NaN], [1]), null);
});

test("semantic retrieval finds synonyms without literal overlap and filters unrelated vectors", () => {
  const result = rankChunks([chunk(1, "二氧化碳制取试剂及排空气法", [1, 0]), chunk(2, "古诗鉴赏", [0, 1])], "实验室制法", [1, 0]);
  assert.deepEqual(result.map((item) => item.chunkId), [1]);
  assert.equal(result[0].retrievalMethod, "semantic");
});

test("keyword fallback works across subjects, deduplicates text and respects topK", () => {
  const result = rankChunks([chunk(1, "一次函数的斜率决定直线的方向"), chunk(2, "一次 函数的斜率决定直线的方向"), chunk(3, "一次函数图像")], "一次函数的斜率", null, { topK: 2 });
  assert.equal(result.length, 2);
  assert.equal(result[0].chunkId, 1);
  assert.ok(result.every((item) => item.retrievalMethod === "keyword"));
  assert.deepEqual(rankChunks([chunk(1, "氧气")], "三角函数", null), []);
});

test("hybrid ranking prefers a strong comparison table to incidental matches", () => {
  const result = rankChunks([chunk(1, "药品反应原理收集方法检验", [0.7, 0.3]), chunk(2, "三种气体杂质", [0.8, 0.2])], "三种气体实验室制法", [1, 0], {
    domainScore: (_, __, ___, text) => ({ score: text.includes("药品") ? 0.99 : 0.35, matchedTerms: [] })
  });
  assert.equal(result[0].chunkId, 1);
  assert.equal(result[0].retrievalMethod, "hybrid");
});

test("embedding preprocessing repairs split Chinese while retaining English words", () => {
  assert.equal(embeddingText("实 验室 制 法 以 及 区别"), "实验室制法以及区别");
  assert.ok(searchTerms("linear function").includes("linear"));
  assert.throws(() => validateVectors([[0, 0]], 1, 2));
  assert.throws(() => validateVectors([[1, Infinity]], 1, 2));
  assert.throws(() => validateVectors([[1, 2]], 2, 2));
  assert.throws(() => validateVectors([[1, 2]], 1, 64));
});

const hex = (text) => Buffer.from(text).toString("hex");
const vector = Array.from({ length: 64 }, (_, i) => Number(i === 0));

function fixture({ responses = [], count = 9, snapshot = false } = {}) {
  const sqls = [];
  const children = [];
  let service;
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  const query = async (sql) => {
    sqls.push(sql);
    if (sql.startsWith("SELECT id FROM knowledge_documents WHERE id")) return "3";
    if (sql.startsWith("SELECT id FROM knowledge_documents WHERE status")) return "3";
    if (sql.startsWith("SELECT id, HEX(content)")) return Array.from({ length: count }, (_, i) => `${i + 1}\t${hex("二氧化碳制取试剂")}`).join("\n");
    if (sql.startsWith("SELECT d.id")) return snapshot ? `3\t${hex("化学教材")}\t初中\t化学\t1\t1\t${hex("实验")}\t${hex("二氧化碳制取")}\t${JSON.stringify(vector)}\ttext-embedding-v4\t64` : "";
    if (sql.includes("SET status = 'vectorized'") || sql.includes("SET status = 'failed'")) resolveFinished();
    return "";
  };
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => setImmediate(() => child.emit("close", 1));
    const response = responses[children.length];
    children.push(child);
    let body = "";
    child.stdin.on("data", (data) => { body += data; });
    child.stdin.on("finish", () => setImmediate(() => {
      const payload = JSON.parse(body);
      if (response?.invalidate) service.invalidate();
      if (response?.error) {
        child.stdout.write(JSON.stringify(response));
        child.emit("close", 1);
      } else {
        child.stdout.write(JSON.stringify({ vectors: payload.texts.map(() => vector) }));
        child.emit("close", 0);
      }
    }));
    return child;
  };
  const oldDimensions = process.env.ZXB_EMBEDDING_DIMENSIONS;
  process.env.ZXB_EMBEDDING_DIMENSIONS = "64";
  service = createKnowledgeService({ query, sqlString: (value) => `'${value}'`, spawn, pythonBin: "python", rootDir: ".", projectDir: ".", excerpt: (text) => text.slice(0, 20) });
  if (oldDimensions === undefined) delete process.env.ZXB_EMBEDDING_DIMENSIONS;
  else process.env.ZXB_EMBEDDING_DIMENSIONS = oldDimensions;
  return { service, sqls, children, finished };
}

test("queue coalesces duplicate requests, persists batch progress and commits only a complete generation", async () => {
  const { service, sqls, children, finished } = fixture();
  const [first, second] = await Promise.all([service.enqueue(3), service.enqueue(3)]);
  assert.equal(first.jobId, second.jobId);
  assert.equal(second.queued, false);
  await finished;
  assert.equal(children.length, 2);
  const progress = sqls.filter((sql) => sql.includes("INSERT INTO knowledge_vectors"));
  assert.equal(progress.length, 2);
  assert.ok(progress[0].includes("vector_completed = 8"));
  assert.ok(progress[1].includes("vector_completed = 9"));
  assert.ok(sqls.findIndex((sql) => sql.includes("SET status = 'vectorized'")) > sqls.indexOf(progress[1]));
  assert.ok(sqls[sqls.findIndex((sql) => sql.includes("SET status = 'vectorized'"))].includes("START TRANSACTION"));
  assert.ok(sqls.some((sql) => sql.includes("v.generation <> d.vector_generation")));
});

test("provider authentication failure records failure and preserves the previous active generation", async () => {
  const { service, sqls, children, finished } = fixture({ responses: [{ error: "AuthenticationError", status: 401, retryable: false }] });
  const task = await service.enqueue(3);
  await finished;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(children.length, 1);
  assert.ok(sqls.some((sql) => sql.includes("SET status = 'failed'")));
  assert.ok(!sqls.some((sql) => sql.includes("SET status = 'vectorized'")));
  assert.ok(sqls.some((sql) => sql.includes(`generation = '${task.jobId}'`) && sql.startsWith("DELETE FROM")));
  assert.ok(!sqls.some((sql) => sql.includes("SET vector_generation = NULL")));
});

test("transient failures retry and persist retry counts", async () => {
  const { service, sqls, children, finished } = fixture({ count: 1, responses: [{ error: "RateLimitError", status: 429, retryable: true }] });
  await service.initialize();
  await finished;
  assert.equal(children.length, 2);
  assert.ok(sqls.some((sql) => sql.includes("vector_attempts = vector_attempts + 1")));
});

test("query uses its snapshot even when a vector task invalidates the cache during embedding", async () => {
  const { service } = fixture({ snapshot: true, responses: [{ invalidate: true }] });
  const result = await service.search("制作碳酸气", {});
  assert.equal(result.method, "hybrid");
  assert.equal(result.sources[0].chunkId, 1);
  assert.equal(result.sources[0].text, "二氧化碳制取");
});

test("query failure degrades to keyword retrieval and reports it", async () => {
  const { service } = fixture({ snapshot: true, responses: [{ error: "AuthenticationError", status: 403, retryable: false }] });
  const result = await service.search("二氧化碳制取", {});
  assert.equal(result.method, "keyword");
  assert.ok(result.warning);
  assert.equal(result.sources[0].retrievalMethod, "keyword");
});
