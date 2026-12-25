const ragMethods = { keyword: "纯关键词", vector: "纯向量", hybrid: "混合检索" };
const ragCategories = { literal: "原文问法", paraphrase: "同义改写", image: "图片题转写", unanswerable: "知识库未收录" };
const ragImageFiles = { I01: "rag-i01.png", I02: "rag-i02.png" };
let ragView;

function resetRagEvaluation() {
  ragView = { baseline: null, loading: false, custom: null, topK: 5, busy: false, completed: 0, total: 0, report: null, filter: "all", error: "" };
}
resetRagEvaluation();

function refreshRagView(view) {
  if (ragView === view && state.authenticated && state.currentView === "admin-rag") renderMain();
}

function downloadRagJson(name, data) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function ragFetch(suffix = "", body) {
  const response = await fetch(`/api/admin/rag-evaluation${suffix}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "无法读取评测数据。");
  return result;
}

async function loadRagBaseline(view) {
  view.loading = true;
  view.error = "";
  try { view.baseline = (await ragFetch()).dataset; }
  catch (error) { view.error = error.message; }
  finally { view.loading = false; refreshRagView(view); }
}

async function runRagEvaluation(view) {
  view.busy = true;
  view.report = null;
  view.filter = "all";
  view.error = "";
  view.completed = 0;
  view.total = (view.custom || view.baseline).cases.length;
  refreshRagView(view);
  try {
    const { id } = await ragFetch("", { dataset: view.custom || undefined, topK: view.topK });
    while (ragView === view) {
      const job = await ragFetch(`/${id}`);
      view.completed = job.completed;
      view.total = job.total;
      if (job.status === "completed") { view.report = job.report; break; }
      if (job.status === "failed") throw new Error(job.error);
      if (ragView === view && state.currentView === "admin-rag") {
        const progress = $("#rag-progress");
        const count = $("#rag-progress-count");
        if (progress) progress.value = view.completed;
        if (count) count.textContent = `${view.completed} / ${view.total}`;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (error) { view.error = error.message; }
  finally { view.busy = false; refreshRagView(view); }
}

function renderRagEvaluation() {
  const { baseline, custom, busy, total, completed, report, error, topK } = ragView;
  const data = custom || baseline;
  return `<div class="rag-page">
    <section class="rag-section">
      <div class="rag-heading"><h3>测试集</h3>${data ? `<span>${escapeHtml(data.name)} · ${data.cases.length} 题</span>` : ""}</div>
      <div class="rag-controls">
        <button class="ghost-button" type="button" data-rag="import" ${busy ? "disabled" : ""}><i data-lucide="upload"></i><span>导入 JSON</span></button>
        <input hidden id="rag-file" type="file" accept=".json,application/json" />
        <button class="ghost-button" type="button" data-rag="template" ${!baseline ? "disabled" : ""}><i data-lucide="download"></i><span>测试集模板</span></button>
        ${custom ? `<button class="ghost-button" type="button" data-rag="reset" ${busy ? "disabled" : ""}><i data-lucide="rotate-ccw"></i><span>恢复内置</span></button>` : ""}
        <label class="rag-k">Top K <select id="rag-k" ${busy ? "disabled" : ""}>${Array.from({ length: 8 }, (_, index) => `<option value="${index + 1}" ${topK === index + 1 ? "selected" : ""}>${index + 1}</option>`).join("")}</select></label>
        <button class="primary-button" type="button" data-rag="run" ${busy || !data ? "disabled" : ""}><i data-lucide="play"></i><span>运行评测</span></button>
      </div>
      ${error ? `<p class="rag-error" role="alert">${escapeHtml(error)}</p>${!baseline ? '<button class="ghost-button" type="button" data-rag="reload">重新加载</button>' : ""}` : ""}
      ${busy ? `<div class="rag-progress"><label for="rag-progress">评测进度</label><progress id="rag-progress" value="${completed}" max="${total}"></progress><span id="rag-progress-count" role="status">${completed} / ${total}</span></div>` : ""}
      ${data ? `<details class="rag-cases"><summary>查看题目与标注</summary><ol>${data.cases.map((item) => renderRagLabel(item, data, !custom)).join("")}</ol></details>` : !error ? '<p role="status">正在读取测试集…</p>' : ""}
    </section>
    ${report ? renderRagReport(report) : ""}
  </div>`;
}

function renderRagLabel(item, data, bundled) {
  const category = Object.hasOwn(ragCategories, item.category) ? ragCategories[item.category] : "未分类";
  const image = bundled && Object.hasOwn(ragImageFiles, item.id) ? ragImageFiles[item.id] : "";
  const labels = Array.isArray(item.expected) && item.expected.length
    ? item.expected.map((entry) => `${escapeHtml(String(entry?.documentName || data.defaultDocument || ""))} #${escapeHtml(String(entry?.chunkIndex))}`).join("、") : "无标注分块";
  return `<li><strong>${escapeHtml(String(item.id))} · ${category}</strong><p>${escapeHtml(item.question)}</p>
    ${image ? `<img class="rag-fixture" src="/assets/${image}" alt="${item.id} 原始测试题图" loading="lazy" />` : ""}<small>${labels}</small></li>`;
}

const ragPct = (value) => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const ragNum = (value, digits = 2) => value == null ? "—" : value.toFixed(digits);

function renderRagReport(report) {
  const { filter } = ragView;
  const metrics = filter === "all" ? report.metrics : report.byCategory[filter];
  const cases = filter === "all" ? report.cases : report.cases.filter((item) => item.category === filter);
  const comparable = metrics.keyword.comparableCount;
  const errors = cases.length - comparable;
  const k = report.topK;
  return `<section class="rag-section" id="rag-results">
    <div class="rag-heading"><h3>本轮结果</h3><button class="ghost-button" type="button" data-rag="export"><i data-lucide="download"></i><span>下载报告</span></button></div>
    <p class="rag-meta">${escapeHtml(report.embeddingModel)} · ${report.dimensions} 维 · 阈值 ${report.vectorThreshold} · ${report.corpusChunks} 个知识库分块</p>
    <div class="rag-filters" role="group" aria-label="按题型查看结果">${Object.entries({ all: "全部", ...ragCategories }).map(([key, label]) => `<button class="tab-button ${filter === key ? "active" : ""}" type="button" data-rag-filter="${key}" aria-pressed="${filter === key}">${label}</button>`).join("")}</div>
    <p class="rag-meta">可对比 ${comparable} / ${cases.length} 题 · 有来源 ${metrics.keyword.positiveCount} 题 · 未收录 ${metrics.keyword.negativeCount} 题${errors ? ` · ${errors} 题执行失败` : ""}</p>
    <div class="rag-table-wrap" tabindex="0" role="region" aria-label="检索指标对照表"><table class="rag-table"><thead><tr><th scope="col">指标</th>${Object.values(ragMethods).map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>
      ${[[`Hit@${k} 命中率`, "hitRate", ragPct], [`Recall@${k} 召回率`, "recall", ragPct], [`MRR@${k}`, "mrr", ragNum], ["未收录误召回率", "falseRecallRate", ragPct], ["平均检索耗时 (ms)", "meanLatencyMs", (value) => ragNum(value, 1)]].map(([label, key, format]) => `<tr><th scope="row">${label}</th>${Object.keys(ragMethods).map((method) => `<td>${format(metrics[method][key])}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div>
    <div class="rag-heading rag-detail-heading"><h3>逐题结果</h3><span>${cases.length} 题</span></div>
    ${cases.length ? `<div class="rag-results-list">${cases.map(renderRagCase).join("")}</div>` : renderEmpty("search", "该题型暂无评测题目")}
  </section>`;
}

function renderRagCase(item) {
  const expectedIds = new Set(item.expected.map((source) => source.chunkId));
  return `<details class="rag-case"><summary><span>${escapeHtml(item.id)} · ${ragCategories[item.category]}</span><strong>${escapeHtml(item.question)}</strong></summary>
    <div class="rag-case-body"><p class="rag-meta">标准标注：${item.expected.length ? item.expected.map((source) => `${escapeHtml(source.documentName)} #${source.chunkIndex}${source.anchor ? `（${escapeHtml(source.anchor)}）` : ""}`).join("、") : "知识库未收录"}</p>
    <div class="rag-strategy-grid">${Object.entries(ragMethods).map(([key, label]) => {
      const result = item.results[key];
      const verdict = item.expected.length ? result.firstRank === null ? "未命中" : `首命中第 ${result.firstRank} 位` : result.falseRecall ? "误召回" : "未召回";
      return `<div class="rag-strategy"><h4>${label}</h4>${result.status === "error" ? `<p class="rag-error">${escapeHtml(result.message)}</p>` : `<p class="rag-meta">${verdict} · ${ragNum(result.latencyMs, 1)} ms</p>
        ${result.sources.length ? `<ol>${result.sources.map((source) => `<li><strong>${escapeHtml(source.title)} #${source.chunkIndex}</strong>${expectedIds.has(source.chunkId) ? ' <span class="rag-hit">标准命中</span>' : ""}<p>${escapeHtml(source.excerpt || "")}</p></li>`).join("")}</ol>` : '<p class="rag-meta">无返回分块</p>'}`}</div>`;
    }).join("")}</div></div></details>`;
}

function bindRagEvaluation() {
  const view = ragView;
  const control = (id) => $(`[data-rag="${id}"]`);
  if (!view.baseline && !view.loading && !view.error) loadRagBaseline(view);
  control("reload")?.addEventListener("click", () => loadRagBaseline(view));
  control("template")?.addEventListener("click", () => downloadRagJson("rag-dataset-template.json", view.baseline));
  control("export")?.addEventListener("click", () => downloadRagJson(`rag-report-${view.report.finishedAt.slice(0, 10)}.json`, view.report));
  control("reset")?.addEventListener("click", () => { view.custom = null; view.report = null; view.error = ""; refreshRagView(view); });
  control("import")?.addEventListener("click", () => $("#rag-file").click());
  $("#rag-file")?.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 512 * 1024) throw new Error("测试集文件不能超过 512 KB。");
      const dataset = JSON.parse(await file.text());
      if (view.busy) return;
      if (typeof dataset?.name !== "string" || !Array.isArray(dataset.cases) || dataset.cases.length < 1 || dataset.cases.length > 40 || dataset.cases.some((item) => !item || typeof item.question !== "string")) throw new Error("需要包含名称及 1 至 40 道题的 JSON 测试集。");
      view.custom = dataset; view.error = ""; view.report = null;
    } catch (error) { view.error = error instanceof SyntaxError ? "文件不是有效的 JSON。" : error.message; }
    refreshRagView(view);
  });
  $("#rag-k")?.addEventListener("change", (event) => { view.topK = Number(event.target.value); });
  control("run")?.addEventListener("click", () => runRagEvaluation(view));
  $$('[data-rag-filter]').forEach((button) => button.addEventListener("click", () => {
    view.filter = button.dataset.ragFilter;
    refreshRagView(view);
    $(`[data-rag-filter="${view.filter}"]`)?.focus();
  }));
}
