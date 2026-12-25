const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { spawn } = require("node:child_process");
const { createKnowledgeService } = require("./knowledge-service");
const { validateQuestionImage, transcribeQuestionImage } = require("./image-question-service");
const { createWrongbookService, parseWrongQuestion, parseWrongReview, positiveId } = require("./wrongbook-service");
const { createRagEvaluation } = require("./rag-evaluation");
const { createPracticeService } = require("./practice-service");
const { createAnswerEvaluation } = require("./answer-evaluation");
const { createEvaluationModel } = require("./answer-eval-model");
const { createSimilarQuestionModel } = require("./similar-question-model");

const rootDir = __dirname;
const port = Number(process.env.PORT || 5173);
const agentProjectDir = process.env.ZXB_AGENT_PROJECT_DIR || "H:\\Langchain学习";
const dbConfig = {
  host: process.env.ZXB_DB_HOST || "127.0.0.1",
  port: process.env.ZXB_DB_PORT || "3306",
  user: process.env.ZXB_DB_USER || "root",
  password: process.env.ZXB_DB_PASSWORD || "123456",
  database: process.env.ZXB_DB_NAME || "zhixueban",
  mysqlBin:
    process.env.ZXB_MYSQL_BIN ||
    (process.platform === "win32" ? "C:\\mysql8\\bin\\mysql.exe" : "mysql")
};

const scryptAsync = promisify(crypto.scrypt);
const sessions = new Map();
const sessionMaxAgeSeconds = 60 * 60 * 24 * 7;
const jsonLimitBytes = 32 * 1024 * 1024;
const documentTextLimit = 24 * 1024 * 1024;
const agentPythonBin = process.env.ZXB_AGENT_PYTHON || path.join(agentProjectDir, ".venv", "Scripts", "python.exe");
const agentBridgePath = path.join(rootDir, "agent_bridge.py");
function boundedAgentSetting(name, fallback, minimum, maximum) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, Math.floor(value))) : fallback;
}

const agentMaxRetries = boundedAgentSetting("ZXB_AGENT_MAX_RETRIES", 2, 0, 3);
const agentHealthTimeoutMs = boundedAgentSetting("ZXB_AGENT_HEALTH_TIMEOUT_MS", 30000, 5000, 120000);
const agentAttemptTimeoutMs = boundedAgentSetting("ZXB_AGENT_ATTEMPT_TIMEOUT_MS", 90000, 5000, 300000);
const agentEnvPath = path.join(agentProjectDir, ".env");
const agentHealth = {
  status: "checking",
  checkedAt: null,
  durationMs: null,
  message: "Agent 正在启动检查。",
  error: null,
  details: null
};
let agentHealthPromise = null;
const knowledgeService = createKnowledgeService({
  query: (sql) => runMysql(sql, { database: dbConfig.database }),
  sqlString, spawn, pythonBin: agentPythonBin, projectDir: agentProjectDir, rootDir,
  domainScore: scoreKnowledgeChunk, excerpt: knowledgeExcerpt
});
const wrongbook = createWrongbookService({ query: (sql) => runMysql(sql, { database: dbConfig.database }), sqlString, parseRows, decodeHex });
const ragEvaluation = createRagEvaluation(knowledgeService, require("./rag-benchmark.json"));
const moduleDb = { query: (sql) => runMysql(sql, { database: dbConfig.database }), sqlString, parseRows, decodeHex };
const practice = createPracticeService({
  ...moduleDb, wrongbook,
  generateSimilar: createSimilarQuestionModel({ pythonBin: agentPythonBin, projectDir: agentProjectDir, rootDir })
});
const answerEvaluation = createAnswerEvaluation({
  ...moduleDb, knowledgeService, model: process.env.ZXB_ANSWER_EVAL_MODEL || "qwen3.5-plus",
  generate: createEvaluationModel({ pythonBin: agentPythonBin, projectDir: agentProjectDir, rootDir })
});

function sqlString(value) {
  return `'${String(value ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll("\0", "\\0")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\x1a", "\\Z")}'`;
}

function runMysql(sql, { database = null } = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      `--host=${dbConfig.host}`,
      `--port=${dbConfig.port}`,
      `--user=${dbConfig.user}`,
      "--default-character-set=utf8mb4",
      "--batch",
      "--raw",
      "--skip-column-names",
      "--silent"
    ];
    if (database) args.push(`--database=${database}`);
    

    const child = spawn(dbConfig.mysqlBin, args, {
      windowsHide: true,
      env: { ...process.env, MYSQL_PWD: dbConfig.password }
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.end(sql);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout.trimEnd());
      } else {
        reject(new Error(stderr.trim() || `MySQL exited with code ${code}`));
      }
    });
  });
}

function parseRows(output) {
  if (!output) return [];
  return output.split(/\r?\n/).map((line) => line.split("\t"));
}

function parseCookies(request) {
  const header = request.headers.cookie || "";
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, ...value]) => [key, decodeURIComponent(value.join("="))])
  );
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { user, expiresAt: Date.now() + sessionMaxAgeSeconds * 1000 });
  return token;
}

function getSessionUser(request) {
  const token = parseCookies(request).zxb_session;
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + sessionMaxAgeSeconds * 1000;
  return session.user;
}

function clearSession(request) {
  const token = parseCookies(request).zxb_session;
  if (token) sessions.delete(token);
}

function sessionCookie(token) {
  return `zxb_session=${encodeURIComponent(token)}; Max-Age=${sessionMaxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax`;
}

function clearSessionCookie() {
  return "zxb_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax";
}

function publicUser(row) {
  return {
    id: Number(row[0]),
    account: row[1],
    role: row[2],
    name: row[3],
    grade: row[4] || "",
    className: row[5] || ""
  };
}

function sendJson(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(body);
}

function sendError(response, status, message, code = "REQUEST_ERROR") {
  sendJson(response, status, { ok: false, error: { code, message } });
}

function publicAgentHealth(detailed = false) {
  return {
    status: agentHealth.status,
    checkedAt: agentHealth.checkedAt,
    durationMs: agentHealth.durationMs,
    message: agentHealth.message,
    error: agentHealth.error ? agentHealth.message : null,
    details: detailed ? agentHealth.details : undefined
  };
}

function agentHealthMessage(error) {
  const detail = String(error || "");
  if (/WinError 10013|访问套接字|ConnectError|Connection error/i.test(detail)) {
    return "模型网络连接被系统拒绝，请检查外网权限、代理或 Windows 防火墙。";
  }
  if (/401|403|invalid_api_key|Incorrect API key|AuthenticationError|Unauthorized/i.test(detail)) {
    return "模型鉴权失败，请检查 LangChain 项目的 .env 配置。";
  }
  if (/ENOENT|找不到|not found|No such file/i.test(detail)) {
    return "Agent 运行文件或 Python 虚拟环境不存在。";
  }
  if (/ModuleNotFoundError|ImportError|No module named/i.test(detail)) {
    return "Agent Python 环境缺少依赖。";
  }
  return "Agent 健康检查失败，请查看服务日志。";
}

function refreshAgentHealth() {
  if (agentHealthPromise) return agentHealthPromise;
  const startedAt = Date.now();
  agentHealth.status = "checking";
  agentHealth.checkedAt = new Date().toISOString();
  agentHealth.durationMs = null;
  agentHealth.message = "Agent 正在检查运行环境和模型连接。";
  agentHealth.error = null;
  agentHealth.details = {
    projectDir: agentProjectDir,
    python: agentPythonBin,
    bridge: agentBridgePath,
    projectExists: fs.existsSync(agentProjectDir),
    pythonExists: fs.existsSync(agentPythonBin),
    bridgeExists: fs.existsSync(agentBridgePath),
    envExists: fs.existsSync(agentEnvPath),
    apiConfigured: Boolean(process.env.DASHSCOPE_API_KEY) || (fs.existsSync(agentEnvPath) && /(^|\n)\s*DASHSCOPE_API_KEY\s*=\s*\S+/m.test(fs.readFileSync(agentEnvPath, "utf8")))
  };

  agentHealthPromise = new Promise((resolve) => {
    const child = spawn(agentPythonBin, [agentBridgePath, "--health"], {
      cwd: path.join(agentProjectDir, "app"),
      windowsHide: true,
      env: { ...process.env, ZXB_AGENT_PROJECT_DIR: agentProjectDir }
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      agentHealth.durationMs = Date.now() - startedAt;
      agentHealth.checkedAt = new Date().toISOString();
      agentHealthPromise = null;
      resolve(publicAgentHealth());
    };
    const timer = setTimeout(() => {
      child.kill();
      const message = "Agent 健康检查超时，模型连接可能不可用。";
      agentHealth.status = "unhealthy";
      agentHealth.message = message;
      agentHealth.error = message;
      finish();
    }, agentHealthTimeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      if (settled) return;
      const detail = `${error.message}\n${stderr}`.trim();
      agentHealth.status = "unhealthy";
      agentHealth.message = agentHealthMessage(detail);
      agentHealth.error = detail.slice(0, 1200);
      finish();
    });
    child.on("close", (code) => {
      if (settled) return;
      const healthLine = stdout
        .split(/\r?\n/)
        .find((line) => line.startsWith("HEALTH:"));
      let reported = {};
      try {
        if (healthLine) reported = JSON.parse(healthLine.slice(7));
      } catch {
        reported = {};
      }
      const detail = [reported.error, stderr].filter(Boolean).join("\n").trim();
      agentHealth.details = { ...agentHealth.details, ...(reported.details || {}) };
      if (code === 0 && reported.ok) {
        agentHealth.status = "healthy";
        agentHealth.message = "Agent 已就绪。";
        agentHealth.error = null;
      } else {
        agentHealth.status = "unhealthy";
        agentHealth.message = agentHealthMessage(detail);
        agentHealth.error = detail.slice(0, 1200) || agentHealth.message;
      }
      finish();
    });
  });
  return agentHealthPromise;
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > jsonLimitBytes) {
        reject(Object.assign(new Error("请求内容过大。"), { statusCode: 413 }));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(Object.assign(new Error("请求格式不正确。"), { statusCode: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function validateAuthInput(body, { register = false } = {}) {
  const account = String(body.account || "").trim();
  const password = String(body.password || "");
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(account)) {
    return { message: "账号需为 3-32 位字母、数字、下划线或短横线。" };
  }
  if (password.length < 6 || password.length > 72) {
    return { message: "密码长度需为 6-72 位。" };
  }
  if (!register) return { account, password };

  const name = String(body.name || "").trim();
  const role = body.role === "admin" ? "admin" : "student";
  const grade = String(body.grade || (role === "student" ? "初一" : "")).trim();
  if (!name || name.length > 64) return { message: "请填写 1-64 位真实姓名或称呼。" };
  if (password !== String(body.confirmPassword || "")) return { message: "两次输入的密码不一致。" };
  if (grade.length > 32) return { message: "年级信息过长。" };
  return { account, password, name, role, grade };
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derivedKey = await scryptAsync(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 32 * 1024 * 1024
  });
  return `scrypt$16384$8$1$${salt.toString("hex")}$${Buffer.from(derivedKey).toString("hex")}`;
}

async function verifyPassword(password, stored) {
  const [algorithm, n, r, p, saltHex, hashHex] = String(stored || "").split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;
  try {
    const derivedKey = await scryptAsync(
      password,
      Buffer.from(saltHex, "hex"),
      Buffer.from(hashHex, "hex").length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: 32 * 1024 * 1024 }
    );
    return crypto.timingSafeEqual(Buffer.from(derivedKey), Buffer.from(hashHex, "hex"));
  } catch {
    return false;
  }
}

async function findUserByAccount(account) {
  const output = await runMysql(
    `SELECT id, account, role, display_name, COALESCE(grade, ''), COALESCE(class_name, ''), password_hash FROM users WHERE account = ${sqlString(account)} LIMIT 1;`,
    { database: dbConfig.database }
  );
  const row = parseRows(output)[0];
  return row || null;
}

function requireSessionUser(request, response, message = "请先登录后再操作。") {
  const user = getSessionUser(request);
  if (!user) {
    sendError(response, 401, message, "UNAUTHENTICATED");
    return null;
  }
  return user;
}

function requireAdmin(request, response) {
  const user = requireSessionUser(request, response, "请先登录后查看统计数据。");
  if (!user) return null;
  if (user.role !== "admin") {
    sendError(response, 403, "只有教师 / 管理员可以查看统计看板。", "FORBIDDEN");
    return null;
  }
  return user;
}

function parseAnalyticsInput(body) {
  const sessionId = String(body.sessionId || "").trim();
  const stage = String(body.stage || "").trim();
  const subject = String(body.subject || "").trim();
  const mode = String(body.mode || "").trim();
  const question = String(body.question || "").trim();
  const knowledgePoint = String(body.knowledgePoint || "").trim();
  if (!sessionId || sessionId.length > 128) return { message: "会话标识不正确。" };
  if (!stage || stage.length > 32) return { message: "学段信息不正确。" };
  if (!subject || subject.length > 32) return { message: "学科信息不正确。" };
  if (!mode || mode.length > 64) return { message: "回答模式不正确。" };
  if (!question || question.length > 20000) return { message: "问题内容不能为空且不能超过 20000 个字符。" };
  if (knowledgePoint.length > 128) return { message: "知识点名称过长。" };
  return {
    sessionId,
    stage,
    subject,
    mode,
    question,
    imageAttached: body.imageAttached ? 1 : 0,
    knowledgePoint: knowledgePoint || null
  };
}

function parseDocumentInput(body) {
  body = body || {};
  const name = path.basename(String(body.name || "").trim());
  const extension = path.extname(name).toLowerCase();
  const fileType = String(body.fileType || (extension === ".pdf" ? "PDF" : "TXT")).toUpperCase();
  const stage = String(body.stage || "").trim();
  const subject = String(body.subject || "").trim();
  const cleanText = (value) => String(value || "").replace(/\u0000/g, "").trim();
  let text = cleanText(body.text);
  let pages = null;
  const sizeBytes = Math.max(0, Number(body.sizeBytes) || 0);
  if (!name || name.length > 255 || ![".pdf", ".txt"].includes(extension)) {
    return { message: "仅支持 PDF 或 TXT 文件。" };
  }
  if (!stage || stage.length > 32) return { message: "学段信息不正确。" };
  if (!subject || subject.length > 32) return { message: "学科信息不正确。" };
  if (body.pages !== undefined) {
    if (extension !== ".pdf" || fileType !== "PDF" || !Array.isArray(body.pages) || body.pages.length > 20000) {
      return { message: "PDF 分页信息不正确。" };
    }
    pages = [];
    let previous = 0;
    for (const page of body.pages) {
      const pageNumber = page?.pageNumber;
      if (!Number.isInteger(pageNumber) || pageNumber <= previous || pageNumber > 0xffffffff || typeof page.text !== "string") {
        return { message: "PDF 页码必须为按顺序排列且不重复的正整数。" };
      }
      previous = pageNumber;
      const content = cleanText(page.text);
      if (content) pages.push({ pageNumber, text: content });
    }
    text = pages.map((page) => page.text).join("\n\n");
  }
  if (!text) return { message: "没有解析到可用文本；扫描版 PDF 需要先进行 OCR。" };
  if (Buffer.byteLength(text, "utf8") > documentTextLimit) return { message: "文档文本过大，请先拆分文件后再上传。" };
  return { name, fileType, stage, subject, text, pages, sizeBytes };
}

function splitDocumentPages(input) {
  const chunks = [];
  for (const { text, pageNumber } of input.pages ?? [{ text: input.text, pageNumber: null }]) {
    chunks.push(...splitDocumentText(text, { startIndex: chunks.length + 1, pageNumber }));
  }
  return chunks;
}

function splitDocumentText(text, { chunkSize = 900, overlap = 120, startIndex = 1, pageNumber = null } = {}) {
  const normalized = String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const paragraphs = normalized.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);
  const chunks = [];
  let current = "";

  const push = (content) => {
    const value = String(content || "").trim();
    if (!value) return;
    const chars = Array.from(value);
    const heading = value.split("\n").find((line) => line.trim())?.trim() || "未命名片段";
    chunks.push({
      title: `Chunk ${String(chunks.length + startIndex).padStart(3, "0")} · ${heading.slice(0, 72)}`,
      pageNumber,
      content: value,
      charCount: chars.length,
      tokenCount: Math.max(1, Math.ceil(chars.length / 2))
    });
  };

  for (const paragraph of paragraphs) {
    const paragraphChars = Array.from(paragraph);
    if (paragraphChars.length > chunkSize) {
      push(current);
      current = "";
      let start = 0;
      while (start < paragraphChars.length) {
        const end = Math.min(start + chunkSize, paragraphChars.length);
        push(paragraphChars.slice(start, end).join(""));
        if (end >= paragraphChars.length) break;
        start = Math.max(end - overlap, start + 1);
      }
      continue;
    }
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph;
    if (Array.from(candidate).length > chunkSize && current) {
      push(current);
      current = paragraph;
    } else {
      current = candidate;
    }
  }
  push(current);
  return chunks;
}

function decodeHex(value) {
  if (!value || value === "\\N" || value === "NULL") return null;
  return Buffer.from(value, "hex").toString("utf8");
}

function decodeSourceSnapshot(value) {
  const json = decodeHex(value);
  if (json === null) return null;
  try {
    const sources = JSON.parse(json);
    return Array.isArray(sources) ? sources : null;
  } catch {
    // A bad snapshot must not hide the rest of the student's history.
    return null;
  }
}

async function updateAnswerRecord(userId, recordId, answer, status) {
  const answeredAt = status === "pending" ? "NULL" : "CURRENT_TIMESTAMP";
  await runMysql(
    `UPDATE qa_records SET answer_text = ${sqlString(answer)}, answer_status = ${sqlString(status)}, answered_at = ${answeredAt} WHERE id = ${recordId} AND user_id = ${Number(userId)} LIMIT 1;`,
    { database: dbConfig.database }
  );
}

function documentFromRow(row) {
  return {
    id: Number(row[0]),
    name: row[1],
    fileType: row[2],
    stage: row[3],
    subject: row[4],
    sizeBytes: numberValue(row[5]),
    chunkCount: numberValue(row[6]),
    status: row[7],
    errorMessage: row[8] || null,
    createdAt: row[9],
    updatedAt: row[10],
    vectorCompleted: numberValue(row[11]),
    vectorAttempts: numberValue(row[12]),
    vectorModel: row[13] || null,
    vectorDimensions: numberValue(row[14]),
    hasActiveVectors: Boolean(row[15]),
    vectorProgress: numberValue(row[6]) ? Math.round(numberValue(row[11]) / numberValue(row[6]) * 100) : 0
  };
}

function numberValue(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function normalizeKnowledgeText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function createKnowledgeSearchProfile(question) {
  const normalized = normalizeKnowledgeText(question);
  const profile = [];
  const add = (label, queryTerms, variants, weight, minHits = 1) => {
    if (queryTerms.some((term) => normalized.includes(normalizeKnowledgeText(term)))) {
      profile.push({ label, variants, weight, minHits });
    }
  };

  add(
    "实验室制法",
    ["实验室制法", "实验室制取", "实验室制备", "制法", "制取", "制备"],
    [["实验室制法", "实验室制取", "实验室制备"]],
    5
  );
  add("三种气体", ["三种气体", "三大气体"], [["三种气体", "三大气体"]], 1.5);
  add("区别与比较", ["区别", "不同", "比较", "差异"], [["区别", "不同", "比较", "差异"]], 2);
  add("反应原理", ["反应原理", "反应方程式", "方程式"], [["反应原理", "方程式", "反应"], ["药品", "反应物"]], 3);
  add("发生装置", ["发生装置", "装置"], [["发生装置", "装置", "气密性"]], 2);
  add("收集方法", ["收集方法", "收集", "排水法", "排空气法"], [["收集方法", "收集", "排水法", "排空气法"]], 2);
  add("检验与验满", ["检验", "验满", "验证"], [["检验", "验满", "验证"]], 2);

  if (normalized.includes("三种气体") || normalized.includes("三大气体")) {
    profile.push({
      label: "氧气、氢气、二氧化碳",
      variants: [["氧气", "o2"], ["氢气", "h2"], ["二氧化碳", "co2"]],
      weight: 4,
      minHits: 2
    });
  }
  if (normalized.includes("实验室制法") || normalized.includes("实验室制取") || normalized.includes("实验室制备")) {
    profile.push({
      label: "实验室制取对比表",
      variants: [["药品"], ["反应原理"], ["收集方法", "收集装置"], ["检验", "验满"], ["注意事项", "气密性"]],
      weight: 6,
      minHits: 3
    });
  }
  if (normalized.includes("区别") || normalized.includes("不同") || normalized.includes("比较") || normalized.includes("差异")) {
    profile.push({
      label: "药品、原理、收集与检验",
      variants: [["药品", "反应物"], ["反应原理", "方程式"], ["收集方法", "收集"], ["检验", "验满"], ["注意事项", "气密性"]],
      weight: 4,
      minHits: 2
    });
  }

  return profile;
}

function countKnowledgeGroupHits(compactText, variants) {
  return variants.reduce(
    (count, alternatives) => count + (alternatives.some((term) => compactText.includes(normalizeKnowledgeText(term))) ? 1 : 0),
    0
  );
}

function knowledgeExcerpt(text, terms, maxLength = 420) {
  const source = String(text || "").normalize("NFKC");
  const compactChars = [];
  const sourceIndexes = [];
  let sourceIndex = 0;
  for (const char of source) {
    const normalizedChar = char.toLowerCase();
    if (/[\p{L}\p{N}]/u.test(normalizedChar)) {
      compactChars.push(normalizedChar);
      sourceIndexes.push(sourceIndex);
    }
    sourceIndex += char.length;
  }
  const compact = compactChars.join("");
  let matchIndex = -1;
  for (const term of terms) {
    const index = compact.indexOf(normalizeKnowledgeText(term));
    if (index >= 0 && (matchIndex < 0 || index < matchIndex)) matchIndex = index;
  }
  if (matchIndex < 0 || source.length <= maxLength) return source.slice(0, maxLength);
  const center = sourceIndexes[matchIndex] || 0;
  const start = Math.max(0, center - Math.floor(maxLength * 0.35));
  const end = Math.min(source.length, start + maxLength);
  return `${start > 0 ? "..." : ""}${source.slice(start, end)}${end < source.length ? "..." : ""}`;
}

function scoreKnowledgeChunk(question, document, title, content) {
  const profile = createKnowledgeSearchProfile(question);
  const compact = normalizeKnowledgeText(`${title}\n${content}`);
  const matchedTerms = [];
  let points = 0;
  let possible = 0;
  for (const group of profile) {
    possible += group.weight;
    const hits = countKnowledgeGroupHits(compact, group.variants);
    if (hits > 0) matchedTerms.push(group.label);
    if (hits >= group.minHits) points += group.weight;
    else if (hits > 0) points += group.weight * (hits / group.minHits) * 0.45;
  }
  if (!profile.length || !matchedTerms.length) return null;
  const tableFields = ["药品", "反应原理", "检验", "收集方法", "验满", "放置", "注意事项"];
  const tableFieldHits = tableFields.filter((field) => compact.includes(normalizeKnowledgeText(field))).length;
  const tableCoverageBonus = Math.min(0.24, tableFieldHits * 0.035);
  const labTableCoreHits = ["药品", "反应原理", "收集方法", "检验"].filter((field) => compact.includes(normalizeKnowledgeText(field))).length;
  const labTableBonus = labTableCoreHits >= 3 ? 0.2 : labTableCoreHits >= 2 ? 0.08 : 0;
  const exactComparisonBonus =
    (compact.includes("实验室制取三大气体") ? 0.06 : 0) +
    (tableFieldHits >= 5 ? 0.08 : 0) +
    (compact.includes("氧气") && compact.includes("氢气") && compact.includes("二氧化碳") ? 0.05 : 0);
  const stageBonus = document.stage ? 0.05 : 0;
  const subjectBonus = document.subject ? 0.03 : 0;
  const ratio = possible ? points / possible : 0;
  const score = Math.min(0.99, 0.25 + ratio * 0.45 + tableCoverageBonus + labTableBonus + exactComparisonBonus + stageBonus + subjectBonus);
  const matchedSearchTerms = profile.flatMap((group) => group.variants.flat()).filter((term) => compact.includes(normalizeKnowledgeText(term)));
  return { score, matchedTerms, matchedSearchTerms };
}

async function getDashboardData() {
  const overviewRows = parseRows(
    await runMysql(
      `SELECT COUNT(*), COALESCE(SUM(answer_status = 'completed'), 0), COUNT(DISTINCT user_id), COALESCE(SUM(feedback = 'useful'), 0), COALESCE(SUM(feedback = 'useless'), 0) FROM qa_records;`,
      { database: dbConfig.database }
    )
  );
  const subjectRows = parseRows(
    await runMysql(
      `SELECT subject, COUNT(*) FROM qa_records GROUP BY subject ORDER BY COUNT(*) DESC, subject ASC;`,
      { database: dbConfig.database }
    )
  );
  const knowledgeRows = parseRows(
    await runMysql(
      `SELECT COALESCE(NULLIF(knowledge_point, ''), '未分类'), COUNT(*) FROM qa_records GROUP BY COALESCE(NULLIF(knowledge_point, ''), '未分类') ORDER BY COUNT(*) DESC, COALESCE(NULLIF(knowledge_point, ''), '未分类') ASC LIMIT 10;`,
      { database: dbConfig.database }
    )
  );
  const feedbackRows = parseRows(
    await runMysql(
      `SELECT feedback, COUNT(*) FROM qa_records WHERE feedback IS NOT NULL GROUP BY feedback ORDER BY feedback;`,
      { database: dbConfig.database }
    )
  );
  const overview = overviewRows[0] || [];
  const usefulFeedback = numberValue(overview[3]);
  const uselessFeedback = numberValue(overview[4]);
  const feedbackTotal = usefulFeedback + uselessFeedback;
  return {
    overview: {
      totalQuestions: numberValue(overview[0]),
      answeredQuestions: numberValue(overview[1]),
      activeStudents: numberValue(overview[2]),
      usefulRate: feedbackTotal ? Math.round((usefulFeedback / feedbackTotal) * 1000) / 10 : 0,
      usefulFeedback,
      uselessFeedback
    },
    subjectStats: subjectRows.map(([name, value]) => ({ name, value: numberValue(value) })),
    knowledgeStats: knowledgeRows.map(([name, value]) => ({ name, value: numberValue(value) })),
    feedbackStats: feedbackRows.map(([feedback, value]) => ({ name: feedback === "useful" ? "有用" : "无用", value: numberValue(value) })),
    generatedAt: new Date().toISOString()
  };
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    const detailed = url.searchParams.get("detail") === "1";
    if (detailed && !requireAdmin(request, response)) return true;
    const checkAge = Date.now() - Date.parse(agentHealth.checkedAt || 0);
    const checkInterval = agentHealth.status === "unhealthy" ? 30000 : 300000;
    if (!agentHealthPromise && checkAge >= checkInterval) {
      refreshAgentHealth().catch((error) => console.error("Agent 检查失败:", error.message));
    }
    const payload = {
      ok: true,
      database: dbConfig.database,
      agent: publicAgentHealth(detailed)
    };
    sendJson(response, 200, payload);
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/auth/me") {
    const user = getSessionUser(request);
    sendJson(response, 200, { ok: true, authenticated: Boolean(user), user });
    return true;
  }

  if (["GET", "POST"].includes(request.method) && url.pathname === "/api/knowledge/search") {
    const user = requireSessionUser(request, response, "请先登录后再检索知识库。");
    if (!user) return true;
    const input = request.method === "POST" ? await readJson(request) : Object.fromEntries(url.searchParams);
    const query = String(input?.q || "").trim();
    const stage = String(input?.stage || "").trim();
    const subject = String(input?.subject || "").trim();
    const topK = Number(input?.topK || 4);
    if (!query || query.length > 20000) {
      sendError(response, 400, "检索问题不能为空且不能超过 20000 个字符。", "VALIDATION_ERROR");
      return true;
    }
    const result = await knowledgeService.search(query, { stage, subject, topK });
    sendJson(response, 200, { ok: true, ...result });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    clearSession(request);
    sendJson(response, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    return true;
  }

  if (request.method === "PUT" && url.pathname === "/api/auth/profile") {
    const user = getSessionUser(request);
    if (!user) {
      sendError(response, 401, "请先登录后再修改个人信息。", "UNAUTHENTICATED");
      return true;
    }
    const body = await readJson(request);
    const name = String(body.name || "").trim();
    const grade = String(body.grade || "").trim();
    const className = String(body.className || "").trim();
    if (!name || name.length > 64) {
      sendError(response, 400, "姓名需填写 1-64 个字符。", "VALIDATION_ERROR");
      return true;
    }
    if (grade.length > 32 || className.length > 64) {
      sendError(response, 400, "年级或班级信息过长。", "VALIDATION_ERROR");
      return true;
    }
    await runMysql(
      `UPDATE users SET display_name = ${sqlString(name)}, grade = ${sqlString(grade)}, class_name = ${sqlString(className)} WHERE id = ${Number(user.id)} LIMIT 1;`,
      { database: dbConfig.database }
    );
    user.name = name;
    user.grade = grade;
    user.className = className;
    sendJson(response, 200, { ok: true, user });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/analytics/questions") {
    const user = requireSessionUser(request, response, "请先登录后再提问。");
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生提问才会进入学习统计。", "FORBIDDEN");
      return true;
    }
    const body = await readJson(request);
    const input = parseAnalyticsInput(body);
    if (input.message) {
      sendError(response, 400, input.message, "VALIDATION_ERROR");
      return true;
    }
    let sources = null;
    let warning = null;
    if (body.captureSources === true) {
      try {
        const result = await knowledgeService.search(input.question, { stage: input.stage, subject: input.subject, topK: 4 });
        sources = result.sources.map((source, index) => ({ ...source, reference: `S${index + 1}` }));
        warning = result.warning;
      } catch (error) {
        sources = [];
        warning = "知识库检索失败，本次将使用通用知识回答。";
        console.warn("Question source search failed:", error.message);
      }
    }
    const result = await runMysql(
      `INSERT INTO qa_records (user_id, session_id, stage, subject, mode, question_text, image_attached, knowledge_point, source_snapshot) VALUES (${Number(user.id)}, ${sqlString(input.sessionId)}, ${sqlString(input.stage)}, ${sqlString(input.subject)}, ${sqlString(input.mode)}, ${sqlString(input.question)}, ${input.imageAttached}, ${input.knowledgePoint === null ? "NULL" : sqlString(input.knowledgePoint)}, ${sources === null ? "NULL" : sqlString(JSON.stringify(sources))}); SELECT LAST_INSERT_ID();`,
      { database: dbConfig.database }
    );
    const insertedRows = parseRows(result);
    sendJson(response, 201, { ok: true, recordId: Number(insertedRows.at(-1)?.[0] || 0), sources, warning });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/analytics/questions") {
    const user = requireSessionUser(request, response, "请先登录后查看问答记录。");
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生账号可以查看问答记录。", "FORBIDDEN");
      return true;
    }
    const rows = parseRows(
      await runMysql(
        `SELECT id, HEX(session_id), HEX(stage), HEX(subject), HEX(mode), HEX(question_text), HEX(answer_text), answer_status, image_attached, HEX(knowledge_point), feedback, created_at, answered_at, HEX(source_snapshot) FROM qa_records WHERE user_id = ${Number(user.id)} ORDER BY created_at DESC, id DESC LIMIT 200;`,
        { database: dbConfig.database }
      )
    );
    const nullable = (value) => (value === "\\N" || value === "NULL" ? null : value);
    sendJson(response, 200, {
      ok: true,
      records: rows.map((row) => ({
        id: Number(row[0]),
        sessionId: decodeHex(row[1]),
        stage: decodeHex(row[2]),
        subject: decodeHex(row[3]),
        mode: decodeHex(row[4]),
        question: decodeHex(row[5]) || "",
        answer: decodeHex(row[6]),
        status: row[7],
        imageAttached: row[8] === "1",
        knowledgePoint: decodeHex(row[9]),
        feedback: nullable(row[10]),
        createdAt: row[11],
        answeredAt: nullable(row[12]),
        sources: decodeSourceSnapshot(row[13])
      }))
    });
    return true;
  }

  const answerMatch = url.pathname.match(/^\/api\/analytics\/questions\/(\d+)\/answer$/);
  if (request.method === "PUT" && answerMatch) {
    const user = requireSessionUser(request, response, "请先登录后保存回答。");
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生可以保存问答回答。", "FORBIDDEN");
      return true;
    }
    const body = await readJson(request);
    const answer = String(body.answer || "");
    const status = String(body.status || "").trim();
    if (answer.length > 100000) {
      sendError(response, 400, "回答内容过长。", "VALIDATION_ERROR");
      return true;
    }
    if (!["pending", "completed", "failed"].includes(status)) {
      sendError(response, 400, "回答状态不正确。", "VALIDATION_ERROR");
      return true;
    }
    const recordId = positiveId(answerMatch[1]);
    if (!recordId) {
      sendError(response, 404, "没有找到属于当前账号的问答记录。", "NOT_FOUND");
      return true;
    }
    await updateAnswerRecord(user.id, recordId, answer, status);
    const record = await runMysql(
      `SELECT id FROM qa_records WHERE id = ${recordId} AND user_id = ${Number(user.id)} LIMIT 1;`,
      { database: dbConfig.database }
    );
    if (!record.trim()) {
      sendError(response, 404, "没有找到属于当前账号的问答记录。", "NOT_FOUND");
      return true;
    }
    sendJson(response, 200, { ok: true, recordId, status });
    return true;
  }

  const feedbackMatch = url.pathname.match(/^\/api\/analytics\/questions\/(\d+)\/feedback$/);
  if (request.method === "PUT" && feedbackMatch) {
    const user = requireSessionUser(request, response, "请先登录后再提交反馈。");
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生可以提交问答反馈。", "FORBIDDEN");
      return true;
    }
    const body = await readJson(request);
    const feedback = String(body.feedback || "").trim();
    if (!['useful', 'useless'].includes(feedback)) {
      sendError(response, 400, "反馈类型不正确。", "VALIDATION_ERROR");
      return true;
    }
    const recordId = Number(feedbackMatch[1]);
    await runMysql(
      `UPDATE qa_records SET feedback = ${sqlString(feedback)} WHERE id = ${recordId} AND user_id = ${Number(user.id)} LIMIT 1;`,
      { database: dbConfig.database }
    );
    const record = await runMysql(
      `SELECT id FROM qa_records WHERE id = ${recordId} AND user_id = ${Number(user.id)} LIMIT 1;`,
      { database: dbConfig.database }
    );
    if (!record.trim()) {
      sendError(response, 404, "没有找到属于当前账号的问答记录。", "NOT_FOUND");
      return true;
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  const evaluationRoute = url.pathname.match(/^\/api\/admin\/rag-evaluation(?:\/([a-f0-9-]{36}))?$/);
  if (evaluationRoute) {
    const user = requireAdmin(request, response);
    if (!user) return true;
    if (!evaluationRoute[1] && request.method === "GET") sendJson(response, 200, { dataset: ragEvaluation.baseline });
    else if (!evaluationRoute[1] && request.method === "POST") {
      try { sendJson(response, 202, await ragEvaluation.start(user.id, await readJson(request))); }
      catch (error) {
        if (!error.statusCode) throw error;
        sendError(response, error.statusCode, error.message, "EVALUATION_INPUT");
      }
    } else if (evaluationRoute[1] && request.method === "GET") {
      const job = ragEvaluation.get(user.id, evaluationRoute[1]);
      if (job) sendJson(response, 200, job); else sendError(response, 404, "本轮记录已失效，请重新运行评测。", "NOT_FOUND");
    } else sendError(response, 405, "请求方式不支持。", "METHOD_NOT_ALLOWED");
    return true;
  }

  const answerEvalRoute = url.pathname.match(/^\/api\/admin\/answer-evaluation(?:\/([a-f0-9-]{36})(\/review)?)?$/);
  if (answerEvalRoute) {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const [, id, review] = answerEvalRoute;
    if (!id && request.method === "GET") sendJson(response, 200, await answerEvaluation.list(user.id));
    else if (!id && request.method === "POST") sendJson(response, 202, answerEvaluation.start(user.id, await readJson(request)));
    else if (id && review && request.method === "PUT") sendJson(response, 200, await answerEvaluation.review(user.id, id, await readJson(request)));
    else if (id && !review && request.method === "GET") {
      const job = await answerEvaluation.get(user.id, id);
      if (job) sendJson(response, 200, job);
      else sendError(response, 404, "找不到这轮评测。", "NOT_FOUND");
    } else sendError(response, 405, "请求方式不支持。", "METHOD_NOT_ALLOWED");
    return true;
  }

  const practiceRoute = url.pathname.match(/^\/api\/wrong-questions\/(\d+)\/practice(?:\/(\d+))?$/);
  if (practiceRoute) {
    const user = requireSessionUser(request, response);
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生可使用自己的错题练习。", "FORBIDDEN");
      return true;
    }
    const wrongId = positiveId(practiceRoute[1]);
    const attemptId = positiveId(practiceRoute[2]);
    if (!wrongId || (practiceRoute[2] && !attemptId)) sendError(response, 404, "找不到该练习。", "NOT_FOUND");
    else if (!attemptId && request.method === "GET") sendJson(response, 200, await practice.list(user.id, wrongId));
    else if (!attemptId && request.method === "POST") {
      const input = await readJson(request);
      sendJson(response, 201, { attempt: await practice.start(user.id, wrongId, input?.topic) });
    } else if (attemptId && request.method === "PUT") {
      const input = await readJson(request);
      sendJson(response, 200, await practice.submit(user.id, wrongId, attemptId, input?.answer, {
        verifyMastery: input?.verifyMastery === true,
        timedOut: input?.timedOut === true
      }));
    } else sendError(response, 405, "请求方式不支持。", "METHOD_NOT_ALLOWED");
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/admin/wrong-questions") {
    if (!requireAdmin(request, response)) return true;
    sendJson(response, 200, await wrongbook.overview());
    return true;
  }

  const wrongRoute = url.pathname.match(/^\/api\/wrong-questions(?:\/(\d+)(\/review)?)?$/);
  if (wrongRoute) {
    const user = requireSessionUser(request, response);
    if (!user) return true;
    if (user.role !== "student") {
      sendError(response, 403, "只有学生可管理自己的错题。", "FORBIDDEN");
      return true;
    }
    const id = positiveId(wrongRoute[1]);
    const notFound = () => sendError(response, 404, "没有找到属于当前账号的错题。", "NOT_FOUND");
    if (!wrongRoute[1] && request.method === "GET") {
      sendJson(response, 200, { items: await wrongbook.list(user.id) });
    } else if (!wrongRoute[1] && request.method === "POST") {
      const input = parseWrongQuestion(await readJson(request));
      if (input.error) sendError(response, 400, input.error, "VALIDATION_ERROR");
      else {
        const result = await wrongbook.add(user.id, input);
        if (result?.item) sendJson(response, result.created ? 201 : 200, result);
        else sendError(response, 404, "没有找到属于当前账号的已完成问答。", "QA_NOT_FOUND");
      }
    } else if (id && !wrongRoute[2] && request.method === "GET") {
      const item = await wrongbook.detail(user.id, id);
      if (item) sendJson(response, 200, { item }); else notFound();
    } else if (id && !wrongRoute[2] && request.method === "DELETE") {
      if (await wrongbook.remove(user.id, id)) sendJson(response, 200, { ok: true }); else notFound();
    } else if (id && wrongRoute[2] && request.method === "POST") {
      const input = parseWrongReview(await readJson(request));
      if (!input) sendError(response, 400, "复习结果不正确。", "VALIDATION_ERROR");
      else {
        const { changed, item } = await wrongbook.review(user.id, id, input);
        if (!item) notFound();
        else if (!changed) sendError(response, 409, "复习状态已更新，请重新打开这道错题。", "REVIEW_CONFLICT");
        else sendJson(response, 200, { item });
      }
    } else notFound();
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/admin/documents") {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const rows = parseRows(
      await runMysql(
        `SELECT id, name, file_type, stage, subject, size_bytes, chunk_count, status, COALESCE(error_message, ''), DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s'), DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s'), vector_completed, vector_attempts, COALESCE(vector_model, ''), COALESCE(vector_dimensions, 0), COALESCE(vector_generation, '') FROM knowledge_documents ORDER BY created_at DESC;`,
        { database: dbConfig.database }
      )
    );
    sendJson(response, 200, { ok: true, documents: rows.map(documentFromRow) });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/admin/documents") {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const input = parseDocumentInput(await readJson(request));
    if (input.message) {
      sendError(response, 400, input.message, "VALIDATION_ERROR");
      return true;
    }
    const chunks = splitDocumentPages(input);
    if (!chunks.length) {
      sendError(response, 400, "没有切分出可用文本块。", "DOCUMENT_EMPTY");
      return true;
    }
    const inserted = await runMysql(
      `INSERT INTO knowledge_documents (uploader_id, name, file_type, stage, subject, size_bytes, extracted_text, chunk_count, status) VALUES (${Number(user.id)}, ${sqlString(input.name)}, ${sqlString(input.fileType)}, ${sqlString(input.stage)}, ${sqlString(input.subject)}, ${input.sizeBytes}, ${sqlString(input.text)}, ${chunks.length}, 'pending_vector'); SELECT LAST_INSERT_ID();`,
      { database: dbConfig.database }
    );
    const documentId = Number(parseRows(inserted).at(-1)?.[0] || 0);
    if (!documentId) throw new Error("文档记录创建失败。");
    try {
      const values = chunks.map(
        (chunk, index) => `(${documentId}, ${index + 1}, ${sqlString(chunk.title)}, ${sqlString(chunk.content)}, ${chunk.charCount}, ${chunk.tokenCount}, ${chunk.pageNumber ?? "NULL"})`
      );
      await runMysql(
        `INSERT INTO knowledge_chunks (document_id, chunk_index, title, content, char_count, token_count, page_number) VALUES ${values.join(",")};`,
        { database: dbConfig.database }
      );
    } catch (error) {
      await runMysql(`DELETE FROM knowledge_documents WHERE id = ${documentId} LIMIT 1;`, { database: dbConfig.database });
      throw error;
    }
    await knowledgeService.enqueue(documentId);
    knowledgeService.invalidate();
    sendJson(response, 201, {
      ok: true,
      document: {
        id: documentId,
        name: input.name,
        fileType: input.fileType,
        stage: input.stage,
        subject: input.subject,
        sizeBytes: input.sizeBytes,
        chunkCount: chunks.length,
        status: "pending_vector",
        vectorCompleted: 0,
        vectorAttempts: 0,
        errorMessage: null,
        createdAt: new Date().toISOString().slice(0, 19).replace("T", " "),
        updatedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
        chunks: chunks.map((chunk, index) => ({ id: `new-${index + 1}`, index: index + 1, ...chunk }))
      }
    });
    return true;
  }

  const vectorizeMatch = url.pathname.match(/^\/api\/admin\/documents\/(\d+)\/vectorize$/);
  if (request.method === "POST" && vectorizeMatch) {
    if (!requireAdmin(request, response)) return true;
    const task = await knowledgeService.enqueue(Number(vectorizeMatch[1]));
    sendJson(response, 202, { ok: true, ...task });
    return true;
  }

  const documentChunksMatch = url.pathname.match(/^\/api\/admin\/documents\/(\d+)\/chunks$/);
  if (request.method === "GET" && documentChunksMatch) {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const documentId = Number(documentChunksMatch[1]);
    const rows = parseRows(
      await runMysql(
        `SELECT id, chunk_index, HEX(title), HEX(content), char_count, token_count, page_number FROM knowledge_chunks WHERE document_id = ${documentId} ORDER BY chunk_index ASC;`,
        { database: dbConfig.database }
      )
    );
    sendJson(response, 200, {
      ok: true,
      chunks: rows.map((row) => ({
        id: Number(row[0]),
        index: numberValue(row[1]),
        title: decodeHex(row[2]) || "未命名片段",
        content: decodeHex(row[3]) || "",
        charCount: numberValue(row[4]),
        tokenCount: numberValue(row[5]),
        pageNumber: numberValue(row[6]) || null
      }))
    });
    return true;
  }

  const documentDeleteMatch = url.pathname.match(/^\/api\/admin\/documents\/(\d+)$/);
  if (request.method === "DELETE" && documentDeleteMatch) {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const documentId = Number(documentDeleteMatch[1]);
    const existing = await runMysql(
      `SELECT id FROM knowledge_documents WHERE id = ${documentId} LIMIT 1;`,
      { database: dbConfig.database }
    );
    if (!existing.trim()) {
      sendError(response, 404, "文档不存在或已删除。", "NOT_FOUND");
      return true;
    }
    knowledgeService.cancel(documentId);
    await runMysql(`DELETE FROM knowledge_documents WHERE id = ${documentId} LIMIT 1;`, { database: dbConfig.database });
    sendJson(response, 200, { ok: true, documentId });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/admin/dashboard") {
    const user = requireAdmin(request, response);
    if (!user) return true;
    const data = await getDashboardData();
    sendJson(response, 200, { ok: true, data });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/ai/image-question/transcribe") {
    const user = requireSessionUser(request, response, "请先登录后识别题图。");
    if (!user) return true;
    const { image } = (await readJson(request)) || {};
    if (!validateQuestionImage(image)) {
      sendError(response, 400, "请选择不超过 5 MB 的 PNG、JPG 或 WebP 题图。", "IMAGE_FORMAT");
      return true;
    }
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    if (response.destroyed) return true;
    try {
      const result = await transcribeQuestionImage(image, {
        pythonBin: agentPythonBin, bridgePath: path.join(rootDir, "image_question_bridge.py"),
        projectDir: agentProjectDir, signal: controller.signal
      });
      sendJson(response, 200, { ok: true, ...result });
    } catch (error) {
      if (!controller.signal.aborted) sendError(response, error.statusCode || 502, error.message, error.code || "IMAGE_SERVICE");
    }
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/ai/chat/stream") {
    const user = getSessionUser(request);
    if (!user) {
      sendError(response, 401, "请先登录后再提问。", "UNAUTHENTICATED");
      return true;
    }
    const body = await readJson(request);
    const context = { ...body, retrieveDocs: [] };
    let saveAnswer = null;
    if (body?.recordId != null) {
      const recordId = positiveId(body.recordId);
      const [row] = recordId ? parseRows(await runMysql(
        `SELECT HEX(question_text), HEX(stage), HEX(subject), HEX(mode), HEX(session_id), HEX(source_snapshot) FROM qa_records WHERE id = ${recordId} AND user_id = ${Number(user.id)} LIMIT 1;`,
        { database: dbConfig.database }
      )) : [];
      if (!row) {
        sendError(response, 404, "没有找到属于当前账号的问答记录。", "NOT_FOUND");
        return true;
      }
      const [message, stage, subject, mode, threadId] = row.slice(0, 5).map(decodeHex);
      Object.assign(context, { message, stage, subject, mode, threadId, retrieveDocs: decodeSourceSnapshot(row[5]) ?? [] });
      saveAnswer = (answer, status) => updateAnswerRecord(user.id, recordId, answer, status);
    }
    await streamAgentAnswer(response, context, user, saveAnswer);
    return true;
  }

  if (request.method !== "POST") return false;

  if (url.pathname === "/api/auth/register") {
    const body = await readJson(request);
    const input = validateAuthInput(body, { register: true });
    if (input.message) {
      sendError(response, 400, input.message, "VALIDATION_ERROR");
      return true;
    }

    const existing = await findUserByAccount(input.account);
    if (existing) {
      sendError(response, 409, "这个账号已经注册，请更换账号。", "ACCOUNT_EXISTS");
      return true;
    }

    const passwordHash = await hashPassword(input.password);
    await runMysql(
      `INSERT INTO users (account, password_hash, role, display_name, grade, class_name) VALUES (${sqlString(input.account)}, ${sqlString(passwordHash)}, ${sqlString(input.role)}, ${sqlString(input.name)}, ${sqlString(input.grade)}, ${sqlString(input.role === "student" ? "待设置" : "")});`,
      { database: dbConfig.database }
    );
    const created = await findUserByAccount(input.account);
    const user = publicUser(created);
    const token = createSession(user);
    sendJson(response, 201, { ok: true, user }, { "Set-Cookie": sessionCookie(token) });
    return true;
  }

  if (url.pathname === "/api/auth/login") {
    const body = await readJson(request);
    const input = validateAuthInput(body);
    if (input.message) {
      sendError(response, 400, input.message, "VALIDATION_ERROR");
      return true;
    }

    const row = await findUserByAccount(input.account);
    if (!row || !(await verifyPassword(input.password, row[6]))) {
      sendError(response, 401, "账号或密码不正确。", "INVALID_CREDENTIALS");
      return true;
    }
    if (body.role && body.role !== row[2]) {
      sendError(
        response,
        403,
        row[2] === "student" ? "该账号是学生账号，请切换到学生端入口。" : "该账号是教师 / 管理员账号，请切换到后台入口。",
        "ROLE_MISMATCH"
      );
      return true;
    }

    await runMysql(`UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ${Number(row[0])};`, {
      database: dbConfig.database
    });
    const user = publicUser(row);
    const token = createSession(user);
    sendJson(response, 200, { ok: true, user }, { "Set-Cookie": sessionCookie(token) });
    return true;
  }

  return false;
}

function describeAgentFailure(stderr) {
  const message = String(stderr || "");
  if (/WinError 10013|访问套接字/i.test(message)) {
    return "AI 模型网络连接被系统拒绝，请检查外网权限、代理或 Windows 防火墙设置。";
  }
  if (/timeout|timed out|APITimeoutError/i.test(message)) return "AI 请求超时，请稍后重试。";
  if (/ConnectError|Connection error/i.test(message)) return "AI 模型连接失败，请检查网络或稍后重试。";
  if (/RateLimitError|status code:? 429/i.test(message)) return "AI 服务请求过多，请稍后重试。";
  if (/401|403|invalid_api_key|Incorrect API key|AuthenticationError|Unauthorized/i.test(message)) {
    return "AI 模型鉴权失败，请检查 LangChain 项目 .env 中的 DashScope API Key。";
  }
  if (/model_not_found|未找到模型|404/i.test(message)) {
    return "AI 模型不存在或当前账号无权访问，请检查模型名称和 DashScope 配置。";
  }
  if (/ModuleNotFoundError|ImportError|No module named/i.test(message)) {
    return "AI Python 环境缺少依赖，请确认 LangChain 项目的虚拟环境已安装全部依赖。";
  }
  return "AI 服务暂时不可用，请确认 LangChain agent、模型配置和网络连接正常。";
}

function isRetryableAgentFailure(stderr) {
  const detail = String(stderr || "");
  if (/WinError 10013|访问套接字|AuthenticationError|invalid_api_key|ModuleNotFoundError|ImportError|ENOENT|model_not_found/i.test(detail)) return false;
  const report = detail.split(/\r?\n/).find((line) => line.startsWith("FAILURE:"));
  if (report) {
    try { return JSON.parse(report.slice(8)).retryable === true; } catch { return false; }
  }
  return /ConnectError|Connection error|timed out|timeout|temporarily unavailable|连接被重置|RateLimitError|InternalServerError/i.test(detail);
}

function streamAgentAnswer(response, body, user, saveAnswer = null) {
  return new Promise((resolve) => {
    let child = null;
    let attempt = 0;
    let answerStarted = false;
    let settled = false;
    let responseClosed = false;
    let retryTimer = null;
    let attemptTimer = null;
    let toolStarted = false;
    let answer = "";

    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });

    const writeEvent = (event) => {
      if (!responseClosed && !response.writableEnded) response.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(retryTimer);
      clearTimeout(attemptTimer);
      if (!response.writableEnded) response.end();
      resolve();
    };

    const finalize = async (status, errorEvent) => {
      let saved = false;
      if (saveAnswer) {
        const content = errorEvent
          ? `### 暂时无法回答\n\n${errorEvent.message}${answer ? `\n\n### 已生成的部分内容\n\n${answer}` : ""}`
          : answer;
        try {
          await saveAnswer(content, status);
          saved = true;
        } catch (error) {
          console.error("保存问答失败:", error.code || error.name);
        }
      }
      if (errorEvent) writeEvent(errorEvent);
      writeEvent({ type: "done", saved });
      finish();
    };

    const launch = () => {
      if (responseClosed || settled) return;
      let stdoutBuffer = "";
      let stderr = "";
      let finished = false;
      let childErrored = false;
      let timedOut = false;
      child = spawn(agentPythonBin, [agentBridgePath], {
        cwd: path.join(agentProjectDir, "app"),
        windowsHide: true,
        env: { ...process.env, ZXB_AGENT_PROJECT_DIR: agentProjectDir }
      });

      child.stdout.setEncoding("utf8");
      attemptTimer = setTimeout(() => {
        timedOut = true;
        stderr += "\nAgent request timeout";
        child.kill();
      }, agentAttemptTimeoutMs);
      child.stderr.setEncoding("utf8");
      const consumeLines = (lines) => {
        for (const line of lines) {
          if (!line.startsWith("DATA:")) continue;
          try {
            const event = JSON.parse(line.slice(5));
            if (event.type === "chunk" && typeof event.content === "string" && event.content) {
              answerStarted = true;
              answer += event.content;
              writeEvent(event);
            }
            if (event.type === "tool_started") toolStarted = true;
            if (event.type === "done") finished = true;
          } catch (error) {
            stderr += `Invalid bridge event: ${error.message}\n`;
          }
        }
      };
      child.stdout.on("data", (chunk) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || "";
        consumeLines(lines);
      });
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.stdin.on("error", (error) => {
        stderr += `\nAgent stdin: ${error.code || error.message}`;
      });
      child.on("error", (error) => {
        childErrored = true;
        stderr += `${error.code || "AGENT_PROCESS_ERROR"}: ${error.message}`;
      });
      child.on("close", (code) => {
        clearTimeout(attemptTimer);
        if (responseClosed || settled) return;
        if (stdoutBuffer) consumeLines([stdoutBuffer]);
        if (!timedOut && code === 0 && finished && answer.trim()) {
          if (!agentHealthPromise) {
            agentHealth.status = "healthy";
            agentHealth.message = "Agent 已就绪。";
            agentHealth.error = null;
            agentHealth.checkedAt = new Date().toISOString();
          }
          void finalize("completed");
          return;
        }

        const canRetry = !answerStarted && !toolStarted && attempt < agentMaxRetries && !childErrored && isRetryableAgentFailure(stderr);
        if (canRetry) {
          attempt += 1;
          const delay = Math.min(4000, 800 * 2 ** (attempt - 1));
          writeEvent({
            type: "retrying",
            attempt,
            maxRetries: agentMaxRetries,
            message: `AI 连接暂时失败，${delay / 1000} 秒后自动重试（第 ${attempt}/${agentMaxRetries} 次）。`
          });
          console.log(`Agent 临时连接失败，自动重试 ${attempt}/${agentMaxRetries}，用户 ${user.id}`);
          retryTimer = setTimeout(launch, delay);
          return;
        }

        const errorEvent = {
          type: "error",
          message: describeAgentFailure(stderr),
          attempts: attempt + 1,
          partial: answerStarted
        };
        if (!agentHealthPromise) {
          agentHealth.status = "unhealthy";
          agentHealth.message = describeAgentFailure(stderr);
          agentHealth.error = agentHealth.message;
          agentHealth.checkedAt = new Date().toISOString();
        }
        console.error(`Agent bridge exited with code ${code} for user ${user.id} after ${attempt + 1} attempt(s):`, stderr.trim());
        void finalize("failed", errorEvent);
      });
      child.stdin.end(
        JSON.stringify({
          message: body.message,
          image: body.image,
          stage: body.stage,
          subject: body.subject,
          mode: body.mode,
          retrieveDocs: body.retrieveDocs,
          resume: attempt > 0,
          threadId: `user-${user.id}-${body.threadId || "web-session"}`
        })
      );
    };

    response.on("close", () => {
      responseClosed = true;
      if (child && !child.killed) child.kill();
      finish();
    });
    launch();
  });
}

const publicFiles = new Set(["/index.html", "/styles.css", "/app.js", "/rag-evaluation-ui.js", "/answer-evaluation-ui.js", "/practice-ui.js", "/assets/rag-i01.png", "/assets/rag-i02.png", "/favicon.png", "/assets/logo-192.png", "/assets/logo-512.png"]);

function serveStatic(request, response, url) {
  let requestedPath = decodeURIComponent(url.pathname);
  if (requestedPath === "/") requestedPath = "/index.html";
  if (!publicFiles.has(requestedPath)) {
    sendError(response, 404, "静态文件不存在。", "NOT_FOUND");
    return;
  }
  const filePath = path.join(rootDir, requestedPath);

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    const contentTypes = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".ico": "image/x-icon"
    };
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(rootDir, "schema.sql"), "utf8");
  await runMysql(schema);
  await ensureAnalyticsColumns();
  await ensureKnowledgeColumns();
  const demoUsers = [
    { account: "xiaoming", name: "李小明", role: "student", grade: "初二", className: "3 班" },
    { account: "teacher", name: "周老师", role: "admin", grade: "", className: "数学教师 / 管理员" }
  ];
  for (const demo of demoUsers) {
    const passwordHash = await hashPassword("123456");
    await runMysql(
      `INSERT IGNORE INTO users (account, password_hash, role, display_name, grade, class_name) VALUES (${sqlString(demo.account)}, ${sqlString(passwordHash)}, ${sqlString(demo.role)}, ${sqlString(demo.name)}, ${sqlString(demo.grade)}, ${sqlString(demo.className)});`,
      { database: dbConfig.database }
    );
  }
}

async function ensureAnalyticsColumns() {
  const columns = [
    ["answer_text", "LONGTEXT NULL"],
    ["answer_status", "ENUM('pending', 'completed', 'failed') NOT NULL DEFAULT 'pending'"],
    ["answered_at", "TIMESTAMP NULL DEFAULT NULL"],
    ["source_snapshot", "JSON NULL"]
  ];
  for (const [name, definition] of columns) {
    const exists = await runMysql(
      `SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ${sqlString(dbConfig.database)} AND TABLE_NAME = 'qa_records' AND COLUMN_NAME = ${sqlString(name)};`
    );
    if (Number(exists.trim()) === 0) {
      await runMysql(`ALTER TABLE qa_records ADD COLUMN ${name} ${definition};`, { database: dbConfig.database });
    }
  }
}

async function ensureKnowledgeColumns() {
  const definitions = [
    ["vector_job_id", "VARCHAR(36) NULL"],
    ["vector_generation", "VARCHAR(36) NULL"],
    ["vector_completed", "INT UNSIGNED NOT NULL DEFAULT 0"],
    ["vector_attempts", "INT UNSIGNED NOT NULL DEFAULT 0"],
    ["vector_model", "VARCHAR(128) NULL"],
    ["vector_dimensions", "INT UNSIGNED NULL"]
  ];
  const existing = parseRows(await runMysql(`SELECT COLUMN_NAME, COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ${sqlString(dbConfig.database)} AND TABLE_NAME = 'knowledge_documents';`));
  const columns = new Map(existing);
  for (const [name, definition] of definitions) {
    if (!columns.has(name)) await runMysql(`ALTER TABLE knowledge_documents ADD COLUMN ${name} ${definition};`, { database: dbConfig.database });
  }
  if (!columns.get("status")?.includes("vectorizing")) {
    await runMysql("ALTER TABLE knowledge_documents MODIFY status ENUM('pending_vector', 'vectorizing', 'vectorized', 'failed') NOT NULL DEFAULT 'pending_vector';", { database: dbConfig.database });
  }
  const pageColumn = await runMysql(
    `SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ${sqlString(dbConfig.database)} AND TABLE_NAME = 'knowledge_chunks' AND COLUMN_NAME = 'page_number';`
  );
  if (Number(pageColumn.trim()) === 0) {
    await runMysql("ALTER TABLE knowledge_chunks ADD COLUMN page_number INT UNSIGNED NULL;", { database: dbConfig.database });
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      const handled = await handleApi(request, response, url);
      if (!handled) sendError(response, 404, "接口不存在。", "NOT_FOUND");
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendError(response, 405, "请求方法不支持。", "METHOD_NOT_ALLOWED");
      return;
    }
    serveStatic(request, response, url);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) sendError(response, error.statusCode || 500, error.message || "服务器暂时不可用。", "SERVER_ERROR");
    else response.end();
  }
});

initializeDatabase()
  .then(() => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`知学伴服务已启动: http://localhost:${port}`);
      console.log(`MySQL 数据库: ${dbConfig.database}@${dbConfig.host}:${dbConfig.port}`);
      knowledgeService.initialize().catch((error) => console.error("向量任务恢复失败:", error.message));
      refreshAgentHealth().then((health) => {
        const level = health.status === "healthy" ? "已就绪" : "不可用";
        console.log(`Agent 启动健康检查: ${level} (${health.durationMs || 0}ms) - ${health.message}`);
        if (health.status !== "healthy" && health.error) console.error("Agent 健康检查详情:", health.error);
      });
    });
  })
  .catch((error) => {
    console.error("数据库初始化失败:", error.message);
    process.exitCode = 1;
  });

process.on("SIGINT", () => server.close(() => process.exit(0)));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
