const { randomInt } = require("node:crypto");
const { topics, findPracticeTopic, makePractice, gradePractice } = require("./practice-bank");

const error = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const publicTopics = topics.map(({ id, name }) => ({ id, name }));

function createPracticeService({ query, sqlString, parseRows, decodeHex, wrongbook, generateSimilar = null }) {
  async function readAttempts(userId, wrongId, attemptId = null) {
    const filter = attemptId ? `AND p.id = ${attemptId}` : "";
    const rows = parseRows(await query(`SELECT p.id, HEX(p.question_snapshot), HEX(p.submitted_answer), p.is_correct,
      UNIX_TIMESTAMP(p.answered_at) * 1000, p.review_version FROM practice_attempts p
      JOIN wrong_questions w ON w.id = p.wrong_question_id
      WHERE w.id = ${wrongId} AND w.user_id = ${userId} ${filter} ORDER BY p.id DESC LIMIT 12;`));
    return rows.map(([id, snapshot, rawAnswer, correct, date, version]) => ({
      id: Number(id), question: JSON.parse(decodeHex(snapshot)), answer: decodeHex(rawAnswer),
      correct: correct === "\\N" ? null : correct === "1", answeredAt: Number(date) || null, version: Number(version)
    }));
  }

  function publicAttempt(attempt) {
    const { question, ...record } = attempt;
    const { answer, explanation, ...prompt } = question;
    const time = question.estimatedSeconds ? { estimatedSeconds: question.estimatedSeconds } : {};
    if (!record.answeredAt) return { ...record, ...prompt, ...time };
    return { ...record, ...prompt, ...time, expected: question.options?.[Number(answer)] ?? answer, explanation };
  }

  // 一道题是否有本地题库；没有则走 AI 生成，覆盖化学等所有学科
  function localTopicFor(item, selectedTopic) {
    return topics.find(({ id }) => id === (selectedTopic ?? findPracticeTopic(item))) || null;
  }

  async function list(userId, wrongId) {
    const item = await wrongbook.detail(userId, wrongId);
    if (!item) throw error("没有找到属于当前账号的错题。", 404);
    const attempts = await readAttempts(userId, wrongId);
    const pending = attempts.find((attempt) => !attempt.answeredAt && attempt.version === item.reviewCount);
    const localTopic = localTopicFor(item);
    return {
      item, topics: publicTopics, suggestedTopic: findPracticeTopic(item),
      hasLocalBank: Boolean(localTopic),
      pending: pending ? publicAttempt(pending) : null,
      history: attempts.filter((attempt) => attempt.answeredAt).map(publicAttempt)
    };
  }

  async function start(userId, wrongId, selectedTopic) {
    const { item, pending } = await list(userId, wrongId);
    if (pending) return pending;
    const topic = localTopicFor(item, selectedTopic);
    let question;
    if (topic) {
      // 本地题库：初中数学等已知知识点，秒出且零成本
      question = { ...makePractice(topic, item.reviewCount, randomInt), topic: topic.name };
      question.estimatedSeconds = 90; // 本地题默认时长，前端仍可用它做倒计时
    } else if (generateSimilar) {
      // AI 生成：覆盖化学/物理/语文等本地题库未覆盖的学科
      try {
        const generated = await generateSimilar({
          title: item.title, question: item.question, answer: item.answer,
          reason: item.reason, knowledgePoint: item.knowledgePoint,
          stage: item.stage, subject: item.subject, variant: item.reviewCount % 100
        });
        question = { ...generated, topic: generated.topic || item.knowledgePoint || "变式练习" };
      } catch (err) {
        throw error(err?.message || "AI 出题暂时不可用，请稍后重试。", 503);
      }
    } else {
      throw error("这道错题暂无可用题库，AI 出题未启用。", 422);
    }
    await query(`INSERT INTO practice_attempts (wrong_question_id, review_version, question_snapshot)
      SELECT id, review_count, ${sqlString(JSON.stringify(question))} FROM wrong_questions
      WHERE id = ${wrongId} AND user_id = ${userId} AND review_count = ${item.reviewCount}
      ON DUPLICATE KEY UPDATE id = practice_attempts.id;`);
    const [attempt] = await readAttempts(userId, wrongId);
    if (!attempt || attempt.version !== item.reviewCount || attempt.answeredAt) throw error("复习状态已更新，请重新打开练习。", 409);
    return publicAttempt(attempt);
  }

  async function submit(userId, wrongId, attemptId, answer, options = {}) {
    const [attempt] = await readAttempts(userId, wrongId, attemptId);
    if (!attempt) throw error("没有找到属于当前账号的练习。", 404);
    if (attempt.answeredAt) return { attempt: publicAttempt(attempt), item: await wrongbook.detail(userId, wrongId) };
    // 超时未作答直接判错，避免前端篡改答案；答案非法时也按超时处理
    const timedOut = options.timedOut === true;
    const grade = timedOut
      ? { answer: "", correct: false }
      : gradePractice(attempt.question, answer);
    if (!grade) throw error("请选择一个选项或填写有效的整数、小数或分数。", 400);

    // 掌握验证模式（verifyMastery）：答对→真正掌握(next_review_at=NULL)，答错/超时→退回待复习(24h)
    // 普通练习模式：沿用原逻辑，答对→72h、答错→24h
    const verifyMastery = options.verifyMastery === true;
    let nextReviewSql;
    if (verifyMastery) {
      nextReviewSql = grade.correct ? "NULL" : "NOW() + INTERVAL 24 HOUR";
    } else {
      nextReviewSql = `NOW() + INTERVAL ${grade.correct ? 72 : 24} HOUR`;
    }

    // A joined UPDATE commits the grade and the review schedule together.
    await query(`UPDATE practice_attempts p JOIN wrong_questions w ON w.id = p.wrong_question_id
      SET p.submitted_answer = ${sqlString(grade.answer)}, p.is_correct = ${Number(grade.correct)}, p.answered_at = NOW(),
          w.last_reviewed_at = NOW(), w.next_review_at = ${nextReviewSql},
          w.review_count = w.review_count + 1
      WHERE p.id = ${attemptId} AND w.id = ${wrongId} AND w.user_id = ${userId}
        AND w.review_count = p.review_version AND p.answered_at IS NULL;`);
    const [saved] = await readAttempts(userId, wrongId, attemptId);
    if (!saved?.answeredAt) throw error("复习状态已更新，请重新打开练习。", 409);
    return {
      attempt: publicAttempt(saved),
      item: await wrongbook.detail(userId, wrongId),
      verifyMastery,
      timedOut
    };
  }

  return { list, start, submit };
}

module.exports = { createPracticeService };
