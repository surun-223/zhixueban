const path = require("node:path");
const { execFile } = require("node:child_process");

function createEvaluationModel({ pythonBin, projectDir, rootDir }) {
  return (input) => new Promise((resolve, reject) => {
    const child = execFile(pythonBin, [path.join(rootDir, "answer_eval_bridge.py")], {
      cwd: rootDir, windowsHide: true, timeout: 45000, maxBuffer: 128 * 1024, encoding: "utf8",
      env: { ...process.env, ZXB_AGENT_PROJECT_DIR: projectDir, PYTHONIOENCODING: "utf-8" }
    }, (error, stdout) => {
      let payload;
      try { payload = JSON.parse(stdout); } catch { /* Report the failure below. */ }
      if (error || !payload || typeof payload.answer !== "string" || !payload.answer.trim() || payload.answer.length > 500
        || typeof payload.explanation !== "string" || payload.explanation.length > 10000) {
        console.warn("Answer evaluation model failed:", payload?.error || error?.code || "INVALID_RESPONSE", payload?.status || "");
        return reject(new Error("模型调用失败或返回格式无效。"));
      }
      resolve(payload);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

module.exports = { createEvaluationModel };
