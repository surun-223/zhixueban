const stageOptions = new Set(["小学", "初中"]);
const subjectOptions = new Set(["语文", "数学", "英语", "物理", "化学", "生物", "历史", "地理"]);

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseWrongQuestion(body) {
  const field = (key) => typeof body?.[key] === "string" ? body[key].trim() : "";
  const input = {
    qaRecordId: body?.qaRecordId == null ? null : positiveId(body.qaRecordId),
    title: field("title"), reason: field("reason"), knowledgePoint: field("knowledgePoint"),
    stage: field("stage"), subject: field("subject"), question: field("question"), answer: field("answer")
  };
  if (body?.qaRecordId != null && !input.qaRecordId) return { error: "关联问答编号不正确。" };
  if (!input.title || input.title.length > 120) return { error: "请填写 1 至 120 字的错题标题。" };
  if (!input.reason || input.reason.length > 2000) return { error: "请填写 1 至 2000 字的错因。" };
  if (input.knowledgePoint.length > 128) return { error: "知识点不能超过 128 字。" };
  if (input.qaRecordId) return input;
  if (!stageOptions.has(input.stage) || !subjectOptions.has(input.subject)) return { error: "请选择学段和学科。" };
  if (!input.question || input.question.length > 5000 || input.answer.length > 10000) return { error: "手动错题需填写题干（最多 5000 字）；参考答案最多 10000 字。" };
  return input;
}

function parseWrongReview(body) {
  const { outcome, version } = body || {};
  if (!["mastered", "retry"].includes(outcome) || !Number.isSafeInteger(version) || version < 0) return null;
  return { version, nextReviewSql: outcome === "mastered" ? "NULL" : "NOW() + INTERVAL 24 HOUR" };
}

const summaryColumns = `w.id, w.qa_record_id, HEX(w.title), HEX(w.stage), HEX(w.subject), HEX(w.knowledge_point), w.image_attached, w.review_count,
  UNIX_TIMESTAMP(w.created_at) * 1000, UNIX_TIMESTAMP(w.last_reviewed_at) * 1000, UNIX_TIMESTAMP(w.next_review_at) * 1000,
  CASE WHEN w.next_review_at IS NULL THEN 'mastered' WHEN w.next_review_at <= NOW() THEN 'due' ELSE 'upcoming' END`;

function summaryFromRow(row, decodeHex) {
  return {
    id: Number(row[0]), qaRecordId: positiveId(row[1]), title: decodeHex(row[2]), stage: decodeHex(row[3]),
    subject: decodeHex(row[4]), knowledgePoint: decodeHex(row[5]) || "", imageAttached: row[6] === "1",
    reviewCount: Number(row[7]), createdAt: Number(row[8]), lastReviewedAt: Number(row[9]) || null,
    nextReviewAt: Number(row[10]) || null, status: row[11]
  };
}

function createWrongbookService({ query, sqlString, parseRows, decodeHex }) {
  async function list(userId) {
    const rows = parseRows(await query(`SELECT ${summaryColumns} FROM wrong_questions w WHERE w.user_id = ${userId}
      ORDER BY w.next_review_at IS NULL, w.next_review_at ASC, w.id DESC;`));
    return rows.map((row) => summaryFromRow(row, decodeHex));
  }

  async function detail(userId, id) {
    const [row] = parseRows(await query(`SELECT ${summaryColumns}, HEX(w.question_text), HEX(w.reference_answer), HEX(w.reason)
      FROM wrong_questions w WHERE w.id = ${id} AND w.user_id = ${userId};`));
    return row ? { ...summaryFromRow(row, decodeHex), question: decodeHex(row[12]), answer: decodeHex(row[13]), reason: decodeHex(row[14]) } : null;
  }

  async function add(userId, input) {
    const { title, reason, knowledgePoint, qaRecordId } = input;
    const sqlColumns = "user_id, title, reason, knowledge_point, stage, subject, question_text, reference_answer";
    const values = `${userId}, ${sqlString(title)}, ${sqlString(reason)}, ${sqlString(knowledgePoint)}`;
    const statement = qaRecordId
      ? `INSERT INTO wrong_questions (${sqlColumns}, qa_record_id, image_attached)
         SELECT ${values}, q.stage, q.subject, q.question_text, q.answer_text, q.id, q.image_attached
         FROM qa_records q WHERE q.id = ${qaRecordId} AND q.user_id = ${userId} AND q.answer_status = 'completed'
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(wrong_questions.id);`
      : `INSERT INTO wrong_questions (${sqlColumns}) VALUES (${values}, ${sqlString(input.stage)}, ${sqlString(input.subject)}, ${sqlString(input.question)}, ${input.answer ? sqlString(input.answer) : "NULL"});`;
    const [[id, affected]] = parseRows(await query(`${statement} SELECT LAST_INSERT_ID(), ROW_COUNT();`));
    if (!positiveId(id)) return null;
    return { item: await detail(userId, Number(id)), created: Number(affected) === 1 };
  }

  async function review(userId, id, { version, nextReviewSql }) {
    const changed = Number(await query(`UPDATE wrong_questions SET next_review_at = ${nextReviewSql}, last_reviewed_at = NOW(),
      review_count = review_count + 1 WHERE id = ${id} AND user_id = ${userId} AND review_count = ${version}; SELECT ROW_COUNT();`));
    return { changed, item: await detail(userId, id) };
  }

  async function remove(userId, id) {
    return Number(await query(`DELETE FROM wrong_questions WHERE id = ${id} AND user_id = ${userId}; SELECT ROW_COUNT();`)) === 1;
  }

  async function overview() {
    const [totals, groups] = await Promise.all([
      query(`SELECT COUNT(*), COUNT(DISTINCT user_id), COALESCE(SUM(next_review_at <= NOW()), 0), COALESCE(SUM(next_review_at IS NULL), 0) FROM wrong_questions;`),
      query(`SELECT HEX(stage), HEX(subject), COUNT(*), COALESCE(SUM(next_review_at <= NOW()), 0), COALESCE(SUM(next_review_at IS NULL), 0)
        FROM wrong_questions GROUP BY stage, subject ORDER BY COUNT(*) DESC, stage, subject;`)
    ]);
    const [[total, students, due, mastered]] = parseRows(totals);
    return { total: Number(total), students: Number(students), due: Number(due), mastered: Number(mastered), groups: parseRows(groups).map((row) => ({
      stage: decodeHex(row[0]), subject: decodeHex(row[1]), total: Number(row[2]), due: Number(row[3]), mastered: Number(row[4])
    })) };
  }

  return { list, detail, add, review, remove, overview };
}

module.exports = { createWrongbookService, parseWrongQuestion, parseWrongReview, positiveId };
