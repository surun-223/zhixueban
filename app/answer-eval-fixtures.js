const dataset = {
  name: "初中数学客观题 · 内置测试集",
  cases: [
    { id: "M01", type: "choice", question: "一次函数 y = −2x + 3 的图像随 x 增大怎样变化？",
      options: ["y 随之增大", "y 随之减小", "y 保持不变", "无法判断"], expected: "B" },
    { id: "M02", type: "number", question: "解一元一次方程 5x − 4 = 11，填 x 的数值。", expected: "3" },
    { id: "M03", type: "number", question: "三角形的两个内角分别为 55° 和 65°，第三个内角是多少度？", expected: "60" },
    { id: "M04", type: "number", question: "袋中有 4 个红球和 6 个白球，随机摸出一个球。各球被摸到的机会相同，求摸到红球的概率。", expected: "2/5" },
    { id: "M05", type: "choice", question: "直角三角形的两条直角边长为 6 和 8，斜边长是多少？",
      options: ["7", "10", "14", "100"], expected: "B" },
    { id: "M06", type: "number", question: "把 x^4 × x^3 写成 x^n 的形式，求 n。", expected: "7" }
  ]
};

const chapters = [
  ["一次函数", "一次函数 y = kx + b（k 不为 0）的增减性由 k 决定。当 k > 0 时，y 随 x 的增大而增大；当 k < 0 时，y 随 x 的增大而减小。"],
  ["一元一次方程", "解一元一次方程可以利用等式的基本性质。等式两边同时加上或减去同一个数，或者同时乘以或除以同一个非零数，等式仍成立。目标是把未知数单独留在等式一边。"],
  ["三角形内角和", "任意三角形的三个内角和是 180°。求第三个内角的度数时，用 180° 减去另外两个内角的度数之和。"],
  ["简单概率", "在每个基本结果等可能的情况下，事件发生的概率等于满足条件的基本结果数除以全部基本结果数。随机摸球时，总结果数是可以摸到的球的总个数。"],
  ["勾股定理", "直角三角形的两条直角边的平方和等于斜边的平方。求斜边长时，先计算两条直角边的平方和，再求它的算术平方根。"],
  ["同底数幂", "同底数幂相乘时，底数不变，指数相加。也可把两项分别展开为相同因数的连乘，再合并并计算因数的个数。"]
];
const corpus = chapters.map(([chunkTitle, content], index) => ({
  title: "内置初中数学资料", chunkTitle, content, chunkId: index + 1, chunkIndex: index + 1,
  stage: "初中", subject: "数学", generation: "builtin-v1", pageNumber: null, fileType: null
}));

module.exports = { dataset, corpus };
