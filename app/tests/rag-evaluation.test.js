const test = require("node:test");
const assert = require("node:assert/strict");
const { rankChunks } = require("../knowledge-service");
const { validateDataset, resolveLabels, scoreSources, summarize, createRagEvaluation } = require("../rag-evaluation");

const chunks = [
  { chunkId: 9, chunkIndex: 1, chunkTitle: "教材分块", title: "教材.pdf", content: "食盐 溶 解度", vector: [1, 0] },
  { chunkId: 10, chunkIndex: 2, chunkTitle: "教材分块", title: "教材.pdf", content: "无关字词", vector: [0, 1] }
];
const positive = { id: "A", category: "literal", question: "食盐溶解度", expected: [{ chunkIndex: 1, anchor: "食盐溶解度" }] };
const negative = { id: "B", category: "unanswerable", question: "知识库外", expected: [] };
const baseline = { name: "测试集", defaultDocument: "教材.pdf", cases: [positive, negative] };

test("strategies use only their permitted signals", () => {
  assert.deepEqual(rankChunks(chunks, positive.question, [0, 1], { strategy: "keyword" }).map((item) => item.chunkId), [9]);
  assert.deepEqual(rankChunks(chunks, positive.question, [0, 1], { strategy: "vector", domainScore: () => { throw Error("keyword rank must not run"); } }).map((item) => item.chunkId), [10]);
  assert.deepEqual(new Set(rankChunks(chunks, positive.question, [0, 1]).map((item) => item.chunkId)), new Set([9, 10]));
});

test("only unanswerable labels may be empty and duplicate IDs and stale anchors are rejected", () => {
  assert.throws(() => validateDataset({ ...baseline, cases: [positive, positive] }), { statusCode: 400 });
  assert.throws(() => validateDataset({ ...baseline, cases: [{ ...positive, expected: [] }] }), { statusCode: 400 });
  assert.throws(() => validateDataset({ ...baseline, cases: [{ ...negative, expected: positive.expected }] }), { statusCode: 400 });
  const normalized = validateDataset(baseline);
  assert.equal(resolveLabels(normalized, chunks)[0].expected[0].chunkId, 9);
  assert.throws(() => resolveLabels(normalized, [chunks[1]]), { statusCode: 422 });
  assert.throws(() => resolveLabels(normalized, [chunks[0], { ...chunks[0], chunkId: 123 }]), { statusCode: 422 });
  assert.throws(() => resolveLabels(normalized, [{ ...chunks[0], content: "与原标注不同" }]), { statusCode: 422 });
});

test("scores distinguish any hit from recall, and negative and failed cases are accounted for separately", () => {
  const expected = [{ chunkId: 1 }, { chunkId: 2 }];
  const hit = { status: "ok", latencyMs: 10, ...scoreSources([{ chunkId: 3 }, { chunkId: 2 }, { chunkId: 2 }], expected) };
  const miss = { status: "ok", latencyMs: 20, ...scoreSources([], expected) };
  const reject = { status: "ok", latencyMs: 5, ...scoreSources([], []) };
  const falseRecall = { status: "ok", latencyMs: 5, ...scoreSources([{ chunkId: 3 }], []) };
  const error = { status: "error" };
  const scored = summarize([
    { expected, results: { keyword: hit, vector: miss, hybrid: hit } },
    { expected: [], results: { keyword: falseRecall, vector: reject, hybrid: reject } },
    { expected, results: { keyword: miss, vector: error, hybrid: error } }
  ]);
  assert.equal(scored.keyword.hitRate, 1);
  assert.equal(scored.keyword.recall, 0.5);
  assert.equal(scored.keyword.mrr, 0.5);
  assert.equal(scored.keyword.falseRecallRate, 1);
  assert.equal(scored.vector.falseRecallRate, 0);
  assert.equal(scored.vector.meanLatencyMs, 12.5);
  assert.equal(scored.vector.errorCount, 1);
  assert.equal(scored.vector.comparableCount, 2);
  assert.equal(summarize([]).hybrid.hitRate, null);
});

test("jobs use one snapshot and vector per case, expose progress only to owner and never score embedding failures as misses", async () => {
  const seen = [];
  const evalService = createRagEvaluation({
    model: "fake", dimensions: 2, threshold: 0.4,
    getSnapshot: async (fresh) => { seen.push(["snapshot", fresh]); return chunks; },
    async embedForEvaluation(question) {
      seen.push(["embed", question]);
      if (question === negative.question) throw Error("provider offline");
      return [1, 0];
    },
    rankedSources(corpus, question, vector, options) {
      assert.equal(corpus, chunks);
      return rankChunks(corpus, question, vector, options);
    }
  }, baseline);
  const { id, total } = await evalService.start(4, { topK: 5 });
  assert.equal(total, 2);
  assert.equal(evalService.get(7, id), null);
  await new Promise((resolve) => setImmediate(resolve));
  const job = evalService.get(4, id);
  assert.equal(job.status, "completed");
  assert.equal(job.completed, 2);
  assert.equal(job.report.cases[1].results.vector.status, "error");
  assert.equal(job.report.metrics.hybrid.falseRecallRate, null);
  assert.equal(job.report.metrics.hybrid.comparableCount, 1);
  assert.match(job.report.corpusHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(seen, [["snapshot", true], ["embed", positive.question], ["embed", negative.question]]);
});
