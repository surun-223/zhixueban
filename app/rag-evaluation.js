const { createHash, randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const strategies = ["keyword", "vector", "hybrid"];
const categories = ["literal", "paraphrase", "image", "unanswerable"];
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const elapsed = (start) => Math.round((performance.now() - start) * 100) / 100;
const labelKey = (documentName, chunkIndex) => JSON.stringify([documentName, chunkIndex]);
const normalizeAnchor = (text) => text.normalize("NFKC").replace(/\s+/gu, "");
const inputError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function validateDataset(input) {
  if (!Array.isArray(input?.cases) || input.cases.length < 1 || input.cases.length > 40) throw inputError("测试集需要包含 1 至 40 道题。");
  const str = (value, limit) => typeof value === "string" && value.trim().length <= limit ? value.trim() : "";
  const name = str(input.name, 100);
  if (!name) throw inputError("请提供不超过 100 字的测试集名称。");
  const ids = new Set();
  const cases = input.cases.map((item, index) => {
    const id = str(item?.id, 40);
    const question = str(item?.question, 4000);
    const category = item?.category;
    if (!id || ids.has(id) || !question || !categories.includes(category)) throw inputError(`第 ${index + 1} 题编号重复或题干、类别不正确。`);
    ids.add(id);
    if (!Array.isArray(item.expected) || item.expected.length > 20 || (item.expected.length === 0) !== (category === "unanswerable")) {
      throw inputError(`题目 ${id} 的标准分块无效：仅未收录题可以留空。`);
    }
    const sourceKeys = new Set();
    const expected = item.expected.map((entry) => {
      const documentName = str(entry?.documentName ?? input.defaultDocument, 255);
      const chunkIndex = entry?.chunkIndex;
      const key = labelKey(documentName, chunkIndex);
      if (!documentName || !Number.isSafeInteger(chunkIndex) || chunkIndex < 1 || sourceKeys.has(key)) throw inputError(`题目 ${id} 的标准分块编号不正确或重复。`);
      sourceKeys.add(key);
      return { documentName, chunkIndex, anchor: str(entry.anchor, 200) };
    });
    return { id, question, category, stage: str(item.stage, 32), subject: str(item.subject, 32), expected };
  });
  return { name, cases };
}

function resolveLabels(dataset, chunks) {
  const catalog = new Map();
  for (const chunk of chunks) {
    const key = labelKey(chunk.title, chunk.chunkIndex);
    const candidates = catalog.get(key) || [];
    candidates.push(chunk);
    catalog.set(key, candidates);
  }
  return dataset.cases.map((item) => {
    const expected = item.expected.map((entry) => {
      const candidates = catalog.get(labelKey(entry.documentName, entry.chunkIndex)) || [];
      if (candidates.length !== 1 || (entry.anchor && !normalizeAnchor(candidates[0].content).includes(normalizeAnchor(entry.anchor)))) {
        throw inputError(`题目 ${item.id} 的标注无法核验：${entry.documentName} / 第 ${entry.chunkIndex} 块。请检查文档、重名或锚点。`, 422);
      }
      return { ...entry, chunkId: candidates[0].chunkId };
    });
    return { ...item, expected };
  });
}

function scoreSources(sources, expected) {
  if (!expected.length) return { falseRecall: sources.length > 0, firstRank: null, recall: null };
  const labels = new Set(expected.map((item) => item.chunkId));
  const first = sources.findIndex((item) => labels.has(item.chunkId));
  const found = new Set(sources.filter((item) => labels.has(item.chunkId)).map((item) => item.chunkId));
  return { firstRank: first < 0 ? null : first + 1, recall: found.size / labels.size, falseRecall: null };
}

function summarize(cases) {
  const comparable = cases.filter((item) => strategies.every((key) => item.results[key].status === "ok"));
  const average = (arr) => arr.length ? arr.reduce((sum, n) => sum + n, 0) / arr.length : null;
  return Object.fromEntries(strategies.map((key) => {
    const positive = comparable.filter((item) => item.expected.length).map((item) => item.results[key]);
    const negative = comparable.filter((item) => !item.expected.length).map((item) => item.results[key]);
    return [key, {
      hitRate: average(positive.map((item) => Number(item.firstRank !== null))), recall: average(positive.map((item) => item.recall)),
      mrr: average(positive.map((item) => item.firstRank ? 1 / item.firstRank : 0)), falseRecallRate: average(negative.map((item) => Number(item.falseRecall))),
      meanLatencyMs: average(comparable.map((item) => item.results[key].latencyMs)), positiveCount: positive.length, negativeCount: negative.length,
      comparableCount: comparable.length, errorCount: cases.filter((item) => item.results[key].status !== "ok").length
    }];
  }));
}

function createRagEvaluation(knowledgeService, baseline) {
  const jobs = new Map();
  let running = false;

  async function execute(job, dataset, chunks, labeled) {
    const cases = [];
    for (const item of labeled) {
      const { question, stage, subject, expected } = item;
      const results = {};
      const rank = (strategy, vector, embeddingMs = 0) => {
        const start = performance.now();
        const raw = knowledgeService.rankedSources(chunks, question, vector, { strategy, stage, subject, topK: job.topK });
        const sources = raw.map(({ title, chunkId, chunkIndex, excerpt, keywordScore, vectorScore }) => ({ title, chunkId, chunkIndex, excerpt, keywordScore, vectorScore }));
        const rankMs = elapsed(start);
        return { status: "ok", rankMs, embeddingMs, latencyMs: rankMs + embeddingMs, sources, ...scoreSources(sources, expected) };
      };
      results.keyword = rank("keyword", null);
      const start = performance.now();
      try {
        const vector = await knowledgeService.embedForEvaluation(question);
        const embeddingMs = elapsed(start);
        results.vector = rank("vector", vector, embeddingMs);
        results.hybrid = rank("hybrid", vector, embeddingMs);
      } catch {
        const error = { status: "error", message: "本题向量检索未完成，已排除出三组共同样本。" };
        results.vector = error;
        results.hybrid = error;
      }
      cases.push({ ...item, results });
      job.completed = cases.length;
    }
    job.report = {
      ...job.metadata, dataset, topK: job.topK, cases, metrics: summarize(cases),
      byCategory: Object.fromEntries(categories.map((category) => [category, summarize(cases.filter((item) => item.category === category))])), finishedAt: new Date().toISOString()
    };
    job.status = "completed";
  }

  async function start(owner, body) {
    if (running) throw inputError("已有一轮评测正在运行，请稍后重试。", 409);
    const topK = body?.topK ?? 5;
    if (!Number.isInteger(topK) || topK < 1 || topK > 8) throw inputError("Top K 须为 1 至 8 的整数。");
    const dataset = validateDataset(body?.dataset ?? baseline);
    running = true;
    try {
      const chunks = await knowledgeService.getSnapshot(true);
      if (!chunks.length || chunks.some((item) => !item.vector)) throw inputError("请先为知识库的所有文档完成向量化，再运行对照评测。", 422);
      const labeled = resolveLabels(dataset, chunks);
      const job = {
        id: randomUUID(), owner, topK, status: "running", completed: 0, total: labeled.length,
        metadata: { datasetHash: digest(dataset), corpusHash: digest(chunks.map(({ vector, ...info }) => info)), corpusChunks: chunks.length,
          embeddingModel: knowledgeService.model, dimensions: knowledgeService.dimensions, vectorThreshold: knowledgeService.threshold,
          startedAt: new Date().toISOString(), protocol: "zx-rag-ablation-v1" }
      };
      if (jobs.size >= 8) jobs.delete(jobs.keys().next().value);
      jobs.set(job.id, job);
      void execute(job, dataset, chunks, labeled).catch((error) => {
        console.error("RAG evaluation failed:", error.message);
        job.status = "failed";
        job.error = "评测执行失败，请查看服务日志后重试。";
      }).finally(() => { running = false; });
      return { id: job.id, total: job.total };
    } catch (error) {
      running = false;
      throw error;
    }
  }

  function get(owner, id) {
    const job = jobs.get(id);
    if (!job || job.owner !== owner) return null;
    const { status, completed, total, report, error } = job;
    return { status, completed, total, report, error };
  }

  return { start, get, baseline: validateDataset(baseline) };
}

module.exports = { createRagEvaluation, validateDataset, resolveLabels, scoreSources, summarize };
