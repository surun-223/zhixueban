const topics = [
  { id: "linear-equation", name: "一元一次方程", matches: /一元一次|解方程|等式的性质/u,
    build: (a, b) => ({ stem: "解方程 " + a + "x + " + b + " = " + (a * (b + 2) + b) + "，求 x。", value: b + 2,
      explanation: "等式两边先减去 " + b + "，再除以 " + a + "，得到 x = " + (b + 2) + "。" }) },
  { id: "linear-function", name: "一次函数", matches: /一次函数|待定系数|斜率|正比例函数/u,
    build: (a, b) => ({ stem: "一次函数 y = " + a + "x − " + b + "。当 x = " + (b + 1) + " 时，求 y。", value: a * (b + 1) - b,
      explanation: "用 " + (b + 1) + " 替换式子里的 x。先计算 " + a + " × " + (b + 1) + "，再减 " + b + "。" }) },
  { id: "powers", name: "整式与幂", matches: /整式|同底数|幂的|幂运算|指数运算|单项式/u,
    build: (a, b) => ({ stem: "把 x^" + a + " × x^" + b + " 化为 x^n，求指数 n。", value: a + b,
      explanation: "同底数幂相乘，底数不变，指数相加，所以 n = " + a + " + " + b + " = " + (a + b) + "。" }) },
  { id: "triangle-angles", name: "三角形内角和", matches: /内角和|第三个内角|三角形.{0,8}内角/u,
    build: (a, b) => {
      const angleA = a * 5 + 25;
      const angleB = b * 5 + 30;
      return { stem: "一个三角形的两个内角分别是 " + angleA + "° 和 " + angleB + "°，求第三个内角的度数（填数值）。",
        value: 180 - angleA - angleB, explanation: "三角形内角和为 180°，用 180° 依次减去两个已知角。" };
    } },
  { id: "probability", name: "简单概率", matches: /概率|等可能|摸球/u,
    build: (a, b) => ({ stem: "袋中有 " + a + " 个红球和 " + b + " 个白球，除颜色外完全相同。随机摸出一个球，求摸出红球的概率。",
      value: a + "/" + (a + b), explanation: "每个球被摸到的机会相同。用红球个数 " + a + " 除以总球数 " + (a + b) + "。" }) },
  { id: "pythagoras", name: "勾股定理", matches: /勾股定理|勾股数|斜边长度/u,
    build: (a, b) => {
      const triple = [[3, 4, 5], [5, 12, 13], [8, 15, 17], [7, 24, 25]][b % 4];
      const [left, right, hypotenuse] = triple.map((n) => n * a);
      return { stem: "直角三角形的两条直角边长分别为 " + left + " 和 " + right + "，求斜边长。", value: hypotenuse,
        explanation: "根据勾股定理，斜边长是两条直角边平方和的算术平方根，结果为 " + hypotenuse + "。" };
    } }
];

function normalizeNumeric(value) {
  const text = value.normalize("NFKC").trim().replaceAll("−", "-");
  const fraction = text.match(/^([+-]?\d+)\s*\/\s*([+-]?\d+)$/u);
  if (fraction) {
    const denominator = BigInt(fraction[2]);
    return denominator === 0n ? null : [BigInt(fraction[1]), denominator];
  }
  const decimal = text.match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/u);
  if (!decimal) return null;
  const digits = decimal[3] ?? decimal[4] ?? "";
  const numerator = BigInt((decimal[2] || "0") + digits);
  return [decimal[1] === "-" ? -numerator : numerator, 10n ** BigInt(digits.length)];
}

function findPracticeTopic(item) {
  for (const hint of [item.question, item.title, item.knowledgePoint]) {
    const topic = topics.find(({ matches }) => matches.test(hint || ""));
    if (topic) return topic.id;
  }
  return null;
}

function makePractice(topic, version, randomInt) {
  const a = randomInt(2, 10);
  const b = randomInt(2, 12);
  const { stem, value, explanation } = topic.build(a, b);
  const answer = String(value);
  if (version % 2 === 1) return { type: "number", stem, answer, explanation };
  const wrong = typeof value === "number"
    ? [value + 1, value + 2, value + 3].map(String)
    : [b + "/" + (a + b), a + "/" + b, "1"];
  const equivalent = (text) => gradePractice({ type: "number", answer }, text).correct;
  const options = [...new Set(wrong.filter((entry) => !equivalent(entry)))];
  for (const fallback of ["0", "2", "3", "4"]) {
    if (options.length >= 3) break;
    if (!equivalent(fallback) && !options.includes(fallback)) options.push(fallback);
  }
  const correctIndex = randomInt(0, 4);
  options.splice(correctIndex, 0, answer);
  return { type: "choice", stem, options, answer: String(correctIndex), explanation };
}

function gradePractice(question, value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const answer = value.trim();
  if (question.type === "choice") return /^[0-3]$/.test(answer) ? { answer, correct: answer === question.answer } : null;
  const actual = normalizeNumeric(answer);
  if (!actual) return null;
  const expected = normalizeNumeric(question.answer);
  return { answer, correct: actual[0] * expected[1] === expected[0] * actual[1] };
}

module.exports = { topics, findPracticeTopic, makePractice, gradePractice };
