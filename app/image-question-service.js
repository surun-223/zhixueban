const { spawn } = require("node:child_process");

const maxImageBytes = 5 * 1024 * 1024;
const maxQuestionLength = 4000;

function validateQuestionImage(value) {
  if (typeof value !== "string") return false;
  const match = /^data:image\/(png|jpeg|webp);base64,/.exec(value);
  if (!match) return false;
  const encoded = value.slice(match[0].length);
  if (!encoded || encoded.length > Math.ceil(maxImageBytes / 3) * 4 || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded) || !/^[^=]+={0,2}$/.test(encoded)) return false;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > maxImageBytes || bytes.length < 16) return false;
  if (match[1] === "png") return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (match[1] === "jpeg") return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

function transcribeQuestionImage(image, { pythonBin, bridgePath, projectDir, signal, spawnProcess = spawn, timeoutMs = 35000 }) {
  return new Promise((resolve, reject) => {
    const fail = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code });
    if (signal?.aborted) return reject(fail("识别已取消。", 499, "IMAGE_CANCELLED"));
    const child = spawnProcess(pythonBin, [bridgePath], {
      windowsHide: true,
      env: { ...process.env, ZXB_AGENT_PROJECT_DIR: projectDir, PYTHONIOENCODING: "utf-8" }
    });
    let settled = false;
    let output = "";
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error); else resolve(result);
    };
    const stop = (error) => { finish(error); child.kill(); };
    const cancel = () => stop(fail("识别已取消。", 499, "IMAGE_CANCELLED"));
    const timer = setTimeout(() => stop(fail("题图识别超时，请重试或手动输入题干。", 504, "IMAGE_TIMEOUT")), timeoutMs);
    signal?.addEventListener("abort", cancel, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 65536) stop(fail("题图识别结果过长，请裁剪题图后重试。", 502, "IMAGE_PROTOCOL"));
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("error", () => finish(fail("题图识别服务无法启动，请检查 Python 环境。", 503, "IMAGE_SERVICE")));
    child.on("close", (code) => {
      if (settled) return;
      let result;
      try { result = JSON.parse(output); } catch { /* The bridge may exit before printing JSON. */ }
      if (result?.error === "UNREADABLE") return finish(fail("未识别到清晰题目，请换图或手动输入题干。", 422, "IMAGE_UNREADABLE"));
      if (code !== 0 || typeof result?.text !== "string" || !result.text.trim()) {
        if (result?.status === 429) return finish(fail("识别请求过多，请稍后重试或手动输入题干。", 503, "IMAGE_RATE_LIMIT"));
        const reason = typeof result?.error === "string" && /^\w{1,60}$/.test(result.error) ? result.error : "BRIDGE_ERROR";
        console.warn("Image transcription failed:", reason, Number(result?.status) || "");
        return finish(fail("题图识别暂不可用，请重试或手动输入题干。", 502, "IMAGE_SERVICE"));
      }
      const text = result.text.trim();
      finish(null, { text: text.slice(0, maxQuestionLength), needsReview: result.needsReview === true || text.length > maxQuestionLength });
    });
    child.stdin.end(JSON.stringify({ image }));
  });
}

module.exports = { validateQuestionImage, transcribeQuestionImage };
