// Explicit live check: creates and removes only its own temporary TXT fixture.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const base = "http://localhost:5173";

async function login(account, role) {
  const response = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account, role, password: "123456" }) });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}

async function request(route, cookie, body, method = "GET") {
  const response = await fetch(`${base}${route}`, { method, headers: { Cookie: cookie, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

async function readDocument(id, cookie) {
  const { data } = await request("/api/admin/documents", cookie);
  return data.documents.find((doc) => doc.id === id);
}

async function waitUntilIndexed(id, cookie) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const doc = await readDocument(id, cookie);
    if (doc.status === "failed") throw new Error(doc.errorMessage);
    if (doc.status === "vectorized") return doc;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("Indexing timed out");
}

async function sql(statement) {
  const child = spawn("C:\\mysql8\\bin\\mysql.exe", ["--host=127.0.0.1", "--user=root", "--database=zhixueban", "--batch", "--raw", "--skip-column-names", "--default-character-set=utf8mb4"], { windowsHide: true, env: { ...process.env, MYSQL_PWD: "123456" } });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stdin.end(statement);
  await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`SQL exited ${code}`))); });
  return output.trim();
}

async function main() {
  const teacher = await login("teacher", "admin");
  const student = await login("xiaoming", "student");
  assert.equal((await request("/api/admin/documents/3/vectorize", student, {}, "POST")).status, 403);
  assert.equal((await request("/api/admin/documents/999999/vectorize", teacher, {}, "POST")).status, 404);
  let fixtureId;
  try {
    const uploaded = await request("/api/admin/documents", teacher, {
      name: "vectorization-live-check.txt", fileType: "TXT", stage: "初中", subject: "物理", sizeBytes: 180,
      text: "光的折射：光从一种介质斜射入另一种介质时传播方向改变。空气进入水中时折射角小于入射角。水中筷子看起来弯折，是因为光在水和空气界面发生折射。"
    }, "POST");
    assert.equal(uploaded.status, 201);
    fixtureId = uploaded.data.document.id;
    const indexed = await waitUntilIndexed(fixtureId, teacher);
    assert.equal(indexed.vectorCompleted, indexed.chunkCount);
    assert.equal(indexed.vectorDimensions, 1024);
    assert.equal(await sql(`SELECT COUNT(*) FROM knowledge_vectors WHERE document_id = ${fixtureId} AND JSON_LENGTH(embedding) = 1024;`), String(indexed.chunkCount));
    const synonym = await request(`/api/knowledge/search?${new URLSearchParams({ q: "杯子里的筷子为什么看上去折断了", subject: "物理", stage: "初中" })}`, student);
    assert.ok(synonym.data.sources.some((item) => item.documentId === fixtureId && item.retrievalMethod !== "keyword"));
    console.log("PASS: upload auto-splits, generates real vectors, persists dimensions and recalls synonymous questions.");
  } finally {
    if (fixtureId) {
      assert.equal((await request(`/api/admin/documents/${fixtureId}`, teacher, undefined, "DELETE")).status, 200);
      assert.equal(await sql(`SELECT COUNT(*) FROM knowledge_vectors WHERE document_id = ${fixtureId};`), "0");
      assert.equal(await sql(`SELECT COUNT(*) FROM knowledge_chunks WHERE document_id = ${fixtureId};`), "0");
      console.log("PASS: temporary document deletion cascades to chunks and vectors.");
    }
  }
  const first = await request("/api/admin/documents/3/vectorize", teacher, {}, "POST");
  const duplicate = await request("/api/admin/documents/3/vectorize", teacher, {}, "POST");
  assert.equal(first.status, 202);
  assert.equal(duplicate.data.queued, false);
  assert.equal(first.data.jobId, duplicate.data.jobId);
  const rebuilding = await readDocument(3, teacher);
  assert.ok(["pending_vector", "vectorizing"].includes(rebuilding.status));
  assert.equal(rebuilding.hasActiveVectors, true);
  const gas = await request(`/api/knowledge/search?${new URLSearchParams({ q: "三种气体的 实 验室 制 法 以 及 它们 的 区别", stage: "初中", subject: "化学" })}`, student);
  assert.equal(gas.data.sources[0].chunkIndex, 42);
  assert.ok(gas.data.sources.some((item) => item.chunkIndex === 97));
  console.log("PASS: deduped rebuild preserves retrieval from old index; gas comparison retrieves chunks:", gas.data.sources.map((item) => ({ chunk: item.chunkIndex, method: item.retrievalMethod, cosine: item.vectorScore })));
  const completed = await waitUntilIndexed(3, teacher);
  assert.equal(completed.vectorProgress, 100);
  assert.equal(await sql("SELECT COUNT(*), COUNT(DISTINCT generation), MIN(JSON_LENGTH(embedding)), MAX(JSON_LENGTH(embedding)) FROM knowledge_vectors WHERE document_id = 3;"), "103\t1\t1024\t1024");
  console.log("PASS: rebuild atomically switches to exactly 103 vectors in one generation, 1024 dimensions; permissions enforced.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
