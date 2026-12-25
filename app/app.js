const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  role: "student",
  registerRole: "student",
  authMode: "login",
  authPending: false,
  authenticated: false,
  currentView: "qa",
  stage: "初中",
  subject: "数学",
  mode: "explain",
  inputMode: "text",
  imageQuestion: null,
  currentSessionId: "s1",
  streaming: false,
  historyLoading: false,
  historyError: "",
  activeDocId: null,
  activeChunkId: null,
  agentHealth: {
    status: "checking",
    message: "正在检查 AI 服务"
  },
  dashboard: {
    loading: false,
    loaded: false,
    attempted: false,
    error: null,
    data: null
  },
  user: {
    student: { name: "李小明", account: "xiaoming", grade: "初二", className: "3 班" },
    admin: { name: "周老师", account: "teacher", title: "数学教师 / 管理员" }
  },
  sessions: [
    {
    id: "s1",
      title: "开始你的学习会话",
      stage: "初中",
      subject: "数学",
      updatedAt: "准备开始",
      messages: []
    },
    {
      id: "s2",
      title: "英语阅读主旨题",
      stage: "初中",
      subject: "英语",
      updatedAt: "昨天 20:13",
      messages: [
        { id: "m3", role: "user", type: "text", content: "阅读理解怎么快速判断主旨大意？" }
      ]
    },
    {
      id: "s3",
      title: "古诗词意象分析",
      stage: "小学",
      subject: "语文",
      updatedAt: "周一 18:06",
      messages: [
        { id: "m4", role: "user", type: "text", content: "怎么理解诗里的月亮意象？" }
      ]
    }
  ],
  favorites: [
    {
      id: "f1",
      title: "一次函数里 k 的意义",
      subject: "数学",
      stage: "初中",
      answer: "k 表示 x 每增加 1 时 y 的变化量，决定函数图像的上升或下降方向。",
      createdAt: "今天 15:24"
    },
    {
      id: "f2",
      title: "英语主旨题定位",
      subject: "英语",
      stage: "初中",
      answer: "先看首尾段，再关注转折词后的观点句，最后用排除法筛掉细节项。",
      createdAt: "昨天 21:02"
    }
  ],
  wrongbook: newWrongbookState(),
  docs: []
};

const subjects = ["语文", "数学", "英语", "物理", "化学", "生物", "历史", "地理"];
const stages = ["小学", "初中"];
const imageQuestionMaxLength = 4000;

/* ============ 语音朗读 / 语音输入（浏览器原生能力，零后端零成本） ============ */
const speechState = {
  messageId: null,      // 正在朗读的消息 id
  chunks: [],           // 分段后的朗读文本
  index: 0,             // 当前段序号
  utterances: []        // 当前已创建的 utterance（用于停止）
};
const voiceInputState = {
  recognition: null,    // 当前语音识别实例
  active: false,        // 是否正在聆听
  baseText: ""          // 开始识别前输入框里的文字
};

function speechSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

function voiceInputSupported() {
  return typeof window !== "undefined" && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

// 把 Markdown + LaTeX 回答清洗成适合朗读的纯文本
function answerToSpeechText(markdown) {
  let text = String(markdown || "");
  // 去掉代码块，保留一句提示
  text = text.replace(/```[\s\S]*?```/g, "，下面是一段代码，请看屏幕，");
  // 行内代码去反引号
  text = text.replace(/`([^`]+)`/g, "$1");
  // 图片去掉、链接保留文字
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Markdown 标题、列表、引用、分隔线标记
  text = text.replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/^\s*([-*_])\1{2,}\s*$/gm, "");
  // 加粗 / 斜体 / 删除线
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");
  // 表格分隔行、管道符
  text = text.replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "").replace(/\|/g, "，");
  // LaTeX：块公式 $$...$$、\[...\] 与行内 $...$
  text = text.replace(/\$\$[\s\S]*?\$\$/g, (m) => `，${latexToSpeech(m.slice(2, -2))}，`);
  text = text.replace(/\\\[[\s\S]*?\\\]/g, (m) => `，${latexToSpeech(m.slice(2, -2))}，`);
  text = text.replace(/\$([^$\n]+)\$/g, (m, inner) => `，${latexToSpeech(inner)}，`);
  // HTML 实体与常见符号读法
  text = text.replace(/&nbsp;/g, " ").replace(/&lt;/g, "小于").replace(/&gt;/g, "大于").replace(/&amp;/g, "和");
  text = text.replace(/×/g, " 乘以 ").replace(/÷/g, " 除以 ").replace(/≤/g, " 小于等于 ")
    .replace(/≥/g, " 大于等于 ").replace(/≠/g, " 不等于 ").replace(/°/g, " 度 ");
  // 空白收敛成停顿：换行→逗号，连续标点合并
  text = text.replace(/[ \t]+/g, " ")
    .replace(/\r/g, "")
    .replace(/\n+/g, "，")
    .replace(/，{2,}/g, "，")
    .replace(/^[，、\s]+|[，、\s]+$/g, "");
  return text;
}

// 把一段 LaTeX 表达式转成大致可读的中文；复杂公式直接读成提示
function latexToSpeech(expr) {
  let s = String(expr || "");
  // 矩阵、分段函数等复杂环境不硬读，直接给提示
  if (/\\(begin|end)\{|\\cases|\\matrix|\\array/.test(s)) return "这里有一个复杂公式，请看屏幕";
  s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$1 除以 $2");
  s = s.replace(/\\sqrt\{([^{}]+)\}/g, "根号 $1");
  s = s.replace(/\{([^{}]+)\}\^([^{}]+)/g, "$1 的 $2 次方");
  s = s.replace(/\^\{([^{}]+)\}/g, "的 $1 次方").replace(/\^(\d)/g, "的 $1 次方");
  s = s.replace(/_\{([^{}]+)\}/g, "下标 $1").replace(/_(\d)/g, "下标 $1");
  const greek = {
    "\\alpha": "阿尔法", "\\beta": "贝塔", "\\gamma": "伽马", "\\delta": "德尔塔",
    "\\theta": "西塔", "\\lambda": "兰姆达", "\\mu": "缪", "\\pi": "派", "\\sigma": "西格玛"
  };
  Object.entries(greek).forEach(([key, value]) => { s = s.split(key).join(value); });
  s = s.replace(/\\times/g, "乘以").replace(/\\div/g, "除以").replace(/\\pm/g, "正负")
    .replace(/\\leq/g, "小于等于").replace(/\\geq/g, "大于等于").replace(/\\neq/g, "不等于")
    .replace(/\\cdot/g, "乘以").replace(/\\circ/g, "度")
    .replace(/\\left|\\right|\\quad|\\qquad|\\displaystyle|\\text|\\mathrm/g, "")
    .replace(/\\%/g, "%").replace(/\\,/g, " ").replace(/\\;/g, " ");
  // 残留太多未知命令，就别硬读了
  if ((s.match(/\\[a-zA-Z]+/g) || []).length > 2) return "这里有一个数学公式，请看屏幕";
  s = s.replace(/\\[a-zA-Z]+/g, "").replace(/[{}]/g, "")
    .replace(/=/g, " 等于 ").replace(/\+/g, " 加 ").replace(/-/g, " 减 ")
    .replace(/</g, " 小于 ").replace(/>/g, " 大于 ");
  return s.replace(/\s+/g, " ").trim() || "这里有一个数学公式，请看屏幕";
}

// 按句切成小段，避免 Chrome 长文本读一半停住
function splitSpeechChunks(text, maxLength = 110) {
  const pieces = String(text || "").match(/[^。！？；!?;\n]+[。！？；!?;\n]*/g) || [];
  const chunks = [];
  let current = "";
  pieces.forEach((piece) => {
    const part = piece.trim();
    if (!part) return;
    if (current && (current + part).length > maxLength) {
      chunks.push(current);
      current = part;
    } else {
      current += part;
    }
    // 单个超长句再按逗号拆
    if (current.length > maxLength) {
      const subs = current.match(/[^，,]+[，,]*/g) || [current];
      let sub = "";
      subs.forEach((item) => {
        if (sub && (sub + item).length > maxLength) { chunks.push(sub); sub = item; }
        else sub += item;
      });
      current = sub;
    }
  });
  if (current.trim()) chunks.push(current.trim());
  return chunks.length ? chunks : [String(text || "").slice(0, maxLength)];
}

function pickChineseVoice() {
  const voices = window.speechSynthesis.getVoices() || [];
  return voices.find((v) => /zh[-_]?CN/i.test(v.lang) && /Xiaoxiao|晓晓|Yunxi|云希|Huihui|慧慧/i.test(v.name))
    || voices.find((v) => /zh[-_]?CN/i.test(v.lang))
    || voices.find((v) => /zh/i.test(v.lang)) || null;
}

function stopSpeaking() {
  speechState.chunks = [];
  speechState.index = 0;
  speechState.utterances = [];
  speechState.messageId = null;
  if (speechSupported()) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  $$("[data-action='speak-answer']").forEach((button) => {
    button.classList.remove("is-speaking");
    const label = $("span", button);
    if (label) label.textContent = "朗读";
  });
}

function speakNextChunk() {
  if (!speechState.messageId || speechState.index >= speechState.chunks.length) {
    stopSpeaking();
    return;
  }
  const text = speechState.chunks[speechState.index];
  speechState.index += 1;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.95;   // 面向小学生，语速稍慢
  utterance.pitch = 1;
  utterance.volume = 1;
  const voice = pickChineseVoice();
  if (voice) utterance.voice = voice;
  utterance.onend = () => {
    if (speechState.messageId) speakNextChunk();
  };
  utterance.onerror = (event) => {
    // interrupted 多为主动 cancel，属正常
    if (event.error === "interrupted" || event.error === "canceled") return;
    stopSpeaking();
  };
  speechState.utterances.push(utterance);
  window.speechSynthesis.speak(utterance);
}

function toggleSpeak(messageId) {
  if (!speechSupported()) {
    toast("当前浏览器不支持语音朗读，请用 Chrome 或 Edge 打开。");
    return;
  }
  if (speechState.messageId === messageId) { stopSpeaking(); return; }
  stopSpeaking();
  const message = findMessage(messageId);
  if (!message || !message.content) return;
  const text = answerToSpeechText(message.content);
  if (!text) { toast("这条回答没有可朗读的内容。"); return; }
  // 部分浏览器/环境没有安装中文语音包，先探测并给出明确提示
  const voices = window.speechSynthesis.getVoices() || [];
  if (voices.length === 0) {
    toast("浏览器还没加载语音包，请稍等几秒再点朗读；若一直如此，请换 Chrome 或 Edge。");
    return;
  }
  speechState.chunks = splitSpeechChunks(text);
  speechState.index = 0;
  speechState.messageId = messageId;
  const button = $(`[data-action='speak-answer'][data-message-id='${messageId}']`);
  if (button) {
    button.classList.add("is-speaking");
    const label = $("span", button);
    if (label) label.textContent = "停止";
  }
  speakNextChunk();
}

function stopVoiceInput() {
  if (voiceInputState.recognition) {
    try { voiceInputState.recognition.stop(); } catch {}
    try { voiceInputState.recognition.abort(); } catch {}
    voiceInputState.recognition = null;
  }
  voiceInputState.active = false;
  const button = $("[data-action='voice-input']");
  if (button) {
    button.classList.remove("is-listening");
    const label = $("span", button);
    if (label) label.textContent = "语音输入";
  }
}

function toggleVoiceInput() {
  if (!voiceInputSupported()) {
    toast("当前浏览器不支持语音输入，请用电脑版 Chrome 或 Edge 打开。");
    return;
  }
  // 麦克风属安全上下文能力：公网 HTTP 下浏览器会静默禁用，先明确提示
  if (window.isSecureContext === false) {
    toast("语音输入需要 HTTPS 才能用；当前是 HTTP，请改用键盘输入，或让管理员配置 HTTPS 域名。");
    return;
  }
  if (voiceInputState.active) { stopVoiceInput(); return; }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognition = new Recognition();
  recognition.lang = "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = true;   // 边说边出字
  recognition.maxAlternatives = 1;
  const input = $("#question-input");
  voiceInputState.baseText = input ? input.value.trim() : "";
  recognition.onstart = () => {
    voiceInputState.active = true;
    const button = $("[data-action='voice-input']");
    if (button) {
      button.classList.add("is-listening");
      const label = $("span", button);
      if (label) label.textContent = "聆听中";
    }
    toast("正在听，请说出你的问题…");
  };
  recognition.onresult = (event) => {
    let interim = "";
    let final = "";
    Array.from(event.results).forEach((result, index) => {
      if (index < event.resultIndex) return;
      if (result.isFinal) final += result[0].transcript;
      else interim += result[0].transcript;
    });
    const heard = (final || interim).replace(/[。！？!?]+$/, "");
    const field = $("#question-input");
    if (!field) return;
    field.value = voiceInputState.baseText ? `${voiceInputState.baseText}${heard}` : heard;
    if (final) voiceInputState.baseText = field.value.trim();
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  recognition.onerror = (event) => {
    stopVoiceInput();
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      toast("需要麦克风权限才能语音输入，请在浏览器地址栏允许麦克风。");
    } else if (event.error === "no-speech") {
      toast("没听清，请再说一次。");
    } else if (event.error !== "aborted") {
      toast("语音输入暂时不可用，请改用键盘输入。");
    }
  };
  recognition.onend = () => { stopVoiceInput(); };
  voiceInputState.recognition = recognition;
  try {
    recognition.start();
  } catch {
    stopVoiceInput();
    toast("无法启动语音输入，请检查麦克风权限。");
  }
}

const fallbackIcons = {
  "book-open": "📖",
  "layout-dashboard": "▦",
  "sparkles": "✦",
  "user-round": "👤",
  "lock-keyhole": "⌕",
  eye: "◉",
  info: "i",
  "arrow-up-right": "↗",
  "arrow-left": "←",
  "message-square-text": "□",
  "message-circle-more": "…",
  "heart": "♡",
  "notebook-pen": "✎",
  history: "↺",
  "flask-conical": "∿",
  play: "▶",
  "rotate-ccw": "↶",
  "file-text": "▤",
  chart: "▥",
  users: "◎",
  plus: "+",
  trash: "×",
  menu: "☰",
  "log-out": "↩",
  upload: "⇧",
  send: "➤",
  image: "▧",
  mic: "🎤",
  "mic-off": "⊘",
  "volume-2": "🔊",
  "thumbs-up": "👍",
  "thumbs-down": "↓",
  bookmark: "☆",
  "bookmark-check": "★",
  "lightbulb": "!",
  "download": "⇩",
  "chart-no-axes-combined": "▥",
  "refresh-cw": "↻",
  "loader-circle": "◌",
  "file-warning": "!",
  "at-sign": "@",
  "graduation-cap": "▰",
  school: "⌂",
  "shield-check": "✓",
  "briefcase-business": "▣",
  check: "✓",
  pencil: "✎",
  "x": "×",
  search: "⌕",
  database: "▣",
  "eye": "◉"
};

document.addEventListener("DOMContentLoaded", async () => {
  bindLogin();
  hydrateIcons();
  // 语音包在部分浏览器异步加载，触发 voiceschanged 时预热一次列表
  if (speechSupported()) {
    try { window.speechSynthesis.getVoices(); } catch {}
    window.speechSynthesis.addEventListener?.("voiceschanged", () => {
      try { window.speechSynthesis.getVoices(); } catch {}
    });
  }
  loadAgentHealth();
  window.setInterval(loadAgentHealth, 30000);
  window.setInterval(() => {
    if (state.authenticated && state.role === "admin" && ["admin-docs", "admin-chunks"].includes(state.currentView)) loadAdminDocuments(true);
  }, 3000);
  await restoreAuthSession();
});

function hydrateIcons() {
  if (window.lucide) {
    window.lucide.createIcons();
    return;
  }

  $$("[data-lucide]").forEach((node) => {
    node.textContent = fallbackIcons[node.dataset.lucide] || "•";
  });
}

function bindLogin() {
  $$(".role-option").forEach((button) => {
    button.addEventListener("click", () => {
      state.role = button.dataset.loginRole;
      $$(".role-option").forEach((item) => item.classList.toggle("active", item === button));
      $("#login-account").value = state.role === "student" ? "xiaoming" : "teacher";
      $("#login-password").value = "123456";
      $(".login-submit span").textContent = state.role === "student" ? "进入学习空间" : "进入管理后台";
      clearAuthMessage();
    });
  });

  $$("[data-auth-mode]").forEach((button) => {
    button.addEventListener("click", () => setAuthMode(button.dataset.authMode));
  });

  $$(".register-role-option").forEach((button) => {
    button.addEventListener("click", () => {
      state.registerRole = button.dataset.registerRole;
      $$(".register-role-option").forEach((item) => item.classList.toggle("active", item === button));
      $("#register-grade").disabled = state.registerRole !== "student";
    });
  });

  $("[data-action='toggle-password']").addEventListener("click", () => {
    const input = $("#login-password");
    input.type = input.type === "password" ? "text" : "password";
  });

  $("[data-action='forgot-password']").addEventListener("click", () => {
    showAuthMessage("当前原型未接入短信找回密码，请联系教师 / 管理员重置账号。", false);
  });

  $("#login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitLogin();
  });

  $("#register-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitRegister();
  });
}

function setAuthMode(mode) {
  state.authMode = mode;
  $$("[data-auth-mode]").forEach((button) => button.classList.toggle("active", button.dataset.authMode === mode));
  $("#login-form").classList.toggle("hidden", mode !== "login");
  $("#register-form").classList.toggle("hidden", mode !== "register");
  clearAuthMessage();
  if (mode === "register") {
    $("#register-grade").disabled = state.registerRole !== "student";
    $("#register-name").focus();
  } else {
    $("#login-account").focus();
  }
}

function showAuthMessage(message, success = false) {
  const element = $("#auth-message");
  element.textContent = message;
  element.classList.toggle("success", success);
  element.classList.remove("hidden");
}

function clearAuthMessage() {
  const element = $("#auth-message");
  element.textContent = "";
  element.classList.add("hidden");
  element.classList.remove("success");
}

function setAuthPending(pending, formId) {
  state.authPending = pending;
  const form = $(formId);
  const submit = $("button[type='submit']", form);
  if (!submit) return;
  submit.disabled = pending;
  submit.querySelector("span").textContent = pending
    ? "正在验证..."
    : formId === "#login-form"
      ? state.role === "student"
        ? "进入学习空间"
        : "进入管理后台"
      : "创建账号并进入";
}

async function requestAuth(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "认证服务暂时不可用，请确认服务已启动。");
  return result;
}

function applyAuthenticatedUser(user) {
  const accountChanged = state.authUserId !== user.id;
  state.authUserId = user.id;
  state.authenticated = true;
  state.role = user.role === "admin" ? "admin" : "student";
  if (state.role === "student") {
    state.user.student = {
      name: user.name,
      account: user.account,
      grade: user.grade || "未设置年级",
      className: user.className || "待设置"
    };
    state.currentView = "qa";
    if (accountChanged) {
      state.sessions = [{ id: "s1", title: "开始你的学习会话", stage: "初中", subject: "数学", updatedAt: "准备开始", messages: [] }];
      state.currentSessionId = "s1";
      state.historyLoading = false;
      loadStudentAnswerRecords();
      loadWrongbook();
    }
  } else {
    state.user.admin = {
      name: user.name,
      account: user.account,
      title: user.className || "教师 / 管理员"
    };
    loadAdminDocuments();
    state.dashboard = { loading: false, loaded: false, attempted: false, error: null, data: null };
    state.currentView = "admin-docs";
  }
  $("#login-screen").classList.add("hidden");
  $("#workspace-screen").classList.remove("hidden");
  renderApp();
}

async function loadAgentHealth() {
  try {
    const response = await fetch("/api/health", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000) });
    const result = await response.json().catch(() => ({}));
    state.agentHealth = result.agent || {
      status: "unhealthy",
      message: "AI 服务状态读取失败"
    };
  } catch {
    state.agentHealth = {
      status: "unhealthy",
      message: "无法连接本地服务"
    };
  }
  const statusNode = $(".agent-health");
  if (statusNode) {
    statusNode.className = `agent-health ${state.agentHealth.status || "unknown"}`;
    statusNode.innerHTML = `<span class="agent-health-dot"></span><span>${escapeHtml(agentHealthLabel())}</span>`;
    statusNode.title = state.agentHealth.message || "AI 服务状态";
  }
}

function agentHealthLabel() {
  if (state.agentHealth.status === "healthy") return "AI 服务正常";
  if (state.agentHealth.status === "checking") return "AI 服务检查中";
  return "AI 服务暂不可用";
}

async function submitLogin() {
  if (state.authPending) return;
  const account = $("#login-account").value.trim();
  const password = $("#login-password").value;
  clearAuthMessage();
  setAuthPending(true, "#login-form");
  try {
    const result = await requestAuth("/api/auth/login", { account, password, role: state.role });
    applyAuthenticatedUser(result.user);
    toast(state.role === "student" ? "欢迎回来，开始提问吧。" : "已进入教师 / 管理后台。");
  } catch (error) {
    showAuthMessage(error.message);
  } finally {
    setAuthPending(false, "#login-form");
  }
}

async function submitRegister() {
  if (state.authPending) return;
  const payload = {
    name: $("#register-name").value.trim(),
    account: $("#register-account").value.trim(),
    password: $("#register-password").value,
    confirmPassword: $("#register-confirm-password").value,
    role: state.registerRole,
    grade: $("#register-grade").value
  };
  clearAuthMessage();
  setAuthPending(true, "#register-form");
  try {
    const result = await requestAuth("/api/auth/register", payload);
    applyAuthenticatedUser(result.user);
    toast("账号创建成功，欢迎加入知学伴。");
  } catch (error) {
    showAuthMessage(error.message);
  } finally {
    setAuthPending(false, "#register-form");
  }
}

async function restoreAuthSession() {
  try {
    const response = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (!response.ok) return;
    const result = await response.json();
    if (result.authenticated && result.user) applyAuthenticatedUser(result.user);
  } catch {
    showAuthMessage("认证服务尚未启动，请使用 npm start 启动本地服务。", false);
  }
}

function renderApp() {
  renderSidebar();
  renderTopbar();
  renderMain();
  hydrateIcons();
}

function renderSidebar() {
  const sidebar = $("#app-sidebar");
  const isStudent = state.role === "student";
  const navItems = isStudent
    ? [
        { id: "qa", label: "AI 知识答疑", icon: "message-square-text" },
        { id: "favorites", label: "问答收藏", icon: "heart" },
        { id: "wrongbook", label: "错题笔记本", icon: "notebook-pen" },
        { id: "history", label: "历史会话", icon: "history" }
      ]
    : [
        { id: "admin-docs", label: "知识库文档", icon: "file-text" },
        { id: "admin-chunks", label: "文档分块预览", icon: "database" },
        { id: "admin-dashboard", label: "统计看板", icon: "layout-dashboard" },
        { id: "admin-wrong", label: "学生错题汇总", icon: "notebook-pen" },
        { id: "admin-rag", label: "RAG 对照评测", icon: "flask-conical" },
        { id: "admin-answer-eval", label: "回答质量评测", icon: "clipboard-check" }
      ];

  const sessionsHtml = isStudent
    ? `
      <p class="sidebar-section-title">历史会话</p>
      <button class="ghost-button new-chat-btn" type="button" data-action="new-chat"><i data-lucide="plus"></i><span>新建会话</span></button>
      <ul class="session-list">
        ${state.sessions
          .map(
            (session) => `
          <li class="session-item ${session.id === state.currentSessionId ? "active" : ""}">
            <button class="text-button session-open" type="button" data-session-id="${session.id}">
              <span class="session-title">${escapeHtml(session.title)}</span>
              <span class="session-meta">${session.stage} · ${session.subject} · ${session.updatedAt}</span>
            </button>
            <button class="icon-button session-delete" type="button" data-delete-session="${session.id}" aria-label="删除会话" title="删除会话"><i data-lucide="trash"></i></button>
          </li>
        `
          )
          .join("")}
      </ul>`
    : "";

  sidebar.innerHTML = `
    <div class="sidebar-head">
      <div class="brand-lockup">
        <span class="brand-mark"><i data-lucide="sparkles"></i></span>
        <span>
          <strong>知学伴</strong>
          <small>${isStudent ? "STUDENT" : "ADMIN"}</small>
        </span>
      </div>
      <button class="icon-button mobile-close" type="button" data-action="close-sidebar" aria-label="关闭菜单" title="关闭菜单"><i data-lucide="x"></i></button>
    </div>
    <p class="sidebar-section-title">功能导航</p>
    <nav class="nav-list">
      ${navItems
        .map(
          (item) => `
        <button class="nav-item ${state.currentView === item.id ? "active" : ""}" type="button" data-view="${item.id}">
          <i data-lucide="${item.icon}"></i>
          <span>${item.label}</span>
        </button>`
        )
        .join("")}
    </nav>
    ${sessionsHtml}
    <div class="sidebar-user">
      <button class="profile-trigger" type="button" data-action="edit-profile" title="修改个人信息">
        <strong>${isStudent ? state.user.student.name : state.user.admin.name}</strong>
        <i data-lucide="pencil"></i>
      </button>
      <span>${isStudent ? `${state.user.student.grade} · ${state.user.student.className}` : state.user.admin.title}</span>
      <button class="text-button sidebar-logout" type="button" data-action="logout"><i data-lucide="log-out"></i><span>退出登录</span></button>
    </div>
  `;

  $$(".nav-item", sidebar).forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.view !== "qa") { stopSpeaking(); stopVoiceInput(); }
      state.currentView = button.dataset.view;
      $("#app-sidebar").classList.remove("open");
      renderApp();
    });
  });

  $$(".session-open", sidebar).forEach((button) => {
    button.addEventListener("click", () => {
      stopSpeaking();
      stopVoiceInput();
      state.currentSessionId = button.dataset.sessionId;
      state.currentView = "qa";
      $("#app-sidebar").classList.remove("open");
      renderApp();
    });
  });

  $$(".session-delete", sidebar).forEach((button) => {
    button.addEventListener("click", () => deleteSession(button.dataset.deleteSession));
  });

  const newChatButton = $("[data-action='new-chat']", sidebar);
  if (newChatButton) {
    newChatButton.addEventListener("click", createNewSession);
  }

  $("[data-action='logout']", sidebar).addEventListener("click", async () => {
    clearImageQuestion();
    state.wrongbook = newWrongbookState();
    resetRagEvaluation();
    resetAnswerEvaluation();
    closeModal();
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      // 认证服务不可用时也清理当前页面状态，避免卡在工作区。
    }
    state.authenticated = false;
    state.authUserId = null;
    state.streaming = false;
    $("#workspace-screen").classList.add("hidden");
    $("#login-screen").classList.remove("hidden");
    $("#app-sidebar").classList.remove("open");
    setAuthMode("login");
    clearAuthMessage();
  });

  $("[data-action='close-sidebar']", sidebar).addEventListener("click", () => {
    $("#app-sidebar").classList.remove("open");
  });

  $("[data-action='edit-profile']", sidebar).addEventListener("click", openProfileModal);
}

function renderTopbar() {
  const meta = getViewMeta();
  $("#topbar").innerHTML = `
    <div>
      <button class="icon-button mobile-menu-button" type="button" data-action="open-sidebar" aria-label="打开菜单" title="打开菜单"><i data-lucide="menu"></i></button>
      <h2>${meta.title}</h2>
      <p>${meta.subtitle}</p>
    </div>
    <div class="top-actions"><span class="agent-health ${state.agentHealth.status || "unknown"}" title="${escapeHtml(state.agentHealth.message || "AI 服务状态")}"><span class="agent-health-dot"></span><span>${escapeHtml(agentHealthLabel())}</span></span>${meta.actions || ""}</div>
  `;

  const menuButton = $("[data-action='open-sidebar']");
  if (menuButton) {
    menuButton.addEventListener("click", () => $("#app-sidebar").classList.add("open"));
  }

  const exportButton = $("[data-action='export-stats']");
  if (exportButton) exportButton.addEventListener("click", exportStats);
  const refreshDashboardButton = $("[data-action='refresh-dashboard']");
  if (refreshDashboardButton) refreshDashboardButton.addEventListener("click", refreshDashboard);
}

function getViewMeta() {
  const currentSession = getCurrentSession();
  const map = {
    qa: {
      title: "AI 知识答疑",
      subtitle: `${state.stage} · ${state.subject} · ${state.mode === "explain" ? "知识点讲解模式" : "思路启发模式"}`,
      actions: `
        <button class="ghost-button" type="button" data-action="new-chat-top"><i data-lucide="plus"></i><span>新建会话</span></button>
        <button class="ghost-button" type="button" data-action="open-history-top"><i data-lucide="history"></i><span>历史会话</span></button>
      `
    },
    favorites: {
      title: "问答收藏",
      subtitle: "把高价值回答沉淀成可复习的知识卡片。"
    },
    wrongbook: {
      title: "错题笔记本",
      subtitle: "手动加入错题，记录错误原因和对应知识点。"
    },
    history: {
      title: "历史会话",
      subtitle: `当前会话：${currentSession?.title || "暂无会话"}`
    },
    "admin-docs": {
      title: "知识库文档管理",
      subtitle: "上传 PDF / TXT 教辅资料，配置学段与学科标签。"
    },
    "admin-chunks": {
      title: "文档分块预览",
      subtitle: "检查 RAG 检索文本块质量，定位召回效果问题。"
    },
    "admin-dashboard": {
      title: "ECharts 可视化统计看板",
      subtitle: "查看提问分布、知识点热度和反馈质量。",
      actions: `
        <button class="ghost-button" type="button" data-action="refresh-dashboard"><i data-lucide="refresh-cw"></i><span>刷新数据</span></button>
        <button class="stat-export" type="button" data-action="export-stats"><i data-lucide="download"></i><span>导出 Excel</span></button>
      `
    },
    "admin-wrong": {
      title: "学生错题汇总记录",
      subtitle: "按学生、学段、学科汇总薄弱知识点。"
    },
    "admin-rag": {
      title: "RAG 对照评测",
      subtitle: "关键词 · 向量 · 混合检索"
    },
    "admin-answer-eval": {
      title: "回答质量与引用评测",
      subtitle: "对比开启和关闭知识库时的作答效果，逐条核对引用。"
    }
  };
  return map[state.currentView] || map.qa;
}

function renderMain() {
  const main = $("#app-main");
  const renderers = {
    qa: renderStudentQa,
    favorites: renderFavorites,
    wrongbook: renderWrongbook,
    history: renderHistory,
    "admin-docs": renderAdminDocs,
    "admin-chunks": renderAdminChunks,
    "admin-dashboard": renderAdminDashboard,
    "admin-wrong": renderAdminWrong,
    "admin-rag": renderRagEvaluation,
    "admin-answer-eval": renderAnswerEvaluation
  };
  main.innerHTML = renderers[state.currentView]();
  bindCurrentView();
}

function bindCurrentView() {
  const topNewChat = $("[data-action='new-chat-top']");
  if (topNewChat) topNewChat.addEventListener("click", () => { stopSpeaking(); stopVoiceInput(); createNewSession(); });
  const topHistory = $("[data-action='open-history-top']");
  if (topHistory) {
    topHistory.addEventListener("click", () => {
      stopSpeaking();
      stopVoiceInput();
      state.currentView = "history";
      renderApp();
    });
  }

  if (state.currentView === "qa") bindQa();
  if (state.currentView === "favorites") bindFavorites();
  if (state.currentView === "wrongbook") bindWrongbook();
  if (state.currentView === "history") bindHistory();
  if (state.currentView === "admin-docs") bindAdminDocs();
  if (state.currentView === "admin-chunks") bindAdminChunks();
  if (state.currentView === "admin-dashboard") {
    renderCharts();
    if (!state.dashboard.attempted && !state.dashboard.loading) loadDashboardData();
  }
  if (state.currentView === "admin-wrong") bindWrongbookList();
  if (state.currentView === "admin-answer-eval") bindAnswerEvaluation();
  if (state.currentView === "admin-rag") bindRagEvaluation();
  hydrateIcons();
}

function renderStudentQa() {
  const session = getCurrentSession();
  const latestAi = [...session.messages].reverse().find((message) => message.role === "ai");
  return `
    <div class="student-layout">
      <section class="panel ask-panel">
        <div class="filter-bar">
          ${renderSelect("stage-filter", "学段", stages, state.stage)}
          ${renderSelect("subject-filter", "学科", subjects, state.subject)}
          <div class="mode-toggle" aria-label="回答模式">
            <button type="button" class="${state.mode === "explain" ? "active" : ""}" data-mode="explain">知识点讲解模式</button>
            <button type="button" class="${state.mode === "inspire" ? "active" : ""}" data-mode="inspire">思路启发模式</button>
          </div>
        </div>
        <div id="chat-window" class="chat-window">
          ${session.messages.length ? session.messages.map(renderMessage).join("") : renderChatWelcome()}
        </div>
        <div class="composer">
          <div class="composer-tabs">
            <button class="tab-button ${state.inputMode === "text" ? "active" : ""}" type="button" data-input-mode="text"><i data-lucide="message-square-text"></i><span>文字输入</span></button>
            <button class="tab-button ${state.inputMode === "image" ? "active" : ""}" type="button" data-input-mode="image"><i data-lucide="image"></i><span>上传题图</span></button>
          </div>
          <div class="composer-body ${state.inputMode === "image" ? "image-composer-body" : ""}">
            ${state.inputMode === "text" ? renderTextComposer() : renderImageComposer()}
            <button class="primary-button" type="button" data-action="send-question" ${state.streaming || (state.inputMode === "image" && !imageQuestionReady()) ? "disabled" : ""}><i data-lucide="send"></i><span>${state.inputMode === "image" ? "确认并提问" : "发送"}</span></button>
          </div>
        </div>
      </section>
      <aside class="side-stack">
        <section class="panel side-panel">
          <div class="panel-heading">
            <h3>来源片段溯源</h3>
            <span>${latestAi?.sources?.length || 0} 条</span>
          </div>
          ${latestAi ? renderSources(latestAi.sources, latestAi.streaming ? "" : latestAi.content) : renderEmpty("database", "暂无回答来源")}
        </section>
        <section class="panel side-panel">
          <div class="panel-heading">
            <h3>相关知识点推荐</h3>
            <span>回答结束展示</span>
          </div>
          ${latestAi ? renderRecommendations(latestAi.recommendations) : renderEmpty("lightbulb", "提问后会显示推荐知识点")}
        </section>
      </aside>
    </div>
  `;
}

function renderChatWelcome() {
  const examples = [
    "帮我梳理一次函数的核心知识点",
    "英语阅读理解如何找主旨？",
    "物理浮力公式什么时候使用？"
  ];
  return `
    <div class="chat-welcome">
      <div class="welcome-icon"><i data-lucide="sparkles"></i></div>
      <p class="eyebrow">LEARNMATE AI</p>
      <h3>你好，我是知学伴</h3>
      <p class="welcome-copy">从一个问题开始吧。你可以输入不会的知识点，也可以上传题目图片，我会陪你一步步理清思路。</p>
      <div class="welcome-hint"><i data-lucide="message-circle-more"></i><span>试着问我：</span></div>
      <div class="welcome-examples">
        ${examples.map((example) => `<button class="welcome-example" type="button" data-example-question="${escapeHtml(example)}"><i data-lucide="arrow-up-right"></i><span>${escapeHtml(example)}</span></button>`).join("")}
      </div>
    </div>
  `;
}

function renderTextComposer() {
  return `<div class="question-composer-box">
    <textarea id="question-input" class="question-box" placeholder="输入题目或你的疑问，也可以点麦克风说出来…"></textarea>
    <button class="voice-input-btn ${voiceInputState.active ? "is-listening" : ""}" type="button" data-action="voice-input" title="语音输入问题" aria-label="语音输入问题"><i data-lucide="${voiceInputState.active ? "mic-off" : "mic"}"></i></button>
  </div>`;
}

function renderImageComposer() {
  const draft = state.imageQuestion;
  const busy = draft?.status === "reading";
  const status = busy ? "正在读取题图…" : draft?.error || (draft?.image ? "图片已就绪，将直接发送给 AI 识别作答" : "");
  return `
    <div class="image-question">
      <div class="image-upload-zone">
        ${draft?.image ? `<img class="image-preview" src="${escapeHtml(draft.image)}" alt="题图预览" />` : '<i data-lucide="image"></i>'}
        <div class="upload-copy">
          <strong>${escapeHtml(draft?.fileName || "上传题目图片")}</strong>
          ${!draft?.image ? "<span>PNG、JPG 或 WebP，最大 5 MB</span>" : ""}
          ${status ? `<span class="image-question-status ${draft?.error ? "image-question-error" : ""}" role="status">${escapeHtml(status)}</span>` : ""}
        </div>
        <div class="image-question-actions">
          <button class="ghost-button" type="button" data-action="choose-image"><i data-lucide="upload"></i><span>${draft ? "换图" : "选择图片"}</span></button>
          ${draft ? '<button class="icon-button" type="button" data-action="remove-image" title="移除题图" aria-label="移除题图"><i data-lucide="x"></i></button>' : ""}
        </div>
        <input id="image-file-input" class="hidden" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" />
      </div>
      ${draft?.image ? `<label class="field-label" for="image-question-text">补充说明（选填，可不填直接提问）</label>
      <textarea id="image-question-text" class="question-box" maxlength="${imageQuestionMaxLength}" placeholder="例如：帮我讲第 2 小题 / 用初二的方法讲" ${busy ? "disabled" : ""}>${escapeHtml(draft.text || "")}</textarea>` : ""}
    </div>
  `;
}

function imageQuestionReady() {
  const draft = state.imageQuestion;
  return Boolean(draft?.image && !draft?.error && draft?.status !== "reading");
}

function renderMessage(message) {
  if (message.role === "user") {
    const image = message.image ? `<img class="image-preview" src="${message.image}" alt="题目图片" />` : "";
    return `
      <article class="message user">
        <div class="message-meta"><span>${message.type === "image" ? "图片题目" : "文字提问"}</span></div>
        <div class="bubble">${image}<div class="question-text">${escapeHtml(message.content)}</div></div>
      </article>
    `;
  }

  return `
    <article class="message ai" data-message-id="${message.id}">
      <div class="message-meta"><i data-lucide="sparkles"></i><span>${message.mode || "知识点讲解模式"}</span><span>Agent 流式输出</span></div>
      <div class="bubble katex-area ${message.streaming ? "typing-cursor" : ""}">${renderMarkdown(message.content)}</div>
      ${message.streaming ? "" : renderAnswerTools(message)}
    </article>
  `;
}

function renderAnswerTools(message) {
  const canAddWrong = (message.analyticsId || message.questionMeta) && !message.content.startsWith("### 暂时无法回答") && message.answerStatus !== "failed";
  const inWrongbook = canAddWrong && state.wrongbook.items.some((item) => item.qaRecordId === message.analyticsId);
  return `
    <div class="answer-tools">
      <button class="mini-action speak-action" type="button" data-action="speak-answer" data-message-id="${message.id}" title="朗读这条回答"><i data-lucide="volume-2"></i><span>朗读</span></button>
      <button class="mini-action ${message.feedback === "useful" ? "active" : ""}" type="button" data-feedback="useful" data-message-id="${message.id}"><i data-lucide="thumbs-up"></i><span>有用</span></button>
      <button class="mini-action ${message.feedback === "useless" ? "active" : ""}" type="button" data-feedback="useless" data-message-id="${message.id}"><i data-lucide="thumbs-down"></i><span>无用</span></button>
      <button class="mini-action ${message.favorited ? "active" : ""}" type="button" data-action="favorite-answer" data-message-id="${message.id}"><i data-lucide="${message.favorited ? "bookmark-check" : "bookmark"}"></i><span>${message.favorited ? "已收藏" : "收藏"}</span></button>
      <button class="mini-action" type="button" data-action="view-sources" data-message-id="${message.id}"><i data-lucide="book-open"></i><span>查看来源${message.sources?.length ? `（${message.sources.length}）` : ""}</span></button>
      ${canAddWrong ? `<button class="mini-action ${inWrongbook ? "active" : ""}" type="button" data-action="add-wrong" data-message-id="${message.id}"><i data-lucide="notebook-pen"></i><span>${inWrongbook ? "查看错题" : "加入错题"}</span></button>` : ""}
    </div>
  `;
}

function renderSources(sources, answer = "") {
  if (!Array.isArray(sources)) return renderEmpty("database", "这条回答没有保存来源");
  if (!sources.length) return renderEmpty("database", "暂无高匹配度来源片段");
  const references = new Set(Array.from(answer.matchAll(/\[(S[1-9]\d*)\]/g), (match) => match[1]));
  return `
    <ul class="source-list">
      ${sources
        .map(
          (source) => {
            const matchedTerms = Array.isArray(source.matchedTerms) ? source.matchedTerms.filter(Boolean) : [];
            const pageLabel = Number.isInteger(source.pageNumber) && source.pageNumber > 0 ? `PDF 第 ${source.pageNumber} 页` : source.fileType === "PDF" ? "页码未记录" : "";
            return `
        <li class="source-item">
          <strong>${escapeHtml(source.title)}</strong>
          <div class="source-context">
            ${source.reference ? `<span>${escapeHtml(source.reference)} · ${references.has(source.reference) ? "回答已标注" : "当轮检索片段"}</span>` : ""}
            ${pageLabel ? `<span>${pageLabel}</span>` : ""}
          </div>
          <p><b>${escapeHtml(source.chunk)}</b>${source.excerpt && source.excerpt !== source.text ? `：${escapeHtml(source.excerpt)}` : ""}</p>
          ${matchedTerms.length ? `<span class="source-matches">${escapeHtml(matchedTerms.join("、"))}</span>` : ""}
          <span class="source-score">${source.retrievalMethod === "hybrid" ? "混合检索" : source.retrievalMethod === "semantic" ? "语义检索" : "关键词检索"}${source.retrievalMethod !== "keyword" && Number.isFinite(source.vectorScore) ? ` · 语义相似度 ${(source.vectorScore * 100).toFixed(0)}%` : ""}</span>
          ${source.text ? `<details class="source-full"><summary>查看完整片段</summary><p>${escapeHtml(source.text)}</p></details>` : ""}
        </li>
      `;
          }
        )
        .join("")}
    </ul>
  `;
}

function renderRecommendations(items = []) {
  if (!items.length) return renderEmpty("lightbulb", "暂无推荐知识点");
  return `<div class="chip-row">${items.map((item) => `<button class="chip hot" type="button" data-recommend="${escapeHtml(item)}"><i data-lucide="lightbulb"></i>${escapeHtml(item)}</button>`).join("")}</div>`;
}

function renderFavorites() {
  return `
    <div class="collection-page">
      <div class="metric-row">
        <div class="metric"><strong>${state.favorites.length}</strong><span>收藏问答</span></div>
        <div class="metric"><strong>${new Set(state.favorites.map((item) => item.subject)).size}</strong><span>覆盖学科</span></div>
        <div class="metric"><strong>${state.favorites.filter((item) => item.stage === "初中").length}</strong><span>初中内容</span></div>
        <div class="metric"><strong>${state.favorites.filter((item) => item.stage === "小学").length}</strong><span>小学内容</span></div>
      </div>
      <section class="content-grid">
        ${state.favorites.length ? state.favorites.map(renderFavoriteItem).join("") : renderEmpty("bookmark", "还没有收藏问答")}
      </section>
    </div>
  `;
}

function renderFavoriteItem(item) {
  return `
    <article class="panel side-panel content-card" data-favorite-id="${item.id}">
      <div class="panel-heading">
        <h3>${escapeHtml(item.title)}</h3>
        <span>${escapeHtml(item.createdAt)}</span>
      </div>
      <div class="chip-row"><span class="chip">${item.stage}</span><span class="chip">${item.subject}</span></div>
      <p>${escapeHtml(item.answer)}</p>
      <div class="item-actions">
        <button class="mini-action" type="button" data-action="review-favorite" data-id="${item.id}"><i data-lucide="eye"></i><span>查看</span></button>
        <button class="mini-action" type="button" data-action="remove-favorite" data-id="${item.id}"><i data-lucide="trash"></i><span>移除</span></button>
      </div>
    </article>
  `;
}

const wrongStatusLabels = { due: "待复习", upcoming: "未到期", mastered: "已掌握" };

function newWrongbookState() {
  return { items: [], overview: null, loading: false, loaded: false, error: "", filter: "due" };
}

function wrongDate(time) {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(time);
}

function wrongStatus(item) {
  return item.nextReviewAt === null ? "mastered" : item.nextReviewAt <= Date.now() ? "due" : "upcoming";
}

function renderWrongbook() {
  const { items, filter, loading, loaded, error } = state.wrongbook;
  const tabs = { due: "待复习", upcoming: "未到期", mastered: "已掌握", all: "全部" };
  const counts = { due: 0, upcoming: 0, mastered: 0, all: items.length };
  for (const item of items) counts[wrongStatus(item)]++;
  const visible = items.filter((item) => filter === "all" || wrongStatus(item) === filter);
  const emptyLabels = { due: "当前没有到期错题", upcoming: "暂无未到期错题", mastered: "暂无已掌握错题", all: "暂时没有错题记录" };
  return `
    <section class="wrongbook-page">
      <div class="wrongbook-toolbar">
        <h3>我的错题</h3>
        <button class="ghost-button" type="button" data-action="manual-wrong"><i data-lucide="plus"></i><span>手动加入错题</span></button>
      </div>
      <div class="wrongbook-filters" role="group" aria-label="复习状态">
        ${Object.entries(tabs).map(([key, label]) => `<button class="tab-button ${key === filter ? "active" : ""}" type="button" aria-pressed="${key === filter}" data-wrong-filter="${key}">${label} ${counts[key]}</button>`).join("")}
      </div>
      ${error ? renderWrongbookError(error) : loading || !loaded ? '<p role="status">正在读取错题…</p>' : visible.length
        ? `<ul class="wrong-list">${visible.map((item) => renderWrongItem(item)).join("")}</ul>`
        : renderEmpty("notebook-pen", items.length ? emptyLabels[filter] : emptyLabels.all)}
    </section>
  `;
}

function renderWrongbookError(error) {
  return `<div class="wrongbook-toolbar"><p role="alert">${escapeHtml(error)}</p><button class="ghost-button" type="button" data-action="reload-wrong"><i data-lucide="refresh-cw"></i><span>重试</span></button></div>`;
}

function renderWrongItem(item) {
  const status = wrongStatus(item);
  return `
    <li class="wrong-item wrong-review-item">
      <div class="wrong-review-main">
        <strong>${escapeHtml(item.title)}</strong>
        <p>${[item.stage, item.subject, item.knowledgePoint, item.imageAttached ? "图片题" : ""].filter(Boolean).map(escapeHtml).join(" · ")}</p>
        <p><span class="wrong-status wrong-status-${status}">${wrongStatusLabels[status]}</span> · 已复习 ${item.reviewCount} 次${status === "upcoming" ? ` · 下次 ${wrongDate(item.nextReviewAt)}` : ""}</p>
      </div>
      <div class="item-actions">
        <button class="mini-action" type="button" data-action="open-wrong" data-id="${item.id}"><i data-lucide="book-open"></i><span>${status === "due" ? "开始复习" : "查看错题"}</span></button>
        <button class="mini-action" type="button" data-action="delete-wrong" data-id="${item.id}" title="删除错题" aria-label="删除错题"><i data-lucide="trash"></i></button>
      </div>
    </li>
  `;
}

function renderHistory() {
  const sessions = state.sessions.filter((session) => session.messages.some((message) => message.role === "user"));
  return `
    <div class="history-page">
      <section class="panel side-panel">
        <div class="panel-heading">
          <h3>历史会话列表</h3>
          <div class="item-actions">
            <button class="ghost-button" type="button" data-action="retry-history" ${state.historyLoading ? "disabled" : ""}><i data-lucide="refresh-cw"></i><span>刷新</span></button>
            <button class="ghost-button" type="button" data-action="new-chat-history"><i data-lucide="plus"></i><span>新建会话</span></button>
          </div>
        </div>
        ${state.historyLoading ? '<p role="status">正在读取历史会话…</p>' : ""}
        ${state.historyError ? '<p class="rag-error" role="alert">历史会话加载失败，请点击刷新重试。</p>' : ""}
        ${!state.historyLoading && !state.historyError && !sessions.length ? renderEmpty("history", "暂无历史会话") : ""}
        <ul class="history-list">
          ${sessions
            .map(
              (session) => `
            <li class="history-item">
              <strong>${escapeHtml(session.title)}</strong>
              <p>${session.stage} · ${session.subject} · ${session.updatedAt} · ${session.messages.length} 条消息</p>
              <div class="item-actions">
                <button class="mini-action" type="button" data-action="open-session" data-id="${session.id}"><i data-lucide="message-square-text"></i><span>继续</span></button>
                <button class="mini-action" type="button" data-action="delete-session-main" data-id="${session.id}"><i data-lucide="trash"></i><span>删除</span></button>
              </div>
            </li>
          `
            )
            .join("")}
        </ul>
      </section>
    </div>
  `;
}

async function loadStudentAnswerRecords() {
  if (state.historyLoading) return;
  const account = state.authUserId;
  const book = state.wrongbook;
  const isCurrent = () => state.authUserId === account && state.wrongbook === book && state.authenticated && state.role === "student";
  state.historyLoading = true;
  state.historyError = "";
  try {
    const response = await fetch("/api/analytics/questions", { credentials: "same-origin", cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(result.records)) throw new Error("历史会话加载失败。");
    if (isCurrent()) [...result.records].reverse().forEach(mergePersistedAnswerRecord);
  } catch {
    if (isCurrent()) state.historyError = "历史会话加载失败。";
  } finally {
    if (isCurrent()) {
      state.historyLoading = false;
      renderApp();
    }
  }
}

function mergePersistedAnswerRecord(record) {
  let session = state.sessions.find((item) => item.id === record.sessionId);
  if (!session) {
    session = {
      id: record.sessionId,
      title: createSessionTitle(record.question),
      stage: record.stage,
      subject: record.subject,
      updatedAt: formatRecordDate(record.answeredAt || record.createdAt),
      messages: []
    };
    state.sessions.push(session);
  }
  session.stage = record.stage;
  session.subject = record.subject;
  session.updatedAt = formatRecordDate(record.answeredAt || record.createdAt);
  if (session.title === "开始你的学习会话" || session.title === "新的学习会话") {
    session.title = createSessionTitle(record.question);
  }
  const existingUser = session.messages.find((message) => message.analyticsId === record.id && message.role === "user");
  const existingAnswer = session.messages.find((message) => message.analyticsId === record.id && message.role === "ai");
  if (!existingUser) {
    session.messages.push({
      id: `db-user-${record.id}`,
      analyticsId: record.id,
      role: "user",
      type: record.imageAttached ? "image" : "text",
      content: record.question
    });
  }
  if (!existingAnswer) {
    session.messages.push({
      id: `db-answer-${record.id}`,
      analyticsId: record.id,
      role: "ai",
      mode: record.mode,
      content: record.answer || (record.status === "pending" ? "这条回答尚未保存完成，可以稍后重新加载历史会话。" : "这条回答未能生成。"),
      streaming: false,
      feedback: record.feedback,
      favorited: false,
      answerStatus: record.status,
      questionMeta: { question: record.question, knowledgePoint: record.knowledgePoint || "" },
      sources: record.sources ?? null,
      recommendations: record.knowledgePoint ? [record.knowledgePoint] : []
    });
  } else {
    if (Array.isArray(record.sources)) existingAnswer.sources = record.sources;
    if (!existingAnswer.streaming && existingAnswer.answerStatus === "pending" && record.status !== "pending") {
      existingAnswer.content = record.answer || "这条回答未能生成。";
      existingAnswer.answerStatus = record.status;
    }
  }
}

function formatRecordDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "历史记录" : date.toLocaleString("zh-CN", { hour12: false });
}

function renderAdminDocs() {
  return `
    <div class="admin-grid">
      <section class="panel admin-panel">
        <div class="panel-heading">
          <h3>上传知识库文档</h3>
          <span>PDF / TXT</span>
        </div>
        <form id="doc-upload-form" class="upload-form">
          <label class="file-drop wide" for="doc-file">
            <span>
              <i data-lucide="upload"></i>
              <strong id="doc-file-name">选择或拖入教辅资料</strong>
              <small>上传后将按标签进入分块、向量化流程。</small>
            </span>
            <input id="doc-file" class="hidden" type="file" accept=".pdf,.txt" />
          </label>
          ${renderSelect("doc-stage", "学段", stages, "初中")}
          ${renderSelect("doc-subject", "学科", subjects, "数学")}
          <button class="primary-button wide" type="submit"><i data-lucide="plus"></i><span>加入知识库</span></button>
        </form>
      </section>
      <section class="panel admin-panel">
        <div class="doc-toolbar">
          <div>
            <h3>文档列表</h3>
            <p>${state.docs.length} 份资料 · ${state.docs.reduce((sum, doc) => sum + doc.chunks, 0)} 个文本块</p>
          </div>
          <button class="ghost-button" type="button" data-action="goto-chunks"><i data-lucide="database"></i><span>查看分块</span></button>
        </div>
        <ul class="doc-list">
          ${state.docs.length ? state.docs.map(renderDocItem).join("") : `<li>${renderEmpty("file-text", "知识库还没有文档，请先上传 PDF 或 TXT。")}</li>`}
        </ul>
      </section>
    </div>
  `;
}

function renderDocItem(doc) {
  return `
    <li class="doc-item" data-doc-id="${doc.id}">
      <strong>${escapeHtml(doc.name)}</strong>
      <p>${escapeHtml(doc.uploadedAt)} 上传</p>
      <div data-vector-status="${doc.id}">${renderVectorStatus(doc)}</div>
      <div class="doc-meta">
        <span class="meta-pill">${doc.type}</span>
        <span class="meta-pill">${doc.stage}</span>
        <span class="meta-pill">${doc.subject}</span>
        <span class="meta-pill">${doc.size}</span>
        <span class="meta-pill">${doc.chunks} chunks</span>
      </div>
      <div class="item-actions">
        <button class="mini-action" type="button" data-action="preview-doc" data-id="${doc.id}"><i data-lucide="eye"></i><span>分块预览</span></button>
        ${renderVectorButton(doc)}
        <button class="mini-action" type="button" data-action="delete-doc" data-id="${doc.id}"><i data-lucide="trash"></i><span>删除</span></button>
      </div>
    </li>
  `;
}

function formatFileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function documentStatusLabel(doc) {
  if (doc.status === "vectorizing") return "向量化中";
  if (doc.status === "pending_vector" || doc.status === "待向量化") return "待向量化";
  if (doc.status === "failed" || doc.status === "处理失败") return "向量化失败";
  if (doc.status === "vectorized" || doc.status === "已向量化") return "已向量化";
  return doc.status || "已解析";
}

function documentStatusTone(doc) {
  const label = documentStatusLabel(doc);
  if (label === "待向量化" || label === "向量化中") return "pending";
  if (label === "向量化失败") return "failed";
  return "ready";
}

function documentStatusDescription(doc) {
  if (doc.status === "pending_vector" || doc.status === "待向量化") {
    return "已自动切分，正在队列中等待生成向量。";
  }
  if (doc.status === "failed" || doc.status === "处理失败") return doc.errorMessage || "向量化失败，可点击重试。";
  if (doc.status === "vectorizing") return `已生成 ${doc.vectorCompleted} / ${doc.chunks} 个文本块的向量。`;
  return "向量已保存到数据库，可参与语义检索。";
}

function vectorBusy(doc) {
  return ["pending_vector", "vectorizing"].includes(doc.status);
}

function renderVectorButton(doc) {
  if (!doc.persisted) return "";
  return `<button class="mini-action" type="button" data-action="vectorize-doc" data-id="${doc.id}" ${vectorBusy(doc) ? "disabled" : ""}><i data-lucide="refresh-cw"></i><span>${vectorBusy(doc) ? "处理中" : doc.status === "failed" ? "重试向量化" : doc.status === "vectorized" ? "重新向量化" : "生成向量"}</span></button>`;
}

function renderVectorStatus(doc) {
  const completed = Math.min(doc.chunks, Math.max(0, doc.vectorCompleted || 0));
  return `<span class="document-status ${documentStatusTone(doc)}" title="${escapeHtml(documentStatusDescription(doc))}">${escapeHtml(documentStatusLabel(doc))}</span>
    <div class="vector-progress"><progress value="${completed}" max="${doc.chunks || 1}" aria-label="${escapeHtml(doc.name)} 向量化进度"></progress><span>${completed} / ${doc.chunks} · ${doc.chunks ? Math.round(completed / doc.chunks * 100) : 0}%</span></div>
    ${doc.vectorModel ? `<p class="vector-detail">${escapeHtml(doc.vectorModel)} · ${doc.vectorDimensions} 维</p>` : ""}
    ${doc.vectorAttempts ? `<p class="vector-detail">自动重试 ${doc.vectorAttempts} 次</p>` : ""}
    ${doc.hasActiveVectors && doc.status !== "vectorized" ? '<p class="vector-detail">原有向量仍可检索</p>' : ""}
    ${doc.errorMessage ? `<p class="vector-error">${escapeHtml(doc.errorMessage)}</p>` : ""}`;
}

function normalizeAdminChunk(chunk) {
  return {
    id: String(chunk.id),
    index: Number(chunk.index) || 0,
    title: chunk.title || `Chunk ${String(chunk.index || 0).padStart(3, "0")}`,
    text: chunk.text ?? chunk.content ?? "",
    pageNumber: chunk.pageNumber ?? null,
    charCount: Number(chunk.charCount ?? chunk.tokens ?? 0),
    tokens: Number(chunk.tokenCount ?? chunk.tokens ?? 0)
  };
}

function normalizeAdminDocument(record) {
  return {
    id: `db-${record.id}`,
    serverId: Number(record.id),
    persisted: true,
    name: record.name,
    type: record.fileType,
    stage: record.stage,
    subject: record.subject,
    size: formatFileSize(record.sizeBytes),
    sizeBytes: Number(record.sizeBytes) || 0,
    chunks: Number(record.chunkCount) || 0,
    uploadedAt: record.createdAt,
    status: record.status,
    errorMessage: record.errorMessage || "",
    vectorCompleted: Number(record.vectorCompleted) || 0,
    vectorAttempts: Number(record.vectorAttempts) || 0,
    vectorModel: record.vectorModel,
    vectorDimensions: Number(record.vectorDimensions) || 0,
    hasActiveVectors: Boolean(record.hasActiveVectors),
    chunkList: [],
    chunksLoaded: false,
    loadingChunks: false
  };
}

function normalizeAdminDocumentsResponse(document) {
  const normalized = normalizeAdminDocument(document);
  if (Array.isArray(document.chunks)) {
    normalized.chunkList = document.chunks.map(normalizeAdminChunk);
    normalized.chunksLoaded = true;
  }
  return normalized;
}

let documentsLoading = false;
async function loadAdminDocuments(poll = false) {
  if (documentsLoading) return;
  documentsLoading = true;
  try {
    const response = await fetch("/api/admin/documents", { credentials: "same-origin" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "知识库文档加载失败。");
    const currentLocalDocs = state.docs.filter((doc) => !doc.persisted);
    if (!state.authenticated || state.role !== "admin") return;
    state.docs = (result.documents || []).map((record) => {
      const normalized = normalizeAdminDocument(record);
      const existing = getDocById(normalized.id);
      if (existing) {
        const { chunkList, chunksLoaded, loadingChunks, chunkLoadError } = existing;
        Object.assign(existing, normalized, { chunkList, chunksLoaded, loadingChunks, chunkLoadError });
        return existing;
      }
      return normalized;
    }).concat(currentLocalDocs);
    if (!poll) renderApp();
    else {
      $$("[data-vector-status]").forEach((node) => {
        const doc = getDocById(node.dataset.vectorStatus);
        if (doc) node.innerHTML = renderVectorStatus(doc);
      });
      $$("[data-action='vectorize-doc']").forEach((button) => {
        const doc = getDocById(button.dataset.id);
        if (!doc) return;
        button.disabled = vectorBusy(doc);
        button.querySelector("span").textContent = vectorBusy(doc) ? "处理中" : doc.status === "failed" ? "重试向量化" : "重新向量化";
      });
    }
  } catch (error) {
    if (!poll) toast(error.message);
  } finally { documentsLoading = false; }
}

async function loadDocumentChunks(doc) {
  if (!doc?.persisted || doc.chunksLoaded || doc.loadingChunks) return;
  doc.loadingChunks = true;
  doc.chunkLoadError = "";
  if (state.currentView === "admin-chunks") renderApp();
  try {
    const response = await fetch(`/api/admin/documents/${doc.serverId}/chunks`, { credentials: "same-origin" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "自动切分结果加载失败。");
    doc.chunkList = (result.chunks || []).map(normalizeAdminChunk);
    doc.chunks = doc.chunkList.length;
    doc.chunksLoaded = true;
    state.activeChunkId = doc.chunkList[0]?.id || null;
  } catch (error) {
    doc.chunkLoadError = error.message;
    toast(error.message);
  } finally {
    doc.loadingChunks = false;
    if (state.currentView === "admin-chunks") renderApp();
  }
}

function openAdminDocument(documentId) {
  const doc = getDocById(documentId);
  if (!doc) return;
  state.activeDocId = doc.id;
  state.currentView = "admin-chunks";
  renderApp();
  loadDocumentChunks(doc);
}

function renderAdminChunks() {
  const doc = getActiveDoc();
  if (!doc) return renderEmpty("database", "暂无可预览的文档");
  const chunksLoaded = doc.chunksLoaded === undefined ? Boolean(doc.chunkList?.length) : doc.chunksLoaded;
  if (doc.loadingChunks) {
    return `
      <section class="panel admin-panel">
        <div class="doc-toolbar">
          <div><h3>${escapeHtml(doc.name)}</h3><p>正在读取自动切分结果...</p></div>
          <button class="ghost-button" type="button" data-action="back-docs"><i data-lucide="arrow-left"></i><span>返回文档</span></button>
        </div>
        ${renderEmpty("loader-circle", "正在加载文本块")}
      </section>
    `;
  }
  if (!chunksLoaded || !doc.chunkList?.length) {
    return `
      <section class="panel admin-panel">
        <div class="doc-toolbar">
          <div><h3>${escapeHtml(doc.name)}</h3><p>${escapeHtml(documentStatusLabel(doc))}</p></div>
          <button class="ghost-button" type="button" data-action="back-docs"><i data-lucide="arrow-left"></i><span>返回文档</span></button>
        </div>
        ${renderEmpty("file-warning", escapeHtml(doc.chunkLoadError || "没有可预览的文本块"))}
      </section>
    `;
  }
  const activeChunk = doc.chunkList.find((chunk) => chunk.id === state.activeChunkId) || doc.chunkList[0];
  state.activeChunkId = activeChunk.id;
  return `
    <section class="panel admin-panel">
      <div class="doc-toolbar">
        <div>
          <h3>${escapeHtml(doc.name)}</h3>
          <p>${escapeHtml(doc.stage)} · ${escapeHtml(doc.subject)} · ${doc.chunks} 个文本块 · 当前查看 ${escapeHtml(activeChunk.title)}</p>
        </div>
        <div class="top-actions">
          <button class="ghost-button" type="button" data-action="back-docs"><i data-lucide="arrow-left"></i><span>返回文档</span></button>
          ${renderSelect("chunk-doc-select", "文档", state.docs.map((item) => item.id), doc.id, (value) => getDocById(value)?.name || value)}
        </div>
      </div>
      <div class="preview-layout">
        <div class="chunk-index-list">
          ${doc.chunkList
            .map((chunk) => `<button class="chunk-index ${chunk.id === activeChunk.id ? "active" : ""}" type="button" data-chunk-id="${chunk.id}" title="${escapeHtml(chunk.title)}" aria-label="查看 ${escapeHtml(chunk.title)}"><span class="chunk-index-label">${escapeHtml(chunk.title)}</span></button>`)
            .join("")}
        </div>
        <article class="chunk-view">
          <h3>${escapeHtml(activeChunk.title)}</h3>
          <div class="doc-meta">
            <span class="meta-pill">${activeChunk.tokens} tokens</span>
            <span class="meta-pill">${activeChunk.charCount || 0} 字符</span>
            ${activeChunk.pageNumber ? `<span class="meta-pill">PDF 第 ${activeChunk.pageNumber} 页</span>` : ""}
            <span class="meta-pill">overlap 120</span>
            ${renderVectorButton(doc)}
          </div>
          <div data-vector-status="${doc.id}">${renderVectorStatus(doc)}</div>
          <p class="chunk-content">${escapeHtml(activeChunk.text)}</p>
        </article>
      </div>
    </section>
  `;
}

function renderAdminDashboard() {
  const dashboard = state.dashboard.data;
  const overview = dashboard?.overview || {};
  const statusText = state.dashboard.loading
    ? "正在从 MySQL 读取学生端问答数据..."
    : state.dashboard.error
      ? state.dashboard.error
      : dashboard?.generatedAt
        ? `数据更新时间：${formatDashboardTime(dashboard.generatedAt)}`
        : "等待学生端产生问答数据";
  return `
    <div class="admin-page">
      <section class="metric-row">
        <div class="metric"><strong>${formatMetric(overview.totalQuestions)}</strong><span>累计提问</span></div>
        <div class="metric"><strong>${formatMetric(overview.activeStudents)}</strong><span>活跃学生</span></div>
        <div class="metric"><strong>${dashboard ? `${Number(overview.usefulRate || 0)}%` : "--"}</strong><span>回答好评率</span></div>
        <div class="metric"><strong>${state.docs.length}</strong><span>知识库文档</span></div>
        <div class="metric"><strong>${state.docs.reduce((sum, doc) => sum + doc.chunks, 0)}</strong><span>文本分块</span></div>
      </section>
      <p class="dashboard-status ${state.dashboard.error ? "error" : ""}" role="status">${escapeHtml(statusText)}</p>
      <section class="stats-grid">
        <article class="panel stat-card">
          <h3>各学科提问数量统计</h3>
          <div id="subject-chart" class="chart" role="img" aria-label="各学科提问数量统计图"></div>
        </article>
        <article class="panel stat-card">
          <h3>高频提问 TOP10 知识点</h3>
          <div id="knowledge-chart" class="chart" role="img" aria-label="高频提问知识点统计图"></div>
        </article>
        <article class="panel stat-card">
          <h3>用户好评差评反馈统计</h3>
          <div id="feedback-chart" class="chart" role="img" aria-label="用户反馈统计图"></div>
        </article>
      </section>
    </div>
  `;
}

function formatMetric(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString("zh-CN") : "--";
}

function formatDashboardTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "刚刚" : date.toLocaleString("zh-CN", { hour12: false });
}

async function loadDashboardData() {
  if (state.dashboard.loading) return;
  state.dashboard.loading = true;
  state.dashboard.attempted = true;
  state.dashboard.error = null;
  renderApp();
  try {
    const response = await fetch("/api/admin/dashboard", { credentials: "same-origin" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "统计数据加载失败。");
    state.dashboard.data = result.data;
    state.dashboard.loaded = true;
  } catch (error) {
    state.dashboard.error = error.message;
    toast(error.message);
  } finally {
    state.dashboard.loading = false;
    renderApp();
  }
}

function refreshDashboard() {
  state.dashboard = { loading: false, loaded: false, attempted: false, error: null, data: null };
  loadDashboardData();
}

function renderAdminWrong() {
  const { overview, error } = state.wrongbook;
  if (error) return renderWrongbookError(error);
  if (!overview) return '<p role="status">正在读取错题汇总…</p>';
  return `
    <div class="admin-page">
      <section class="metric-row">
        <div class="metric"><strong>${overview.total}</strong><span>错题记录</span></div>
        <div class="metric"><strong>${overview.students}</strong><span>涉及学生</span></div>
        <div class="metric"><strong>${overview.due}</strong><span>待复习</span></div>
        <div class="metric"><strong>${overview.mastered}</strong><span>已掌握</span></div>
      </section>
      <section>
        <div class="wrongbook-toolbar">
          <h3>学段与学科分布</h3>
          <button class="ghost-button" type="button" data-action="reload-wrong"><i data-lucide="refresh-cw"></i><span>刷新</span></button>
        </div>
        ${overview.groups.length ? `<ul class="wrong-list">${overview.groups.map((group) => `<li class="wrong-item"><strong>${escapeHtml(group.stage)} · ${escapeHtml(group.subject)}</strong><p>错题 ${group.total} 道 · 待复习 ${group.due} 道 · 已掌握 ${group.mastered} 道</p></li>`).join("")}</ul>` : renderEmpty("notebook-pen", "暂无学生错题")}
      </section>
    </div>
  `;
}

function renderSelect(id, label, options, value, labelMapper = (item) => item) {
  return `
    <label class="select-shell" for="${id}">
      <i data-lucide="search"></i>
      <select id="${id}" aria-label="${label}">
        ${options.map((option) => `<option value="${escapeHtml(option)}" ${option === value ? "selected" : ""}>${escapeHtml(labelMapper(option))}</option>`).join("")}
      </select>
    </label>
  `;
}

function renderEmpty(icon, text) {
  return `<div class="empty-state"><i data-lucide="${icon}"></i><div>${text}</div></div>`;
}

function bindQa() {
  $("#stage-filter").addEventListener("change", (event) => {
    state.stage = event.target.value;
    updateSessionTags();
    renderApp();
  });
  $("#subject-filter").addEventListener("change", (event) => {
    state.subject = event.target.value;
    updateSessionTags();
    renderApp();
  });

  $$(".mode-toggle button").forEach((button) => {
    button.addEventListener("click", () => {
      state.mode = button.dataset.mode;
      renderApp();
    });
  });

  $$(".tab-button").forEach((button) => {
    button.addEventListener("click", () => {
      state.inputMode = button.dataset.inputMode;
      renderApp();
    });
  });

  const chooseImageButton = $("[data-action='choose-image']");
  const imageInput = $("#image-file-input");
  if (chooseImageButton && imageInput) {
    chooseImageButton.addEventListener("click", () => imageInput.click());
    imageInput.addEventListener("change", handleImageSelection);
  }
  $("[data-action='remove-image']")?.addEventListener("click", () => {
    clearImageQuestion();
    renderApp();
  });
  $("[data-action='retry-image']")?.addEventListener("click", () => recognizeImageQuestion(state.imageQuestion));
  $("[data-action='manual-image']")?.addEventListener("click", () => {
    const draft = state.imageQuestion;
    draft.controller?.abort();
    draft.status = "manual";
    renderApp();
    $("#image-question-text")?.focus();
  });
  $("#image-question-text")?.addEventListener("input", (event) => {
    state.imageQuestion.text = event.target.value;
    $("[data-action='send-question']").disabled = state.streaming || !imageQuestionReady();
  });

  $("[data-action='send-question']").addEventListener("click", sendQuestion);

  $("[data-action='voice-input']")?.addEventListener("click", toggleVoiceInput);

  $$(".mini-action[data-action='speak-answer']").forEach((button) => {
    button.addEventListener("click", () => toggleSpeak(button.dataset.messageId));
  });

  $$(".mini-action[data-feedback]").forEach((button) => {
    button.addEventListener("click", () => setFeedback(button.dataset.messageId, button.dataset.feedback));
  });

  $$(".mini-action[data-action='favorite-answer']").forEach((button) => {
    button.addEventListener("click", () => favoriteAnswer(button.dataset.messageId));
  });

  $$(".mini-action[data-action='add-wrong']").forEach((button) => {
    button.addEventListener("click", () => openWrongModal(button.dataset.messageId));
  });

  $$(".mini-action[data-action='view-sources']").forEach((button) => {
    button.addEventListener("click", () => {
      const answer = findMessage(button.dataset.messageId);
      if (answer) renderWrongDialog("本条回答的来源", renderSources(answer.sources, answer.content), button);
    });
  });

  $$(".chip[data-recommend]").forEach((button) => {
    button.addEventListener("click", () => {
      state.inputMode = "text";
      renderApp();
      const input = $("#question-input");
      input.value = `请帮我讲解 ${button.dataset.recommend} 这个知识点，并给一个例题。`;
      input.focus();
    });
  });

  $$("[data-example-question]").forEach((button) => {
    button.addEventListener("click", () => {
      state.inputMode = "text";
      renderApp();
      const input = $("#question-input");
      input.value = button.dataset.exampleQuestion;
      input.focus();
    });
  });

  const chat = $("#chat-window");
  chat.scrollTop = chat.scrollHeight;
}

function bindFavorites() {
  $$(".mini-action[data-action='remove-favorite']").forEach((button) => {
    button.addEventListener("click", () => {
      state.favorites = state.favorites.filter((item) => item.id !== button.dataset.id);
      toast("已从收藏中移除。");
      renderApp();
    });
  });

  $$(".mini-action[data-action='review-favorite']").forEach((button) => {
    button.addEventListener("click", () => {
      const item = state.favorites.find((favorite) => favorite.id === button.dataset.id);
      openInfoModal(item.title, `<p>${escapeHtml(item.answer)}</p>`);
    });
  });
}

function bindWrongbook() {
  $("[data-action='manual-wrong']").addEventListener("click", () => openWrongModal());
  $$("[data-wrong-filter]").forEach((button) => button.addEventListener("click", () => {
    state.wrongbook.filter = button.dataset.wrongFilter;
    renderApp();
    $(`[data-wrong-filter="${state.wrongbook.filter}"]`)?.focus();
  }));
  $$("[data-action='open-wrong']").forEach((button) => button.addEventListener("click", () => openWrongReview(Number(button.dataset.id), button)));
  $$("[data-action='delete-wrong']").forEach((button) => button.addEventListener("click", async () => {
    const book = state.wrongbook;
    const id = Number(button.dataset.id);
    if (!window.confirm("删除这道错题及其复习进度？")) return;
    button.disabled = true;
    try {
      await wrongbookRequest(`/${id}`, "DELETE");
      if (book !== state.wrongbook) return;
      book.items = book.items.filter((item) => item.id !== id);
      renderApp();
      toast("错题已删除。");
    } catch (error) {
      if (book !== state.wrongbook) return;
      button.disabled = false;
      toast(error.message);
    }
  }));
  bindWrongbookList();
}

function bindHistory() {
  const newButton = $("[data-action='new-chat-history']");
  if (newButton) newButton.addEventListener("click", createNewSession);
  $("[data-action='retry-history']")?.addEventListener("click", () => {
    void loadStudentAnswerRecords();
    renderApp();
  });

  $$("[data-action='open-session']").forEach((button) => {
    button.addEventListener("click", () => {
      state.currentSessionId = button.dataset.id;
      state.currentView = "qa";
      renderApp();
    });
  });

  $$("[data-action='delete-session-main']").forEach((button) => {
    button.addEventListener("click", () => deleteSession(button.dataset.id));
  });
}

async function extractDocumentText(file) {
  const extension = file.name.toLowerCase().split(".").pop();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (extension === "txt") {
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.includes("\uFFFD")) text = new TextDecoder("gb18030").decode(bytes);
    return { text };
  }
  if (extension !== "pdf") throw new Error("仅支持 PDF 或 TXT 文件。");
  if (!window.pdfjsLib) throw new Error("PDF 解析组件尚未加载，请刷新页面后重试。");
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    let line = "";
    const lines = [];
    content.items.forEach((item) => {
      line += item.str || "";
      if (item.hasEOL) {
        if (line.trim()) lines.push(line.trim());
        line = "";
      } else {
        line += " ";
      }
    });
    if (line.trim()) lines.push(line.trim());
    if (lines.length) pages.push({ pageNumber, text: lines.join("\n") });
  }
  return { pages };
}

function uploadAdminDocument(event, fileInput) {
  event.preventDefault();
  const file = fileInput.files[0];
  if (!file) {
    toast("请先选择 PDF 或 TXT 文件。");
    return;
  }
  void (async () => {
    const form = $("#doc-upload-form");
    const submitButton = form.querySelector("button[type='submit']");
    const submitText = submitButton?.querySelector("span");
    if (submitButton) submitButton.disabled = true;
    if (submitText) submitText.textContent = "解析并切分中...";
    try {
      toast("正在读取文档并自动切分，请稍候。");
      const extracted = await extractDocumentText(file);
      const response = await fetch("/api/admin/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: file.name,
          fileType: file.name.toLowerCase().endsWith(".pdf") ? "PDF" : "TXT",
          stage: $("#doc-stage").value,
          subject: $("#doc-subject").value,
          sizeBytes: file.size,
          ...extracted
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error?.message || "文档上传失败。");
      const doc = normalizeAdminDocumentsResponse(result.document);
      state.docs.unshift(doc);
      state.activeDocId = doc.id;
      state.activeChunkId = doc.chunkList[0]?.id || null;
      state.currentView = "admin-chunks";
      toast(`已自动切分为 ${doc.chunks} 个文本块，正在自动生成向量。`);
      renderApp();
    } catch (error) {
      toast(error.message);
      if (submitButton) submitButton.disabled = false;
      if (submitText) submitText.textContent = "加入知识库";
    }
  })();
}

async function deleteAdminDocument(documentId) {
  const doc = getDocById(documentId);
  if (!doc) return;
  try {
    if (doc.persisted) {
      const response = await fetch(`/api/admin/documents/${doc.serverId}`, {
        method: "DELETE",
        credentials: "same-origin"
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error?.message || "文档删除失败。");
    }
    state.docs = state.docs.filter((item) => item.id !== documentId);
    state.activeDocId = state.docs[0]?.id || null;
    state.activeChunkId = state.docs[0]?.chunkList?.[0]?.id || null;
    toast("文档已删除。");
    renderApp();
  } catch (error) {
    toast(error.message);
  }
}

function bindAdminDocs() {
  bindVectorButtons();
  const fileInput = $("#doc-file");
  fileInput.addEventListener("change", () => {
    $("#doc-file-name").textContent = fileInput.files[0]?.name || "选择或拖入教辅资料";
  });

  $("#doc-upload-form").addEventListener("submit", (event) => uploadAdminDocument(event, fileInput));

  $$("[data-action='preview-doc']").forEach((button) => {
    button.addEventListener("click", () => openAdminDocument(button.dataset.id));
  });

  $$("[data-action='delete-doc']").forEach((button) => {
    button.addEventListener("click", () => deleteAdminDocument(button.dataset.id));
  });

  $("[data-action='goto-chunks']").addEventListener("click", () => {
    openAdminDocument(state.activeDocId);
  });
}

function bindAdminChunks() {
  bindVectorButtons();
  const documentSelect = $("#chunk-doc-select");
  if (documentSelect) documentSelect.addEventListener("change", (event) => {
    state.activeDocId = event.target.value;
    const doc = getActiveDoc();
    state.activeChunkId = doc?.chunkList?.[0]?.id || null;
    if (doc?.persisted && !doc.chunksLoaded) loadDocumentChunks(doc);
    else renderApp();
  });

  $$(".chunk-index").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeChunkId = button.dataset.chunkId;
      renderApp();
    });
  });

  const backButton = $("[data-action='back-docs']");
  if (backButton) backButton.addEventListener("click", () => {
    state.currentView = "admin-docs";
    renderApp();
  });
}

function bindVectorButtons() {
  $$("[data-action='vectorize-doc']").forEach((button) => {
    button.addEventListener("click", async () => {
      const doc = getDocById(button.dataset.id);
      if (!doc || vectorBusy(doc)) return;
      button.disabled = true;
      try {
        const response = await fetch(`/api/admin/documents/${doc.serverId}/vectorize`, { method: "POST", credentials: "same-origin" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || "向量任务创建失败。");
        doc.status = "pending_vector";
        doc.vectorCompleted = 0;
        doc.errorMessage = "";
        toast(result.queued ? "已加入向量化队列。" : "文档正在处理中。");
        await loadAdminDocuments(true);
      } catch (error) { button.disabled = false; toast(error.message); }
    });
  });
}

function bindWrongbookList() {
  $("[data-action='reload-wrong']")?.addEventListener("click", () => loadWrongbook());
  if (!state.wrongbook.loaded && !state.wrongbook.loading && !state.wrongbook.error) loadWrongbook();
}

async function wrongbookRequest(path = "", method = "GET", body) {
  const response = await fetch(`/api/wrong-questions${path}`, {
    method, credentials: "same-origin",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "错题操作失败，请重试。");
  return result;
}

async function apiJson(path, method, body) {
  const response = await fetch(path, {
    method, credentials: "same-origin",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "请求失败，请重试。");
  return result;
}

async function loadWrongbook() {
  const book = state.wrongbook;
  if (book.loading) return;
  const admin = state.role === "admin";
  book.loading = true;
  try {
    if (admin) {
      const response = await fetch("/api/admin/wrong-questions", { credentials: "same-origin" });
      if (!response.ok) throw new Error("无法读取错题汇总，请重试。");
      book.overview = await response.json();
    } else {
      book.items = (await wrongbookRequest()).items;
    }
    book.loaded = true;
    book.error = "";
  } catch (error) {
    book.error = error.message;
  } finally {
    book.loading = false;
    if (book === state.wrongbook && state.authenticated && (admin ? state.currentView === "admin-wrong" : ["wrongbook", "qa"].includes(state.currentView))) renderApp();
  }
}

async function sendQuestion() {
  if (state.streaming) return;
  const accountState = state.wrongbook;
  const session = getCurrentSession();
  const { stage, subject } = state;
  const mode = state.mode === "explain" ? "知识点讲解模式" : "思路启发模式";
  let content = "";
  let image = null;
  let hasExtraNote = false;
  const type = state.inputMode;

  if (state.inputMode === "text") {
    content = $("#question-input").value.trim();
    if (!content) {
      toast("先输入一个问题吧。");
      return;
    }
  } else {
    if (!imageQuestionReady()) return;
    image = state.imageQuestion.image;
    hasExtraNote = Boolean(state.imageQuestion.text?.trim());
    // 没有补充说明时给一句默认指令，让视觉模型直接读图作答
    content = state.imageQuestion.text.trim() || "请仔细看这张题目图片，读懂题目后给出完整解答。";
    clearImageQuestion();
  }

  const userMessage = {
    id: `u${Date.now()}`,
    role: "user",
    type,
    content,
    image
  };
  session.messages.push(userMessage);
  session.title = type === "image" && !hasExtraNote
    ? "图片题目解析"
    : createSessionTitle(content);
  session.stage = stage;
  session.subject = subject;
  session.updatedAt = "刚刚";

  state.streaming = true;
  const recommendations = createRecommendations(subject);
  const aiMessage = {
    id: `a${Date.now()}`,
    role: "ai",
    mode,
    content: "",
    streaming: true,
    feedback: null,
    favorited: false,
    questionMeta: { question: content, knowledgePoint: recommendations[0] || "" },
    sources: null,
    recommendations
  };
  session.messages.push(aiMessage);
  renderApp();
  aiMessage.analyticsPromise = logQuestionToAnalytics(aiMessage, {
    sessionId: session.id,
    stage,
    subject,
    mode: aiMessage.mode,
    question: content,
    imageAttached: Boolean(image),
    knowledgePoint: aiMessage.recommendations[0] || "未分类",
    captureSources: true
  });
  const recordId = await aiMessage.analyticsPromise;
  if (accountState !== state.wrongbook) return;
  userMessage.analyticsId = recordId;
  if (!recordId) toast("问答存档暂时不可用，本次回答不会保存到历史。");
  renderApp();
  await streamAgentAnswer(aiMessage, {
    message: content,
    image,
    stage,
    subject,
    mode: aiMessage.mode,
    threadId: session.id,
    recordId
  });
}

async function logQuestionToAnalytics(message, payload) {
  const accountState = state.wrongbook;
  try {
    const response = await fetch("/api/analytics/questions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.recordId) {
      message.analyticsId = result.recordId;
      message.sources = Array.isArray(result.sources) ? result.sources : null;
      if (result.warning && state.wrongbook === accountState) toast(result.warning);
      if (message.pendingFeedback) submitFeedbackAnalytics(message);
      return result.recordId;
    }
  } catch {
    // 统计写入失败不应阻断当前 AI 问答。
  }
  return null;
}

async function streamAgentAnswer(message, payload) {
  const accountState = state.wrongbook;
  let reader;
  let saved = false;
  let streamError = null;
  try {
    const response = await fetch("/api/ai/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error?.message || "AI 服务暂时不可用。");
    }
    if (!response.body) throw new Error("当前浏览器不支持流式回答。");

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let completed = false;

    const consumeEvent = (rawEvent) => {
      const data = rawEvent
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      if (!data) return;
      const event = JSON.parse(data);
      if (event.type === "chunk") {
        message.content += event.content || "";
        const bubble = $(`[data-message-id="${message.id}"] .bubble`);
        if (bubble) {
          bubble.innerHTML = renderMarkdown(message.content);
          const chat = $("#chat-window");
          chat.scrollTop = chat.scrollHeight;
        }
      }
      if (event.type === "retrying") {
        toast(event.message || "AI 连接暂时失败，正在自动重试。");
        const bubble = $(`[data-message-id="${message.id}"] .bubble`);
        if (bubble) bubble.textContent = event.message || "正在自动重试...";
      }
      if (event.type === "error") streamError = new Error(event.message || "AI 服务返回错误。");
      if (event.type === "done") {
        saved = event.saved === true;
        completed = true;
      }
    };

    while (!completed) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      events.forEach(consumeEvent);
      if (done) break;
    }
    if (buffer.trim()) consumeEvent(buffer);
    if (streamError) throw streamError;
    if (!completed) throw new Error("AI 连接中断，回答尚未完成，请重新提问。");
    if (!message.content.trim()) throw new Error("AI 没有返回可展示的回答。");
  } catch (error) {
    const partialAnswer = message.content;
    message.content = `### 暂时无法回答\n\n${error.message}\n\n请检查配置后重试；如果问题持续存在，请查看 Node 服务窗口中的 Python Agent 错误详情。`;
    if (partialAnswer) message.content += `\n\n### 已生成的部分内容\n\n${partialAnswer}`;
    if (accountState === state.wrongbook) toast(error.message);
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    message.streaming = false;
    if (accountState !== state.wrongbook) return;
    state.streaming = false;
    message.answerSavePromise = saved ? Promise.resolve(true) : saveAnswerToAnalytics(message);
    renderApp();
    loadAgentHealth();
    const persisted = await message.answerSavePromise;
    if (accountState !== state.wrongbook) return;
    if (!persisted && message.analyticsId) toast("这条回答暂未保存到历史。");
    else if (persisted && !streamError && !message.content.startsWith("### 暂时无法回答")) toast("回答已完成并保存到历史。");
  }
}

async function saveAnswerToAnalytics(message) {
  const analyticsId = message.analyticsId || (message.analyticsPromise ? await message.analyticsPromise : null);
  if (!analyticsId) return false;
  const failed = message.content.startsWith("### 暂时无法回答");
  try {
    const response = await fetch(`/api/analytics/questions/${analyticsId}/answer`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        answer: message.content,
        status: failed ? "failed" : "completed"
      })
    });
    return response.ok;
  } catch {
    return false;
  }
}

function createRecommendations(subject = state.subject) {
  const map = {
    数学: ["一次函数", "待定系数法", "方程建模"],
    英语: ["主旨大意题", "长难句分析", "时态辨析"],
    语文: ["中心句定位", "修辞手法", "古诗意象"],
    物理: ["受力分析", "浮力公式", "电路判断"],
    化学: ["化学方程式", "物质分类", "实验现象"],
    生物: ["细胞结构", "生态系统", "遗传规律"],
    历史: ["时间轴梳理", "原因影响", "材料题方法"],
    地理: ["等高线", "气候类型", "区域定位"]
  };
  return map[subject] || ["基础概念", "解题步骤", "易错点"];
}

function setFeedback(messageId, feedback) {
  const message = findMessage(messageId);
  if (!message) return;
  message.feedback = feedback;
  message.pendingFeedback = feedback;
  submitFeedbackAnalytics(message);
  toast(feedback === "useful" ? "感谢反馈：已标记有用。" : "感谢反馈：已标记无用，将用于改进检索。");
  renderApp();
}

function submitFeedbackAnalytics(message) {
  if (!message.analyticsId || !message.pendingFeedback) return;
  const feedback = message.pendingFeedback;
  fetch(`/api/analytics/questions/${message.analyticsId}/feedback`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ feedback })
  }).then((response) => {
    if (response.ok && message.pendingFeedback === feedback) message.pendingFeedback = null;
  }).catch(() => {
    // 反馈接口失败不回滚本地交互，避免影响学生继续学习。
  });
}

function favoriteAnswer(messageId) {
  const message = findMessage(messageId);
  if (!message) return;
  message.favorited = !message.favorited;
  if (message.favorited) {
    state.favorites.unshift({
      id: `f${Date.now()}`,
      title: getCurrentSession().title,
      subject: state.subject,
      stage: state.stage,
      answer: stripMarkdown(message.content).slice(0, 150),
      createdAt: "刚刚"
    });
    toast("已收藏这条回答。");
  } else {
    toast("已取消收藏标记。");
  }
  renderApp();
}

async function openWrongModal(messageId) {
  const message = messageId ? findMessage(messageId) : null;
  const book = state.wrongbook;
  const recordId = message ? message.analyticsId || await message.analyticsPromise : null;
  if (book !== state.wrongbook || !state.authenticated) return;
  if (message && !recordId) return toast("该回答尚未保存，暂不能关联到错题。");
  if (message?.answerSavePromise && !await message.answerSavePromise) return toast("原回答未成功保存，可在错题本手动添加。");
  if (book !== state.wrongbook || !state.authenticated) return;
  const existing = recordId && book.items.find((item) => item.qaRecordId === recordId);
  if (existing) return openWrongReview(existing.id, document.activeElement);
  const origin = document.activeElement;
  const pairedQuestion = message && state.sessions.flatMap((session) => session.messages).find((item) => item.role === "user" && item.analyticsId === recordId);
  const source = message?.questionMeta || { question: pairedQuestion?.content || "", knowledgePoint: message?.recommendations?.[0] || "" };
  const manual = !recordId;
  const dialog = renderWrongDialog("加入错题笔记本", `
    <form class="wrong-form">
      <label for="wrong-title">错题标题</label>
      <input id="wrong-title" name="title" maxlength="120" value="${escapeHtml(manual ? "" : source.question.replace(/\s+/g, " ").slice(0, 100))}" required />
      ${manual ? `<div class="wrong-form-selects">${renderSelect("wrong-stage", "学段", stages, state.stage)}${renderSelect("wrong-subject", "学科", subjects, state.subject)}</div>
        <label for="wrong-question">题干</label><textarea id="wrong-question" name="question" rows="3" maxlength="5000" required></textarea>
        <label for="wrong-answer">参考答案（选填）</label><textarea id="wrong-answer" name="answer" rows="2" maxlength="10000"></textarea>` : ""}
      <label for="wrong-point">知识点（选填）</label>
      <input id="wrong-point" name="knowledgePoint" maxlength="128" value="${escapeHtml(source.knowledgePoint === "未分类" ? "" : source.knowledgePoint)}" />
      <label for="wrong-reason">错因与复盘</label><textarea id="wrong-reason" name="reason" rows="3" maxlength="2000" required></textarea>
      <p class="auth-message hidden" role="alert"></p>
      <div class="wrong-dialog-actions"><button class="primary-button" type="submit"><i data-lucide="plus"></i><span>保存错题</span></button></div>
    </form>`, origin);
  $("form", dialog).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $("button[type='submit']", form);
    const body = Object.fromEntries(new FormData(form));
    if (manual) Object.assign(body, { stage: $("#wrong-stage").value, subject: $("#wrong-subject").value });
    else body.qaRecordId = recordId;
    button.disabled = true;
    try {
      const result = await wrongbookRequest("", "POST", body);
      if (book !== state.wrongbook) return;
      storeWrongItem(result.item);
      book.filter = "due";
      if (dialog.isConnected) dialog.close();
      if (["qa", "wrongbook"].includes(state.currentView)) renderApp();
      toast(result.created ? "错题已加入待复习。" : "这条问答已在错题本中，原复习进度已保留。");
    } catch (error) {
      if (!dialog.isConnected) return;
      const field = $(".auth-message", form);
      field.textContent = error.message;
      field.classList.remove("hidden");
      button.disabled = false;
    }
  });
}

function storeWrongItem(item) {
  const book = state.wrongbook;
  book.items = [item, ...book.items.filter((existing) => existing.id !== item.id)]
    .sort((left, right) => (left.nextReviewAt ?? Infinity) - (right.nextReviewAt ?? Infinity) || right.id - left.id);
}

function renderWrongDialog(title, content, origin) {
  const root = $("#modal-root");
  root.innerHTML = `<dialog class="wrong-dialog" aria-labelledby="wrong-dialog-title">
    <header class="modal-head"><h3 id="wrong-dialog-title">${escapeHtml(title)}</h3>
      <button class="icon-button" type="button" data-wrong-close aria-label="关闭" title="关闭"><i data-lucide="x"></i></button>
    </header>
    <div class="wrong-dialog-body">${content}</div>
  </dialog>`;
  const dialog = $("dialog", root);
  $("[data-wrong-close]", dialog).addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (origin?.isConnected) origin.focus();
  });
  hydrateIcons();
  dialog.showModal();
  return dialog;
}

async function openWrongReview(id, origin) {
  const book = state.wrongbook;
  const dialog = renderWrongDialog("错题复习", '<p role="status">正在加载题目…</p>', origin);
  const body = $(".wrong-dialog-body", dialog);
  try {
    const { item } = await wrongbookRequest(`/${id}`);
    if (!dialog.open || book !== state.wrongbook) return;
    const status = wrongStatus(item);
    body.innerHTML = `
      <h4>${escapeHtml(item.title)}</h4>
      <p class="wrong-review-meta">${[item.stage, item.subject, item.knowledgePoint, wrongStatusLabels[status]].filter(Boolean).map(escapeHtml).join(" · ")}</p>
      ${status === "upcoming" ? `<p class="rag-meta">这道错题下次复习时间是 ${wrongDate(item.nextReviewAt)}。间隔复习是为了记得更牢，你也可以现在就点下面的按钮提前练。</p>` : ""}
      <div class="wrong-review-paper question-text">${escapeHtml(item.question)}</div>
      <p class="question-text wrong-review-reason"><strong>错因：</strong>${escapeHtml(item.reason)}</p>
      <details class="wrong-answer"><summary>查看参考答案</summary><div class="question-text">${escapeHtml(item.answer || "这道错题没有保存参考答案。")}</div></details>
      <p class="auth-message hidden" role="alert"></p>
      <div class="wrong-dialog-actions">
        <button class="ghost-button" type="button" data-start-practice><i data-lucide="pen-line"></i><span>练一道类似题</span></button>
        <button class="ghost-button" type="button" data-search-related><i data-lucide="search"></i><span>搜索相关题目</span></button>
        <button class="ghost-button" type="button" data-outcome="retry"><i data-lucide="refresh-cw"></i><span>仍需复习</span></button>
        ${status === "mastered" ? "" : '<button class="primary-button" type="button" data-outcome="mastered"><i data-lucide="check"></i><span>已掌握</span></button>'}
      </div>
      <div class="related-questions hidden" data-related-box></div>`;
    hydrateIcons();
    const buttons = $$("[data-outcome]", body);
    const practiceButton = $("[data-start-practice]", body);
    const searchButton = $("[data-search-related]", body);

    // 「搜索相关题目」：用题干+知识点检索知识库里的相关片段（复用 /api/knowledge/search）
    searchButton?.addEventListener("click", async () => {
      const box = $("[data-related-box]", body);
      if (!box.classList.contains("hidden")) { box.classList.add("hidden"); return; }
      box.classList.remove("hidden");
      box.innerHTML = '<p role="status">正在检索相关题目…</p>';
      try {
        const query = [item.title, item.knowledgePoint, item.question].filter(Boolean).join(" ").slice(0, 500);
        const result = await apiJson("/api/knowledge/search", "POST", {
          q: query, stage: item.stage, subject: item.subject, topK: 5
        });
        const list = result.sources || [];
        const note = result.warning ? `<p class="rag-meta">${escapeHtml(result.warning)}</p>` : "";
        box.innerHTML = note + (list.length
          ? `<h5>相关题目 / 知识点（知识库）</h5><ol class="related-list">${list.map((entry) => {
              const title = entry.chunkTitle || entry.title || "相关片段";
              const text = String(entry.content || "").slice(0, 160);
              const page = entry.pageNumber ? ` · 第 ${entry.pageNumber} 页` : "";
              return `<li><strong>${escapeHtml(title)}${escapeHtml(page)}</strong><p>${escapeHtml(text)}</p></li>`;
            }).join("")}</ol>`
          : '<p class="rag-meta">知识库里暂时没有检索到相关题目，可先让老师上传相关资料。</p>');
        hydrateIcons();
      } catch (error) {
        box.innerHTML = `<p class="rag-error" role="alert">检索失败：${escapeHtml(error.message)}</p>`;
      }
    });

    practiceButton?.addEventListener("click", () => openVariantPractice(id, dialog, origin));
    buttons.forEach((button) => button.addEventListener("click", async () => {
      // 点「已掌握」时：先做一道类似题验证，答对才算真掌握（时长由题目智能估算）
      if (button.dataset.outcome === "mastered" && status !== "mastered") {
        toast("先做一道类似题，答对才算真正掌握。");
        openVariantPractice(id, dialog, origin, { verifyMastery: true });
        return;
      }
      buttons.forEach((choice) => { choice.disabled = true; });
      if (practiceButton) practiceButton.disabled = true;
      try {
        const result = await wrongbookRequest(`/${id}/review`, "POST", { outcome: button.dataset.outcome, version: item.reviewCount });
        if (book !== state.wrongbook) return;
        storeWrongItem(result.item);
        if (dialog.open) dialog.close();
        if (["qa", "wrongbook"].includes(state.currentView)) renderApp();
        toast(result.item.nextReviewAt ? `下次复习：${wrongDate(result.item.nextReviewAt)}` : "已标记为掌握。");
      } catch (error) {
        if (!dialog.open) return;
        const info = $(".auth-message", body);
        info.textContent = error.message;
        info.classList.remove("hidden");
        buttons.forEach((choice) => { choice.disabled = false; });
        if (practiceButton) practiceButton.disabled = false;
      }
    }));
  } catch (error) {
    if (dialog.open) body.innerHTML = `<p role="alert">${escapeHtml(error.message)}</p>`;
  }
}

function openInfoModal(title, body) {
  $("#modal-root").innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal">
        <div class="modal-head">
          <h3>${escapeHtml(title)}</h3>
          <button class="icon-button" type="button" data-action="close-modal" aria-label="关闭" title="关闭"><i data-lucide="x"></i></button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-actions"><button class="primary-button" type="button" data-action="close-modal">知道了</button></div>
      </div>
    </div>
  `;
  hydrateIcons();
  $$("[data-action='close-modal']").forEach((button) => button.addEventListener("click", closeModal));
}

function closeModal() {
  $("#modal-root").innerHTML = "";
}

function openProfileModal() {
  const isStudent = state.role === "student";
  const profile = isStudent ? state.user.student : state.user.admin;
  const name = profile.name || "";
  const grade = isStudent ? profile.grade || "初一" : "";
  const className = isStudent ? profile.className || "待设置" : profile.title || "教师 / 管理员";
  $("#modal-root").innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title">
      <div class="modal">
        <div class="modal-head">
          <div>
            <h3 id="profile-modal-title">修改个人信息</h3>
            <p class="modal-subtitle">${isStudent ? "更新你的学习档案信息。" : "更新你的后台身份信息。"}</p>
          </div>
          <button class="icon-button" type="button" data-action="close-modal" aria-label="关闭" title="关闭"><i data-lucide="x"></i></button>
        </div>
        <div class="modal-body profile-form">
          <label class="field-label" for="profile-name">姓名 / 称呼</label>
          <div class="input-shell"><i data-lucide="user-round"></i><input id="profile-name" maxlength="64" value="${escapeHtml(name)}" /></div>
          ${isStudent ? `
            <label class="field-label" for="profile-grade">学段 / 年级</label>
            <div class="select-shell"><i data-lucide="school"></i><select id="profile-grade">
              ${["小学", "初一", "初二", "初三"].map((item) => `<option value="${item}" ${item === grade ? "selected" : ""}>${item}</option>`).join("")}
            </select></div>
            <label class="field-label" for="profile-class">班级</label>
            <div class="input-shell"><i data-lucide="users"></i><input id="profile-class" maxlength="64" value="${escapeHtml(className)}" placeholder="例如：3 班" /></div>
          ` : `
            <label class="field-label" for="profile-class">职位 / 身份</label>
            <div class="input-shell"><i data-lucide="briefcase-business"></i><input id="profile-class" maxlength="64" value="${escapeHtml(className)}" placeholder="例如：数学教师 / 管理员" /></div>
          `}
          <p id="profile-message" class="auth-message hidden" role="status" aria-live="polite"></p>
        </div>
        <div class="modal-actions">
          <button class="ghost-button" type="button" data-action="close-modal">取消</button>
          <button class="primary-button" type="button" data-action="save-profile"><i data-lucide="check"></i><span>保存修改</span></button>
        </div>
      </div>
    </div>
  `;
  hydrateIcons();
  $$(`[data-action='close-modal']`).forEach((button) => button.addEventListener("click", closeModal));
  $(`[data-action='save-profile']`).addEventListener("click", saveProfile);
  $("#profile-name").focus();
}

async function saveProfile() {
  const saveButton = $("[data-action='save-profile']");
  const message = $("#profile-message");
  const name = $("#profile-name").value.trim();
  const className = $("#profile-class").value.trim();
  const grade = state.role === "student" ? $("#profile-grade").value : "";
  if (!name) {
    message.textContent = "请填写姓名或称呼。";
    message.classList.remove("hidden", "success");
    return;
  }
  saveButton.disabled = true;
  saveButton.querySelector("span").textContent = "保存中...";
  message.classList.add("hidden");
  try {
    const response = await fetch("/api/auth/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ name, grade, className })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "个人信息保存失败。");
    applyAuthenticatedUser(result.user);
    closeModal();
    toast("个人信息已更新。");
  } catch (error) {
    message.textContent = error.message;
    message.classList.remove("hidden", "success");
    saveButton.disabled = false;
    saveButton.querySelector("span").textContent = "保存修改";
  }
}

function clearImageQuestion() {
  state.imageQuestion?.controller?.abort();
  state.imageQuestion = null;
}

function updateImageComposer(draft) {
  if (state.imageQuestion === draft && state.authenticated && state.currentView === "qa" && state.inputMode === "image") renderApp();
}

async function recognizeImageQuestion(draft) {
  if (!draft?.image) return;
  const controller = new AbortController();
  draft.controller?.abort();
  Object.assign(draft, { controller, status: "recognizing", error: "", needsReview: false });
  updateImageComposer(draft);
  try {
    const response = await fetch("/api/ai/image-question/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: controller.signal,
      body: JSON.stringify({ image: draft.image })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.text !== "string" || !result.text.trim()) throw new Error(result.error?.message || "识别失败，请重试或手动输入题干。");
    if (controller.signal.aborted || state.imageQuestion !== draft) return;
    Object.assign(draft, { status: "ready", text: result.text.slice(0, imageQuestionMaxLength), needsReview: result.needsReview === true });
  } catch (error) {
    if (controller.signal.aborted || state.imageQuestion !== draft) return;
    Object.assign(draft, { status: "failed", error: error.message });
  } finally {
    if (draft.controller === controller) draft.controller = null;
  }
  updateImageComposer(draft);
}

function handleImageSelection(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size === 0 || file.size > 5 * 1024 * 1024) {
    toast("请选择不超过 5 MB 的 PNG、JPG 或 WebP 题图。");
    event.target.value = "";
    return;
  }
  clearImageQuestion();
  const draft = { image: null, fileName: file.name, text: "", status: "reading", error: "", needsReview: false, controller: null };
  state.imageQuestion = draft;
  updateImageComposer(draft);
  const reader = new FileReader();
  reader.onload = () => {
    if (state.imageQuestion !== draft) return;
    draft.image = reader.result;
    // 不再做 OCR 转写：图片直接发给 AI，由视觉模型读取作答
    draft.status = "ready";
    updateImageComposer(draft);
  };
  reader.onerror = () => {
    Object.assign(draft, { status: "failed", error: "无法读取题图，请重新选择。" });
    updateImageComposer(draft);
  };
  reader.readAsDataURL(file);
}

function renderCharts() {
  const data = state.dashboard.data;
  const subjectData = data?.subjectStats || [];
  const knowledgeData = data?.knowledgeStats || [];
  const feedbackData = data?.feedbackStats || [];
  if (!window.echarts) {
    $("#subject-chart").innerHTML = chartFallback(subjectData, "暂无学生提问数据");
    $("#knowledge-chart").innerHTML = chartFallback(knowledgeData, "暂无知识点数据");
    $("#feedback-chart").innerHTML = chartFallback(feedbackData, "暂无反馈数据");
    return;
  }

  if (!data) {
    $("#subject-chart").innerHTML = chartFallback([], state.dashboard.loading ? "正在加载统计数据..." : "暂无学生提问数据");
    $("#knowledge-chart").innerHTML = chartFallback([], state.dashboard.loading ? "正在加载统计数据..." : "暂无知识点数据");
    $("#feedback-chart").innerHTML = chartFallback([], state.dashboard.loading ? "正在加载统计数据..." : "暂无反馈数据");
    return;
  }

  if (!subjectData.length && !knowledgeData.length && !feedbackData.length) {
    $("#subject-chart").innerHTML = chartFallback([], "暂无学生提问数据");
    $("#knowledge-chart").innerHTML = chartFallback([], "暂无知识点数据");
    $("#feedback-chart").innerHTML = chartFallback([], "暂无反馈数据");
    return;
  }

  const subjectChart = echarts.init($("#subject-chart"));
  subjectChart.setOption({
    color: ["#0f7f80"],
    tooltip: {},
    grid: { left: 42, right: 12, top: 24, bottom: 36 },
    xAxis: { type: "category", data: subjectData.map((item) => item.name), axisTick: { show: false } },
    yAxis: { type: "value" },
    series: [{ type: "bar", data: subjectData.map((item) => item.value), barWidth: 24, itemStyle: { borderRadius: [6, 6, 0, 0] } }]
  });

  const knowledgeChart = echarts.init($("#knowledge-chart"));
  knowledgeChart.setOption({
    color: ["#ef6d58"],
    tooltip: {},
    grid: { left: 76, right: 16, top: 12, bottom: 20 },
    xAxis: { type: "value" },
    yAxis: { type: "category", inverse: true, data: knowledgeData.map((item) => item.name), axisTick: { show: false } },
    series: [{ type: "bar", data: knowledgeData.map((item) => item.value), barWidth: 12, itemStyle: { borderRadius: [0, 6, 6, 0] } }]
  });

  const feedbackChart = echarts.init($("#feedback-chart"));
  feedbackChart.setOption({
    color: ["#7bbf91", "#c64d46"],
    tooltip: { trigger: "item" },
    series: [
      {
        type: "pie",
        radius: ["48%", "72%"],
        center: ["50%", "52%"],
        data: feedbackData,
        label: { formatter: "{b}\n{d}%" }
      }
    ]
  });

  window.addEventListener("resize", () => {
    subjectChart.resize();
    knowledgeChart.resize();
    feedbackChart.resize();
  }, { once: true });
}

function chartFallback(data, emptyText = "暂无统计数据") {
  if (!data.length) return renderEmpty("chart-no-axes-combined", emptyText);
  return `<ul class="question-list">${data.map((item) => `<li class="question-item"><strong>${escapeHtml(item.name)}</strong><p>${formatMetric(item.value)}</p></li>`).join("")}</ul>`;
}

function exportStats() {
  const data = state.dashboard.data;
  if (!data) {
    toast("统计数据尚未加载完成。");
    return;
  }
  const rows = [
    ["统计类型", "名称", "数量"],
    ...data.subjectStats.map((item) => ["各学科提问数量", item.name, item.value]),
    ...data.knowledgeStats.map((item) => ["高频知识点 TOP10", item.name, item.value]),
    ...data.feedbackStats.map((item) => ["用户反馈", item.name, item.value])
  ];

  if (window.XLSX) {
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "知学伴统计");
    XLSX.writeFile(workbook, "知学伴统计看板.xlsx");
    toast("Excel 已导出。");
    return;
  }

  const csv = rows.map((row) => row.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "知学伴统计看板.csv";
  link.click();
  URL.revokeObjectURL(url);
  toast("已以 CSV 格式导出。");
}

function createNewSession() {
  stopSpeaking();
  stopVoiceInput();
  const id = `s${Date.now()}`;
  state.sessions.unshift({
    id,
    title: "新的学习会话",
    stage: state.stage,
    subject: state.subject,
    updatedAt: "刚刚",
    messages: [
      {
        id: `welcome${Date.now()}`,
        role: "ai",
        mode: "知识点讲解模式",
        feedback: null,
        favorited: false,
        sources: [],
        recommendations: [],
        content: "你好，我是知学伴。可以输入文字题，也可以上传题目图片。我会尽量把答案、依据来源和相关知识点一起讲清楚。"
      }
    ]
  });
  state.currentSessionId = id;
  state.currentView = "qa";
  renderApp();
}

function deleteSession(id) {
  if (state.sessions.length <= 1) {
    toast("至少保留一个会话。");
    return;
  }
  state.sessions = state.sessions.filter((session) => session.id !== id);
  if (state.currentSessionId === id) state.currentSessionId = state.sessions[0].id;
  toast("会话已删除。");
  renderApp();
}

function updateSessionTags() {
  const session = getCurrentSession();
  session.stage = state.stage;
  session.subject = state.subject;
}

function getCurrentSession() {
  return state.sessions.find((session) => session.id === state.currentSessionId) || state.sessions[0];
}

function getDocById(id) {
  return state.docs.find((doc) => doc.id === id);
}

function getActiveDoc() {
  return getDocById(state.activeDocId) || state.docs[0];
}

function findMessage(id) {
  return state.sessions.flatMap((session) => session.messages).find((message) => message.id === id);
}

function createSessionTitle(content) {
  const plain = content.replace(/\s+/g, " ").trim();
  return plain.length > 14 ? `${plain.slice(0, 14)}...` : plain || "图片题目解析";
}

function renderMarkdown(markdown) {
  const withMath = escapeMath(markdown);
  if (window.marked) {
    return marked.parse(withMath, { mangle: false, headerIds: false });
  }
  return withMath
    .split("\n")
    .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : ""))
    .join("");
}

function escapeMath(markdown) {
  return markdown
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, math) => `<div class="katex-display">${renderMath(math, true)}</div>`)
    .replace(/\$([^$\n]+?)\$/g, (_, math) => renderMath(math, false));
}

function renderMath(math, displayMode) {
  if (window.katex) {
    try {
      return katex.renderToString(math, { displayMode, throwOnError: false });
    } catch (error) {
      return escapeHtml(math);
    }
  }
  return `<code>${escapeHtml(math)}</code>`;
}

function stripMarkdown(text) {
  return text
    .replace(/\$\$?/g, "")
    .replace(/[#*_`>\-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toast(message) {
  const container = $("#toast-container");
  const item = document.createElement("div");
  item.className = "toast";
  item.innerHTML = `<i data-lucide="info"></i><span>${escapeHtml(message)}</span>`;
  container.appendChild(item);
  hydrateIcons();
  setTimeout(() => item.remove(), 3000);
}
