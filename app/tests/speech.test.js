const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const frontend = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");

// 从 app.js 中抽取三个纯函数（无 DOM 依赖）放到隔离上下文执行
const ctx = vm.createContext({ String, Math, Object, Array });
const start = frontend.indexOf("// 把 Markdown + LaTeX 回答清洗成适合朗读的纯文本");
const end = frontend.indexOf("function pickChineseVoice()");
const source = frontend.slice(start, end);
vm.runInContext(source, ctx);

test("answerToSpeechText 去除 Markdown 标记与块级符号", () => {
  const md = "### 一次函数的性质\n\n**k 决定方向**，*b 是截距*。\n- 当 k>0 上升\n> 引用一句话";
  const out = ctx.answerToSpeechText(md);
  assert.ok(!out.includes("###"), "应去掉标题标记");
  assert.ok(!out.includes("**"), "应去掉加粗标记");
  assert.ok(!out.includes("引用一句话") === false, "引用正文应保留");
  assert.ok(!/^\s*>\s/m.test(out), "不应残留行首引用标记");
  assert.ok(out.includes("k 决定方向"), "应保留正文");
});

test("answerToSpeechText 把行内公式转成中文读法", () => {
  const out = ctx.answerToSpeechText("所以 $y = 2x$ 是一条直线。");
  assert.ok(out.includes("等于"), "等号应读成'等于'：\n" + out);
  assert.ok(!out.includes("$"), "不应残留美元符号：" + out);
});

test("latexToSpeech 转换常见符号", () => {
  assert.match(ctx.latexToSpeech("x^2"), /次方/);
  assert.match(ctx.latexToSpeech("\\frac{1}{2}"), /除以/);
  assert.match(ctx.latexToSpeech("\\alpha + \\beta"), /阿尔法/);
});

test("latexToSpeech 对复杂公式给出提示而不是乱码", () => {
  const out = ctx.latexToSpeech("\\begin{matrix}1&2\\\\3&4\\end{matrix}");
  assert.ok(out.includes("公式"), "复杂公式应读成提示：" + out);
});

test("splitSpeechChunks 按句切分且每段不超长", () => {
  const long = "第一句话很短。第二句话也非常短！第三句同样不长；第四句来了。第五句结束。".repeat(8);
  const chunks = ctx.splitSpeechChunks(long, 60);
  assert.ok(chunks.length > 1, "长文本应被切成多段");
  chunks.forEach((chunk) => {
    assert.ok(chunk.length <= 130, "每段不应明显超过上限：" + chunk.length);
  });
  assert.equal(chunks.join("").replace(/[，。！？；\s]/g, ""), long.replace(/[，。！？；\s]/g, ""), "切分后内容不应丢失");
});

test("splitSpeechChunks 短文本保持单段", () => {
  const chunks = ctx.splitSpeechChunks("一句话。", 110);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0], "一句话。");
});
