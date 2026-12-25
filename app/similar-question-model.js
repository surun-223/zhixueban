const path = require("node:path");
const { execFile } = require("node:child_process");

// 调用 Python 桥接，用 AI 生成一道变式题（含建议答题时长）
function createSimilarQuestionModel({ pythonBin, projectDir, rootDir }) {
  return (input) => new Promise((resolve, reject) => {
    const child = execFile(pythonBin, [path.join(rootDir, "similar_question_bridge.py")], {
      cwd: rootDir, windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024, encoding: "utf8",
      env: { ...process.env, ZXB_AGENT_PROJECT_DIR: projectDir, PYTHONIOENCODING: "utf-8" }
    }, (error, stdout) => {
      let payload;
      try { payload = JSON.parse(stdout); } catch { /* Report below. */ }
      if (error || !payload || payload.error) {
        console.warn("Similar question generation failed:", payload?.error || error?.code || "INVALID_RESPONSE");
        return reject(new Error(payload?.error === "APITimeoutError" ? "AI 出题超时，请重试。" : "AI 出题暂时不可用，请稍后重试。"));
      }
      if (typeof payload.stem !== "string" || !payload.stem.trim()) {
        return reject(new Error("AI 出题返回无效，请重试。"));
      }
      resolve(payload);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

module.exports = { createSimilarQuestionModel };
