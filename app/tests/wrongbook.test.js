const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseWrongQuestion, parseWrongReview, createWrongbookService } = require("../wrongbook-service");

const note = { title: "函数", stage: "初中", subject: "数学", question: "求 x", answer: "x = 2", reason: "漏读条件" };

test("manual entries require a question, supported tags and a reason", () => {
  assert.equal(parseWrongQuestion(note).question, "求 x");
  for (const input of [null, { ...note, qaRecordId: "invalid" }, { ...note, question: " " }, { ...note, reason: "" }, { ...note, stage: "invalid" }]) {
    assert.ok(parseWrongQuestion(input).error);
  }
  assert.equal(parseWrongQuestion({ qaRecordId: 5, title: note.title, reason: note.reason }).qaRecordId, 5);
});

test("review uses a fixed delay or clears the schedule, and requires an integer version", () => {
  assert.deepEqual(parseWrongReview({ outcome: "retry", version: 0 }), { nextReviewSql: "NOW() + INTERVAL 24 HOUR", version: 0 });
  assert.equal(parseWrongReview({ outcome: "mastered", version: 1 }).nextReviewSql, "NULL");
  assert.equal(parseWrongReview({ outcome: "retry", version: "1" }), null);
  assert.equal(parseWrongReview({ outcome: "unknown", version: 0 }), null);
});

test("linked creation snapshots only an owned completed answer and never overwrites a duplicate", async () => {
  const calls = [];
  const service = createWrongbookService({ query: async (sql) => { calls.push(sql); return "0\t0"; }, sqlString: JSON.stringify, parseRows: (value) => [value.split("\t")] });
  assert.equal(await service.add(22, parseWrongQuestion({ ...note, qaRecordId: 15 })), null);
  assert.match(calls[0], /q\.id = 15 AND q\.user_id = 22 AND q\.answer_status = 'completed'/);
  assert.match(calls[0], /q\.question_text, q\.answer_text, q\.id, q\.image_attached/);
  assert.match(calls[0], /ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID\(wrong_questions\.id\)/);
});
