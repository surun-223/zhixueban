const path = require("node:path");
const crypto = require("node:crypto");

function normalizeText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/[^\p{L}\p{N}]/gu, "");
}

function searchTerms(value) {
  const segments = embeddingText(value).toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) || [];
  const terms = new Set();
  const stop = new Set(["什么", "怎么", "如何", "请问", "可以", "以及", "它们", "这个", "一下", "帮我", "为什么"]);
  for (const segment of segments) {
    if (/^[a-z0-9]+$/.test(segment)) terms.add(segment);
    else for (let i = 0; i < segment.length - 1; i++) {
      const term = segment.slice(i, i + 2);
      if (!stop.has(term)) terms.add(term);
    }
  }
  return [...terms].slice(0, 256);
}

function embeddingText(value) {
  return String(value || "").normalize("NFKC").replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, "").replace(/\s+/g, " ").trim();
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || !left.length) return null;
  let dot = 0;
  let normLeft = 0;
  let normRight = 0;
  for (let i = 0; i < left.length; i++) {
    if (!Number.isFinite(left[i]) || !Number.isFinite(right[i])) return null;
    dot += left[i] * right[i];
    normLeft += left[i] ** 2;
    normRight += right[i] ** 2;
  }
  return normLeft && normRight ? dot / Math.sqrt(normLeft * normRight) : null;
}

function rankChunks(chunks, question, questionVector, { stage, subject, domainScore, topK = 4, threshold = 0.4, strategy = "hybrid" } = {}) {
  const terms = strategy === "vector" ? [] : searchTerms(question);
  const texts = strategy === "vector" ? [] : chunks.map((chunk) => normalizeText(`${chunk.chunkTitle}\n${chunk.content}`));
  const frequencies = terms.map((term) => texts.reduce((count, text) => count + Number(text.includes(term)), 0));
  const idfs = frequencies.map((count) => Math.log(1 + (chunks.length - count + 0.5) / (count + 0.5)));
  const totalWeight = idfs.reduce((sum, value) => sum + value, 0) || 1;
  const scored = chunks.map((chunk, index) => {
    const matchedTerms = terms.filter((term) => texts[index].includes(term));
    const lexical = terms.reduce((sum, term, i) => sum + (texts[index].includes(term) ? idfs[i] : 0), 0) / totalWeight;
    const domain = strategy === "vector" ? null : domainScore?.(question, { stage: chunk.stage === stage, subject: chunk.subject === subject }, chunk.chunkTitle, chunk.content);
    const keywordScore = Math.max(lexical * 0.85, domain ? domain.score * 0.85 : 0);
    const vectorScore = strategy === "keyword" ? null : cosineSimilarity(questionVector, chunk.vector);
    return { ...chunk, keywordScore, vectorScore, matchedTerms: domain?.matchedTerms || matchedTerms.slice(0, 10) };
  });
  const keywordRank = new Map(scored.filter((item) => item.keywordScore >= 0.16).sort((a, b) => b.keywordScore - a.keywordScore).map((item, i) => [item.chunkId, i + 1]));
  const vectorRank = new Map(scored.filter((item) => item.vectorScore !== null && item.vectorScore >= threshold).sort((a, b) => b.vectorScore - a.vectorScore).map((item, i) => [item.chunkId, i + 1]));
  const seen = new Set();
  return scored.filter((item) => keywordRank.has(item.chunkId) || vectorRank.has(item.chunkId))
    .map((item) => {
      const k = keywordRank.get(item.chunkId);
      const v = vectorRank.get(item.chunkId);
      const fused = (k ? 0.4 * item.keywordScore / (60 + k) : 0) + (v ? 0.6 * item.vectorScore / (60 + v) : 0);
      const labelBonus = (stage && item.stage === stage ? 0.03 : 0) + (subject && item.subject === subject ? 0.02 : 0);
      return { ...item, rank: fused * (1 + labelBonus), retrievalMethod: k && v ? "hybrid" : v ? "semantic" : "keyword" };
    })
    .sort((a, b) => b.rank - a.rank || a.chunkIndex - b.chunkIndex)
    .filter((item) => {
      const key = normalizeText(item.content);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, Math.max(1, Math.min(8, Number(topK) || 4)));
}

function validateVectors(vectors, count, dimensions) {
  if (!Array.isArray(vectors) || vectors.length !== count || vectors.some((vector) =>
    !Array.isArray(vector) || vector.length !== dimensions || vector.some((value) => !Number.isFinite(value)) || !vector.some((value) => value !== 0))) {
    throw new Error("Embedding 返回数量或维度不正确。");
  }
  return vectors;
}

function embeddingErrorMessage(result) {
  if (result.status === 401 || result.status === 403) return "向量模型鉴权失败，请检查 API Key 和权限。";
  if (result.status === 404) return "向量模型不存在，请检查模型名称。";
  if (result.status === 429) return "向量模型限流或额度不足，请稍后重试。";
  return "向量生成失败，请检查模型配置、网络权限和服务日志后重试。";
}

function createKnowledgeService({ query, sqlString, spawn, pythonBin, projectDir, rootDir, domainScore, excerpt }) {
  const model = process.env.ZXB_EMBEDDING_MODEL || "text-embedding-v4";
  const dimensions = Number(process.env.ZXB_EMBEDDING_DIMENSIONS || 1024);
  if (!Number.isInteger(dimensions) || dimensions < 64 || dimensions > 4096) throw new Error("Invalid embedding dimensions");
  const configuredThreshold = Number(process.env.ZXB_VECTOR_THRESHOLD ?? 0.4);
  const threshold = Number.isFinite(configuredThreshold) && configuredThreshold >= 0 && configuredThreshold <= 1 ? configuredThreshold : 0.4;
  const jobs = new Map();
  const queue = [];
  const cache = new Map();
  let working = false;
  let searchSnapshot = null;
  const rows = (output) => output ? output.trimEnd().split(/\r?\n/).map((line) => line.split("\t")) : [];
  const decode = (value) => Buffer.from(value || "", "hex").toString("utf8");
  const invalidate = () => { searchSnapshot = null; };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function embedOnce(texts, job) {
    return new Promise((resolve, reject) => {
      const child = spawn(pythonBin, [path.join(rootDir, "embedding_bridge.py")], {
        cwd: rootDir,
        windowsHide: true,
        env: { ...process.env, ZXB_AGENT_PROJECT_DIR: projectDir, PYTHONIOENCODING: "utf-8" }
      });
      if (job) job.child = child;
      let output = "";
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (job?.child === child) job.child = null;
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(Object.assign(new Error("向量模型请求超时。"), { retryable: true }));
      }, 45000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { output += chunk; });
      // Import errors are logged as type names below; SDK errors are sanitized by the bridge.
      child.stderr.on("data", () => {});
      child.stdin.on("error", () => {});
      child.on("error", () => finish(new Error("向量服务启动失败，请检查 Python 环境。")));
      child.on("close", (code) => {
        try {
          if (job?.cancelled) throw new Error("任务已取消。");
          let result;
          try { result = JSON.parse(output); } catch { throw new Error("向量服务响应异常，请检查 Python 依赖与服务日志。"); }
          if (code !== 0 || result.error) {
            console.error("Embedding provider failure:", result.error || "PROTOCOL_ERROR", result.status || "");
            throw Object.assign(new Error(embeddingErrorMessage(result)), { retryable: result.retryable === true });
          }
          finish(null, validateVectors(result.vectors, texts.length, dimensions));
        } catch (error) { finish(error); }
      });
      child.stdin.end(JSON.stringify({ texts, model, dimensions }));
    });
  }

  async function embed(texts, job) {
    for (let attempt = 0; ; attempt++) {
      if (job?.cancelled) throw new Error("任务已取消。");
      try { return await embedOnce(texts, job); } catch (error) {
        if (!error.retryable || attempt >= (job ? 2 : 1) || job?.cancelled) throw error;
        if (job) await query(`UPDATE knowledge_documents SET vector_attempts = vector_attempts + 1 WHERE id = ${job.id} AND vector_job_id = ${sqlString(job.generation)};`);
        await wait(800 * 2 ** attempt);
      }
    }
  }

  async function vectorize(job) {
    const chunks = rows(await query(`SELECT id, HEX(content) FROM knowledge_chunks WHERE document_id = ${job.id} ORDER BY chunk_index;`));
    if (!chunks.length) throw new Error("文档没有可用文本块。");
    await query(`DELETE v FROM knowledge_vectors v INNER JOIN knowledge_documents d ON d.id = v.document_id WHERE d.id = ${job.id} AND (d.vector_generation IS NULL OR v.generation <> d.vector_generation);`);
    await query(`UPDATE knowledge_documents SET status = 'vectorizing', vector_completed = 0, error_message = NULL WHERE id = ${job.id} AND vector_job_id = ${sqlString(job.generation)};`);
    for (let start = 0; start < chunks.length; start += 8) {
      if (job.cancelled) return;
      const batch = chunks.slice(start, start + 8);
      const vectors = await embed(batch.map((row) => embeddingText(decode(row[1]))), job);
      if (job.cancelled) return;
      const values = batch.map((row, i) => `(${Number(row[0])}, ${job.id}, ${sqlString(job.generation)}, ${sqlString(model)}, ${dimensions}, ${sqlString(JSON.stringify(vectors[i]))})`);
      await query(`START TRANSACTION; INSERT INTO knowledge_vectors (chunk_id, document_id, generation, model, dimensions, embedding) VALUES ${values.join(",")}; UPDATE knowledge_documents SET vector_completed = ${start + batch.length} WHERE id = ${job.id} AND vector_job_id = ${sqlString(job.generation)}; COMMIT;`);
    }
    if (job.cancelled) return;
    await query(`START TRANSACTION; UPDATE knowledge_documents SET status = 'vectorized', vector_generation = ${sqlString(job.generation)}, vector_model = ${sqlString(model)}, vector_dimensions = ${dimensions}, error_message = NULL WHERE id = ${job.id} AND vector_job_id = ${sqlString(job.generation)}; DELETE FROM knowledge_vectors WHERE document_id = ${job.id} AND generation <> ${sqlString(job.generation)}; COMMIT;`);
    invalidate();
    console.log(`文档 ${job.id} 向量化完成：${chunks.length} 个分块，${model} / ${dimensions} 维。`);
  }

  async function drain() {
    if (working) return;
    working = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        if (!job.cancelled) {
          try { await vectorize(job); } catch (error) {
            if (!job.cancelled) {
              console.error(`文档 ${job.id} 向量化失败:`, error.message);
              await query(`UPDATE knowledge_documents SET status = 'failed', error_message = ${sqlString(error.message.slice(0, 500))} WHERE id = ${job.id} AND vector_job_id = ${sqlString(job.generation)};`).catch((dbError) => console.error("保存向量任务状态失败:", dbError.message));
            }
            await query(`DELETE FROM knowledge_vectors WHERE document_id = ${job.id} AND generation = ${sqlString(job.generation)};`).catch(() => {});
          }
        }
        jobs.delete(job.id);
      }
    } finally { working = false; }
  }

  async function enqueue(id) {
    id = Number(id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("文档编号无效。");
    if (jobs.has(id)) return { queued: false, jobId: jobs.get(id).generation };
    const job = { id, generation: crypto.randomUUID(), cancelled: false, child: null };
    jobs.set(id, job);
    try {
      const exists = await query(`SELECT id FROM knowledge_documents WHERE id = ${id};`);
      if (!exists) throw Object.assign(new Error("文档不存在。"), { statusCode: 404 });
      await query(`UPDATE knowledge_documents SET status = 'pending_vector', vector_job_id = ${sqlString(job.generation)}, vector_completed = 0, vector_attempts = 0, error_message = NULL WHERE id = ${id};`);
      if (!job.cancelled) queue.push(job);
      else jobs.delete(id);
      void drain();
      return { queued: true, jobId: job.generation };
    } catch (error) { jobs.delete(id); throw error; }
  }

  function cancel(id) {
    const job = jobs.get(Number(id));
    if (job) { job.cancelled = true; job.child?.kill(); }
    invalidate();
  }

  async function initialize() {
    const pending = rows(await query("SELECT id FROM knowledge_documents WHERE status IN ('pending_vector', 'vectorizing') ORDER BY id;"));
    for (const [id] of pending) await enqueue(id);
    console.log(`向量服务已启动，模型 ${model}，恢复 ${pending.length} 份待处理文档。`);
  }

  async function getSnapshot(fresh = false) {
    if (fresh || !searchSnapshot || searchSnapshot.expiresAt < Date.now()) {
      const result = rows(await query(`SELECT d.id, HEX(d.name), d.stage, d.subject, c.id, c.chunk_index, HEX(c.title), HEX(c.content), COALESCE(CAST(v.embedding AS CHAR), ''), COALESCE(v.model, ''), COALESCE(v.dimensions, 0), COALESCE(d.vector_generation, ''), c.page_number, d.file_type FROM knowledge_documents d INNER JOIN knowledge_chunks c ON c.document_id = d.id LEFT JOIN knowledge_vectors v ON v.chunk_id = c.id AND v.generation = d.vector_generation ORDER BY d.id, c.chunk_index;`));
      searchSnapshot = {
        expiresAt: Date.now() + 3000,
        chunks: result.map((row) => {
          let vector = null;
          try { if (row[9] === model && Number(row[10]) === dimensions) [vector] = validateVectors([JSON.parse(row[8])], 1, dimensions); } catch { /* Ignore damaged or incompatible vectors. */ }
          return { documentId: Number(row[0]), title: decode(row[1]), stage: row[2], subject: row[3], chunkId: Number(row[4]), chunkIndex: Number(row[5]), chunkTitle: decode(row[6]), content: decode(row[7]), vector, generation: row[11], pageNumber: Number(row[12]) || null, fileType: row[13] || null };
        })
      };
    }
    return searchSnapshot.chunks;
  }

  function rankedSources(chunks, question, questionVector, filters) {
    return rankChunks(chunks, question, questionVector, { ...filters, domainScore, threshold }).map((item) => ({
      title: item.title, chunk: item.chunkTitle, text: item.content,
      excerpt: excerpt(item.content, searchTerms(question)),
      score: Number((item.vectorScore ?? item.keywordScore).toFixed(4)),
      keywordScore: Number(item.keywordScore.toFixed(4)),
      vectorScore: item.vectorScore === null ? null : Number(item.vectorScore.toFixed(4)),
      retrievalMethod: item.retrievalMethod, matchedTerms: item.matchedTerms,
      documentId: item.documentId, chunkId: item.chunkId, chunkIndex: item.chunkIndex,
      pageNumber: item.pageNumber ?? null, fileType: item.fileType ?? null,
      stage: item.stage, subject: item.subject
    }));
  }

  async function search(question, filters) {
    const chunks = await getSnapshot();
    let questionVector = null;
    let warning = null;
    if (chunks.some((chunk) => chunk.vector)) {
      const input = embeddingText(question).slice(0, 8000);
      const key = input;
      const cached = cache.get(key);
      if (cached && cached.expiresAt > Date.now()) questionVector = cached.vector;
      else try {
        [questionVector] = await embed([input]);
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(key, { vector: questionVector, expiresAt: Date.now() + 300000 });
      } catch { warning = "语义检索暂时不可用，本次已使用关键词检索。"; }
    } else warning = "知识库尚无可用向量，本次使用关键词检索。";
    const sources = rankedSources(chunks, question, questionVector, filters);
    return { sources, warning, method: questionVector ? "hybrid" : "keyword" };
  }

  return {
    initialize, enqueue, cancel, search, invalidate, model, dimensions, threshold, getSnapshot, rankedSources,
    embedTextsForEvaluation: (texts) => embedOnce(texts),
    async embedForEvaluation(question) {
      const [vector] = await embedOnce([embeddingText(question).slice(0, 8000)]);
      return vector;
    }
  };
}

module.exports = { createKnowledgeService, cosineSimilarity, rankChunks, validateVectors, searchTerms, embeddingText };
