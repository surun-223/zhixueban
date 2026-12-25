const { createHash, randomUUID } = require("node:crypto");
const { gradePractice } = require("./practice-bank");
const { dataset: fixture, corpus } = require("./answer-eval-fixtures");

const groups = ["withoutRag", "withRag"];
const letters = "ABCD";
const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const problem = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const clean = (value, max) => typeof value === "string" && value.trim().length <= max ? value.trim() : "";

function validateAnswerDataset(input) {
  const name = clean(input?.name, 100);
  if (!name || !Array.isArray(input.cases) || input.cases.length < 1 || input.cases.length > 12) {
    throw problem("测试集需要名称及 1 至 12 道客观题。");
  }
  const ids = new Set();
  return { name, cases: input.cases.map((item, index) => {
    const id = clean(item?.id, 40);
    const question = clean(item?.question, 2000);
    const expected = clean(item?.expected, 40).normalize("NFKC").toUpperCase();
    const type = item?.type;
    const stage = clean(item?.stage, 32) || "初中";
    const subject = clean(item?.subject, 32) || "数学";
    const options = type === "choice" && Array.isArray(item.options) ? item.options.map((entry) => clean(entry, 200)) : [];
    const validAnswer = type === "choice" ? options.length === 4 && options.every(Boolean) && new Set(options).size === 4 && /^[A-D]$/.test(expected)
      : type === "number" && gradePractice({ type, answer: "0" }, expected) !== null;
    if (!id || ids.has(id) || !question || !validAnswer) throw problem(`第 ${index + 1} 题的编号、题干、选项或标准答案无效。`);
    ids.add(id);
    return { id, question, stage, subject, type, options, expected };
  }) };
}

function scoreAnswer(item, response, sources, latencyMs) {
  const { answer, explanation } = response;
  const actual = answer.normalize("NFKC").trim().toUpperCase();
  const correct = item.type === "choice" ? actual === item.expected : gradePractice({ type: "number", answer: item.expected }, actual)?.correct === true;
  const ids = new Set(sources.map((source) => source.reference));
  const refs = [...new Set(Array.from(`${answer}\n${explanation}`.matchAll(/\[(S\d{1,6})\]/gi), (m) => m[1].toUpperCase()))];
  return { status: "ok", answer, explanation, correct, latencyMs, sources, citations: refs.map((ref) => ({ ref, valid: ids.has(ref) })) };
}

function summarizeAnswers(cases) {
  const paired = cases.filter(({ results }) => groups.every((key) => results[key].status === "ok"));
  const accuracy = Object.fromEntries(groups.map((key) => {
    const correct = paired.filter(({ results }) => results[key].correct).length;
    return [key, { correct, rate: paired.length ? correct / paired.length : null,
      errors: cases.filter(({ results }) => results[key].status !== "ok").length }];
  }));
  const citations = cases.flatMap(({ results }) => results.withRag.citations || []);
  const supported = citations.filter((entry) => entry.verdict === "supported").length;
  const unsupported = citations.filter((entry) => !entry.valid || entry.verdict === "unsupported").length;
  const reviewed = supported + unsupported;
  const ragOk = cases.filter(({ results }) => results.withRag.status === "ok");
  return { pairedCount: paired.length, accuracy, citation: {
    supported, unsupported, reviewed, total: citations.length, pending: citations.length - reviewed,
    supportRate: reviewed ? supported / reviewed : null,
    answersWithCitations: ragOk.filter(({ results }) => results.withRag.citations.length > 0).length, ragAnswered: ragOk.length
  } };
}

function createAnswerEvaluation({ knowledgeService, generate, model, query, sqlString, parseRows, decodeHex }) {
  let active = null;

  async function run(job, dataset, corpusType) {
    let chunks;
    if (corpusType === "builtin") {
      const vectors = await knowledgeService.embedTextsForEvaluation(corpus.map((item) => item.content));
      chunks = corpus.map((item, index) => ({ ...item, vector: vectors[index] }));
    } else {
      chunks = await knowledgeService.getSnapshot(true);
      if (!chunks.some((item) => item.vector)) throw problem("当前知识库没有可用向量，请先完成文档向量化。", 422);
    }
    const cases = [];
    for (const [index, item] of dataset.cases.entries()) {
      const results = {};
      const question = item.options.length
        ? `${item.question}\n${item.options.map((option, i) => `${letters[i]}. ${option}`).join("\n")}` : item.question;
      let sources;
      try {
        const vector = await knowledgeService.embedForEvaluation(question);
        sources = knowledgeService.rankedSources(chunks, question, vector, { strategy: "hybrid", stage: item.stage, subject: item.subject, topK: 4 })
          .map((source, i) => ({ ...source, reference: `S${i + 1}` }));
      } catch {
        results.withRag = { status: "error", message: "本题混合检索失败。" };
      }
      const order = index % 2 === 0 ? groups : [...groups].reverse();
      for (const key of order) {
        if (results[key]) continue;
        const context = key === "withRag" ? sources : [];
        const start = Date.now();
        try {
          const response = await generate({ model, question, type: item.type, stage: item.stage, subject: item.subject, sources: context });
          results[key] = scoreAnswer(item, response, context, Date.now() - start);
        } catch (err) {
          results[key] = { status: "error", message: err.message };
        }
      }
      cases.push({ ...item, results });
      job.completed += 1;
    }
    const report = {
      id: job.id, datasetName: dataset.name, datasetFingerprint: digest(dataset), corpusType, corpusChunks: chunks.length,
      corpusFingerprint: digest(chunks.map(({ chunkId, generation, title, chunkIndex, pageNumber, content }) => [chunkId, generation, title, chunkIndex, pageNumber, content])),
      model, temperature: 0, embeddingModel: knowledgeService.model, topK: 4, finishedAt: new Date().toISOString(), cases
    };
    await query(`INSERT INTO answer_evaluation_runs (id, owner_id, dataset_name, report)
      VALUES (${sqlString(job.id)}, ${job.owner}, ${sqlString(dataset.name)}, ${sqlString(JSON.stringify(report))});`);
  }

  const publicJob = ({ id, status, total, completed, error }) => ({ id, status, total, completed, error });

  function start(owner, input) {
    if (active?.status === "running") throw problem("已有一轮回答评测在运行。", 409);
    const dataset = validateAnswerDataset(input?.dataset ?? fixture);
    const corpusType = input?.corpus ?? "builtin";
    if (!["builtin", "knowledge"].includes(corpusType)) throw problem("请选择有效的评测资料。");
    const job = { id: randomUUID(), owner, status: "running", completed: 0, total: dataset.cases.length };
    active = job;
    void run(job, dataset, corpusType)
      .then(() => { if (active === job) active = null; })
      .catch((err) => {
        job.status = "failed";
        job.error = err.statusCode && err.statusCode < 500 ? err.message : "运行或保存评测失败，请检查模型、向量服务和数据库。";
        if (!err.statusCode || err.statusCode >= 500) console.error("Answer evaluation failed:", err.name);
      });
    return publicJob(job);
  }

  async function list(owner) {
    const rows = parseRows(await query(`SELECT id, HEX(dataset_name), UNIX_TIMESTAMP(created_at) * 1000 FROM answer_evaluation_runs
      WHERE owner_id = ${owner} ORDER BY created_at DESC, id DESC LIMIT 20;`));
    return { dataset: fixture, active: active?.owner === owner ? publicJob(active) : null,
      runs: rows.map(([id, name, date]) => ({ id, name: decodeHex(name), createdAt: Number(date) })) };
  }

  async function get(owner, id) {
    if (active?.id === id && active.owner === owner) return publicJob(active);
    const [row] = parseRows(await query(`SELECT HEX(report) FROM answer_evaluation_runs WHERE id = ${sqlString(id)} AND owner_id = ${owner};`));
    if (!row) return null;
    const report = JSON.parse(decodeHex(row[0]));
    const reviews = parseRows(await query(`SELECT r.case_index, r.reference_id, r.verdict, HEX(r.note) FROM answer_evaluation_reviews r
      JOIN answer_evaluation_runs e ON e.id = r.run_id WHERE e.id = ${sqlString(id)} AND e.owner_id = ${owner};`));
    for (const [index, ref, verdict, note] of reviews) {
      const entry = report.cases[index]?.results.withRag.citations?.find((item) => item.ref === ref && item.valid);
      if (entry) Object.assign(entry, { verdict, note: decodeHex(note) || "" });
    }
    report.metrics = summarizeAnswers(report.cases);
    return { id, status: "completed", completed: report.cases.length, total: report.cases.length, report };
  }

  async function review(owner, id, input) {
    const job = await get(owner, id);
    if (!job) throw problem("找不到这轮评测。", 404);
    const { caseIndex, ref, verdict } = input || {};
    const note = input?.note ?? "";
    if (!Number.isSafeInteger(caseIndex) || caseIndex < 0 || !["supported", "unsupported"].includes(verdict)
      || typeof note !== "string" || note.trim().length > 500
      || !job.report?.cases[caseIndex]?.results.withRag.citations?.some((item) => item.valid && item.ref === ref)) {
      throw problem("引用编号或审核结论无效。");
    }
    await query(`INSERT INTO answer_evaluation_reviews (run_id, case_index, reference_id, verdict, note)
      SELECT e.id, ${caseIndex}, ${sqlString(ref)}, ${sqlString(verdict)}, ${sqlString(note.trim())}
      FROM answer_evaluation_runs e WHERE e.id = ${sqlString(id)} AND e.owner_id = ${owner}
      ON DUPLICATE KEY UPDATE verdict = ${sqlString(verdict)}, note = ${sqlString(note.trim())};`);
    return get(owner, id);
  }

  return { list, start, get, review };
}

module.exports = { createAnswerEvaluation, validateAnswerDataset, scoreAnswer, summarizeAnswers };
