const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createPracticeService } = require("../practice-service");

// 构造一个填空题 attempt 行：correct=null 表示未作答
function attemptRow({ id = 7, answer = "2/5", correct = "\\N", answered = "\\N", version = 0 } = {}) {
  const snapshot = JSON.stringify({ type: "number", stem: "求值", answer, explanation: "解析" });
  const hex = (s) => Buffer.from(s, "utf8").toString("hex").toUpperCase();
  return [String(id), hex(snapshot), correct === "\\N" ? "\\N" : hex(String(correct)), correct, answered, String(version)];
}

function makeService({ correct = "0", answered = "\\N" } = {}) {
  const calls = [];
  const service = createPracticeService({
    query: async (sql) => { calls.push(sql); return ""; },
    sqlString: (v) => `'${String(v)}'`,
    parseRows: (v) => (Array.isArray(v) ? v : [v]),
    decodeHex: (v) => (v === "\\N" ? null : Buffer.from(String(v), "hex").toString("utf8")),
    wrongbook: { detail: async () => ({ id: 3, reviewCount: 1, nextReviewAt: null }) }
  });
  return { service, calls };
}

// 通过替换 readAttempts 依赖较麻烦；这里直接验证生成的 SQL 排期分支
// 用一个可控 parseRows：第一次(readAttempts未答)给填空题，第二次(读回已答)给已答
function makeSqlCapturingService({ gradeCorrect, verifyMastery, timedOut }) {
  let readCount = 0;
  let updateSql = "";
  const base = attemptRow({ answer: gradeCorrect ? "2/5" : "2/5" });
  const service = createPracticeService({
    query: async (sql) => {
      if (sql.startsWith("UPDATE practice_attempts")) { updateSql = sql; return "1"; }
      return "";
    },
    sqlString: (v) => `'${String(v)}'`,
    parseRows: () => {
      readCount += 1;
      if (readCount === 1) return [base];
      // 第二次读取：模拟已提交（answered 有值，is_correct 反映判定）
      const answeredMs = String(Date.now());
      return [[
        "7", base[1], "\\N", timedOut || !gradeCorrect ? "0" : "1", answeredMs, "0"
      ]];
    },
    decodeHex: (v) => (v === "\\N" ? null : Buffer.from(String(v), "hex").toString("utf8")),
    wrongbook: { detail: async () => ({ id: 3, reviewCount: 1, nextReviewAt: gradeCorrect && verifyMastery ? null : Date.now() }) }
  });
  return { service, getSql: () => updateSql };
}

test("掌握验证答对：next_review_at 置 NULL（真正掌握）", async () => {
  const { service, getSql } = makeSqlCapturingService({ gradeCorrect: true, verifyMastery: true, timedOut: false });
  const result = await service.submit(1, 3, 7, "0.4", { verifyMastery: true });
  assert.match(getSql(), /w\.next_review_at = NULL/);
  assert.equal(result.verifyMastery, true);
  assert.equal(result.attempt.correct, true);
});

test("掌握验证答错：next_review_at 退回 24 小时（未掌握）", async () => {
  const { service, getSql } = makeSqlCapturingService({ gradeCorrect: false, verifyMastery: true, timedOut: false });
  await service.submit(1, 3, 7, "9", { verifyMastery: true });
  assert.match(getSql(), /w\.next_review_at = NOW\(\) \+ INTERVAL 24 HOUR/);
});

test("掌握验证超时：强制判错并退回 24 小时", async () => {
  const { service, getSql } = makeSqlCapturingService({ gradeCorrect: false, verifyMastery: true, timedOut: true });
  const result = await service.submit(1, 3, 7, "", { verifyMastery: true, timedOut: true });
  assert.match(getSql(), /w\.next_review_at = NOW\(\) \+ INTERVAL 24 HOUR/);
  assert.equal(result.timedOut, true);
  assert.equal(result.attempt.correct, false);
});

test("普通练习答对：沿用 72 小时排期，不受验证逻辑影响", async () => {
  const { service, getSql } = makeSqlCapturingService({ gradeCorrect: true, verifyMastery: false, timedOut: false });
  await service.submit(1, 3, 7, "0.4");
  assert.match(getSql(), /w\.next_review_at = NOW\(\) \+ INTERVAL 72 HOUR/);
});
