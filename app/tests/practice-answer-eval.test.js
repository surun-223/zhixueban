const assert = require("node:assert/strict");
const { test } = require("node:test");
const { topics, findPracticeTopic, makePractice, gradePractice } = require("../practice-bank");
const { validateAnswerDataset, scoreAnswer, summarizeAnswers } = require("../answer-evaluation");
const { dataset } = require("../answer-eval-fixtures");

test("a fraction, decimal and full-width input are judged by exact numeric equivalence", () => {
  const prompt = { type: "number", answer: "2/5" };
  for (const answer of ["0.4", "4/10", "２／５", "-2/-5", ".40"]) {
    assert.equal(gradePractice(prompt, answer)?.correct, true);
  }
  assert.equal(gradePractice(prompt, "0.40000001").correct, false);
  assert.equal(gradePractice(prompt, "2/0"), null);
});

test("probability template still generates four unique options when red and white counts are equal", () => {
  const topic = topics.find(({ id }) => id === "probability");
  const values = [3, 3, 1];
  const prompt = makePractice(topic, 0, () => values.shift());
  assert.equal(prompt.options.length, 4);
  assert.equal(new Set(prompt.options).size, 4);
  assert.equal(prompt.options[1], "3/6");
  assert.equal(gradePractice(prompt, "1").correct, true);
  assert.equal(findPracticeTopic({ question: "解一元一次方程", knowledgePoint: "一次函数" }), "linear-equation");
});

test("benchmark validation rejects invalid exact answers and excludes unpaired failures from accuracy", () => {
  const { cases } = validateAnswerDataset(dataset);
  assert.throws(() => validateAnswerDataset({ name: "bad", cases: [{ id: "one", question: "?", type: "number", expected: "1/0" }] }));
  const noContext = scoreAnswer(cases[0], { answer: "A", explanation: "" }, [], 3);
  const context = scoreAnswer(cases[0], { answer: "Ｂ", explanation: "证据 [S1] [S1] [S2] [S9]" },
    [{ reference: "S1" }, { reference: "S2" }], 3);
  assert.deepEqual(context.citations.map(({ ref }) => ref), ["S1", "S2", "S9"]);
  context.citations[0].verdict = "supported";
  const metrics = summarizeAnswers([
    { results: { withoutRag: noContext, withRag: context } },
    { results: { withoutRag: { status: "error" }, withRag: context } }
  ]);
  assert.equal(metrics.pairedCount, 1);
  assert.equal(metrics.accuracy.withoutRag.rate, 0);
  assert.equal(metrics.accuracy.withRag.rate, 1);
  assert.equal(metrics.accuracy.withoutRag.errors, 1);
  assert.equal(metrics.citation.supportRate, 0.5);
  assert.equal(metrics.citation.pending, 2);
});
