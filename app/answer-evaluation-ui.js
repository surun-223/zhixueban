let answerView;
function resetAnswerEvaluation() {
  answerView = { baseline: null, custom: null, runs: [], corpus: "builtin", job: null, report: null, busy: false, loading: false, error: "" };
}
resetAnswerEvaluation();

function refreshAnswerView(view) {
  if (view !== answerView || !state.authenticated || state.currentView !== "admin-answer-eval") return;
  renderMain();
  hydrateIcons();
}

async function answerEvalFetch(suffix = "", method = "GET", data) {
  const response = await fetch(`/api/admin/answer-evaluation${suffix}`, {
    method, ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "无法读取回答评测。");
  return result;
}

async function loadAnswerRuns(view) {
  view.loading = true;
  view.error = "";
  try {
    const { dataset, runs, active } = await answerEvalFetch();
    view.baseline = dataset;
    view.runs = runs;
    if (active?.status === "running" && view === answerView) void watchAnswerRun(view, active);
    else if (active?.status === "failed") view.error = active.error;
  } catch (error) {
    view.error = error.message;
  } finally {
    view.loading = false;
    refreshAnswerView(view);
  }
}

async function watchAnswerRun(view, job) {
  view.busy = true;
  view.job = job;
  view.report = null;
  view.error = "";
  refreshAnswerView(view);
  try {
    while (view === answerView && view.job.status === "running") {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (view !== answerView) return;
      view.job = await answerEvalFetch(`/${job.id}`);
      const progress = $("#answer-progress");
      const count = $("#answer-progress-count");
      if (progress && state.currentView === "admin-answer-eval") {
        progress.value = view.job.completed;
        count.textContent = `${view.job.completed} / ${view.job.total}`;
      }
    }
    if (view.job.status === "failed") throw new Error(view.job.error);
    view.report = view.job.report;
    view.runs = (await answerEvalFetch()).runs;
  } catch (error) {
    view.error = error.message;
  } finally {
    view.busy = false;
    refreshAnswerView(view);
  }
}

function renderAnswerEvaluation() {
  const { baseline, custom, runs, corpus, job, report, busy, loading, error } = answerView;
  const dataset = custom || baseline;
  return `<div class="rag-page answer-eval-page">
    <section class="rag-section">
      <div class="rag-heading"><h3>评测设置</h3>${dataset ? `<span>${escapeHtml(dataset.name)} · ${dataset.cases.length} 题</span>` : ""}</div>
      <div class="rag-controls">
        <button class="ghost-button" type="button" data-answer-eval="import" ${busy || !baseline ? "disabled" : ""}>导入 JSON</button>
        <input hidden id="answer-eval-file" type="file" accept=".json,application/json" />
        <button class="ghost-button" type="button" data-answer-eval="template" ${!baseline ? "disabled" : ""}>下载测试集</button>
        ${custom ? `<button class="ghost-button" type="button" data-answer-eval="reset" ${busy ? "disabled" : ""}>恢复内置题</button>` : ""}
        <label class="rag-k">评测资料 <select id="answer-eval-corpus" ${busy ? "disabled" : ""}>
          <option value="builtin" ${corpus === "builtin" ? "selected" : ""}>内置数学资料</option>
          <option value="knowledge" ${corpus === "knowledge" ? "selected" : ""}>当前知识库</option>
        </select></label>
        <button class="primary-button" type="button" data-answer-eval="run" ${busy || !dataset ? "disabled" : ""}><i data-lucide="play"></i><span>运行对照评测</span></button>
      </div>
      <p class="rag-meta">两组使用同一模型和题干。题干与实验组召回的片段会发送给已配置的模型服务。</p>
      ${loading ? '<p role="status">正在读取评测记录…</p>' : ""}
      ${error ? `<p class="rag-error" role="alert">${escapeHtml(error)}</p><button type="button" class="ghost-button" data-answer-eval="reload">刷新评测记录</button>` : ""}
      ${busy && job?.status === "running" ? `<div class="rag-progress"><label for="answer-progress">评测进度</label>
        <progress id="answer-progress" value="${job.completed}" max="${job.total}"></progress><span id="answer-progress-count" role="status">${job.completed} / ${job.total}</span></div>` : busy ? '<p role="status">正在读取评测…</p>' : ""}
      ${dataset ? `<details class="rag-cases"><summary>查看题目与标准答案</summary><ol>${dataset.cases.map((item) => `<li>
        <strong>${escapeHtml(item.id)} · ${escapeHtml(item.question)}</strong>
        ${Array.isArray(item.options) && item.options.length ? `<p>${item.options.map((option, i) => `${"ABCD"[i]}. ${escapeHtml(option)}`).join("　")}</p>` : ""}
        <small>标准答案 ${escapeHtml(item.expected ?? "")}</small></li>`).join("")}</ol></details>` : ""}
    </section>
    ${runs.length ? `<section class="rag-section"><div class="rag-heading"><h3>历史评测</h3></div><div class="rag-controls">
      <label class="rag-k">已保存报告 <select id="answer-eval-run" ${busy ? "disabled" : ""}><option value="">选择报告</option>
        ${runs.map((run) => `<option value="${escapeHtml(run.id)}" ${report?.id === run.id ? "selected" : ""}>${escapeHtml(run.name)} · ${escapeHtml(wrongDate(run.createdAt))}</option>`).join("")}</select></label>
    </div></section>` : ""}
    ${report ? renderAnswerReport(report) : ""}
  </div>`;
}

function renderAnswerMetrics(report) {
  const { pairedCount, accuracy, citation } = report.metrics;
  return `<div class="rag-table-wrap" tabindex="0" role="region" aria-label="两组作答指标"><table class="rag-table">
    <thead><tr><th scope="col">作答指标</th><th scope="col">关闭知识库</th><th scope="col">开启知识库</th></tr></thead>
    <tbody><tr><th scope="row">正确率（共同完成 ${pairedCount} / ${report.cases.length} 题）</th>
      ${Object.values(accuracy).map(({ correct, rate }) => `<td>${ragPct(rate)}${pairedCount ? `（${correct}/${pairedCount}）` : ""}</td>`).join("")}</tr>
    <tr><th scope="row">执行失败题数</th>${Object.values(accuracy).map(({ errors }) => `<td>${errors}</td>`).join("")}</tr></tbody>
    </table></div>
    <p class="answer-citation-count" role="status">引用支持率 <strong>${ragPct(citation.supportRate)}</strong> · 支持 ${citation.supported} 条 · 不支持 ${citation.unsupported} 条 · 待核对 ${citation.pending} 条</p>
    <p class="rag-meta">开启知识库组有 ${citation.answersWithCitations} / ${citation.ragAnswered} 道已完成题包含引用。支持率以完成核对的引用为分母，无对应来源的编号计为不支持。</p>`;
}

function renderAnswerReport(report) {
  return `<section class="rag-section">
    <div class="rag-heading"><h3>评测报告</h3><button class="ghost-button" type="button" data-answer-eval="export">下载报告 JSON</button></div>
    <p class="rag-meta">${escapeHtml(report.model)} · ${report.corpusType === "builtin" ? "内置数学资料" : "当前知识库快照"} · ${report.corpusChunks} 个分块 · Top ${report.topK}</p>
    <div id="answer-eval-metrics">${renderAnswerMetrics(report)}</div>
    <div class="rag-heading rag-detail-heading"><h3>逐题作答与引用</h3></div>
    <div class="rag-results-list">${report.cases.map((item, index) => `<details class="rag-case"><summary><span>${escapeHtml(item.id)}</span><strong>${escapeHtml(item.question)}</strong></summary>
      <div class="rag-case-body">
        ${item.options.length ? `<p class="question-text">${item.options.map((option, i) => `${"ABCD"[i]}. ${escapeHtml(option)}`).join("\n")}</p>` : ""}
        <p class="rag-meta">标准答案 ${escapeHtml(item.expected)}</p>
        <div class="answer-pair">${[["withoutRag", "关闭知识库"], ["withRag", "开启知识库"]].map(([key, label]) => renderAnswerResult(label, item.results[key], index)).join("")}</div>
      </div></details>`).join("")}</div>
    </section>`;
}

function renderAnswerResult(label, result, index) {
  if (result.status !== "ok") return `<section class="answer-panel"><h4>${label}</h4><p class="rag-error">${escapeHtml(result.message)}</p></section>`;
  return `<section class="answer-panel"><h4>${label}</h4>
    <p class="${result.correct ? "rag-hit" : "rag-error"}">${result.correct ? "正确" : "错误"} · 模型答案 ${escapeHtml(result.answer)}</p>
    <p class="question-text">${escapeHtml(result.explanation)}</p>
    ${result.citations.length ? `<div class="answer-references">${result.citations.map((citation) => {
      const source = result.sources.find(({ reference }) => reference === citation.ref);
      if (!source) return `<p class="rag-error">[${escapeHtml(citation.ref)}] 无对应来源</p>`;
      return `<details class="source-item"><summary><strong>[${escapeHtml(citation.ref)}] ${escapeHtml(source.title)}</strong></summary>
        <p class="rag-meta">${escapeHtml(source.chunk)}${source.pageNumber ? ` · 第 ${source.pageNumber} 页` : ""}</p>
        <p class="question-text">${escapeHtml(source.text)}</p>
        <form class="wrong-form citation-review" data-case-index="${index}" data-reference="${escapeHtml(citation.ref)}">
          <label>引用是否支持标注处的论述 <select name="verdict" required><option value="">待核对</option>
            <option value="supported" ${citation.verdict === "supported" ? "selected" : ""}>支持</option>
            <option value="unsupported" ${citation.verdict === "unsupported" ? "selected" : ""}>不支持</option>
          </select></label>
          <label>审核备注（选填）<input name="note" maxlength="500" value="${escapeHtml(citation.note || "")}" /></label>
          <div class="wrong-dialog-actions"><button class="ghost-button" type="submit">保存核对</button></div>
          <small class="citation-status" role="status">${citation.verdict ? "已保存" : ""}</small>
        </form></details>`;
    }).join("")}</div>` : '<p class="rag-meta">本组未标注引用。</p>'}
    ${result.sources.some((source) => !result.citations.some(({ ref }) => ref === source.reference)) ? `<details class="rag-cases">
      <summary>当轮检索到的其他片段</summary><ul>${result.sources.filter((source) => !result.citations.some(({ ref }) => ref === source.reference))
        .map((source) => `<li><strong>${escapeHtml(source.title)} · ${escapeHtml(source.chunk)}</strong><p class="question-text">${escapeHtml(source.text)}</p></li>`).join("")}</ul></details>` : ""}
  </section>`;
}

function bindAnswerEvaluation() {
  const view = answerView;
  const control = (id) => $("[data-answer-eval='" + id + "']");
  if (!view.baseline && !view.loading && !view.error) void loadAnswerRuns(view);
  control("reload")?.addEventListener("click", () => loadAnswerRuns(view));
  control("template")?.addEventListener("click", () => downloadRagJson("answer-eval-dataset.json", view.baseline));
  control("import")?.addEventListener("click", () => $("#answer-eval-file").click());
  control("reset")?.addEventListener("click", () => { view.custom = null; view.error = ""; refreshAnswerView(view); });
  control("export")?.addEventListener("click", () => downloadRagJson("answer-evaluation-" + view.report.id + ".json", view.report));
  $("#answer-eval-corpus").addEventListener("change", (event) => { view.corpus = event.target.value; });
  $("#answer-eval-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 128 * 1024) throw new Error("测试集文件不能超过 128 KB。");
      const data = JSON.parse(await file.text());
      if (view.busy) return;
      if (typeof data?.name !== "string" || !Array.isArray(data.cases) || !data.cases.length || data.cases.length > 12
        || data.cases.some((item) => typeof item?.id !== "string" || typeof item?.question !== "string")) {
        throw new Error("请按模板填写名称和 1 至 12 道客观题。");
      }
      view.custom = data;
      view.error = "";
    } catch (error) {
      view.error = error instanceof SyntaxError ? "测试集不是有效的 JSON 文件。" : error.message;
    }
    refreshAnswerView(view);
  });
  control("run")?.addEventListener("click", async () => {
    if (view.busy) return;
    view.job = null;
    view.busy = true;
    view.error = "";
    refreshAnswerView(view);
    try {
      const job = await answerEvalFetch("", "POST", { dataset: view.custom || undefined, corpus: view.corpus });
      if (view === answerView) await watchAnswerRun(view, job);
    } catch (error) {
      view.error = error.message;
      view.busy = false;
      refreshAnswerView(view);
    }
  });
  $("#answer-eval-run")?.addEventListener("change", async (event) => {
    if (!event.target.value || view.busy) return;
    const id = event.target.value;
    view.job = null;
    view.busy = true;
    view.error = "";
    refreshAnswerView(view);
    try { view.report = (await answerEvalFetch("/" + id)).report; }
    catch (error) { view.error = error.message; }
    finally { view.busy = false; refreshAnswerView(view); }
  });
  $$(".citation-review").forEach((form) => form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button", form);
    const status = $(".citation-status", form);
    const data = new FormData(form);
    const id = view.report.id;
    button.disabled = true;
    status.textContent = "正在保存…";
    try {
      const { report } = await answerEvalFetch("/" + id + "/review", "PUT", {
        caseIndex: Number(form.dataset.caseIndex), ref: form.dataset.reference, verdict: data.get("verdict"), note: data.get("note")
      });
      if (view === answerView && view.report?.id === id) {
        view.report = report;
        const metrics = $("#answer-eval-metrics");
        if (metrics) metrics.innerHTML = renderAnswerMetrics(report);
      }
      status.textContent = "已保存";
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  }));
}
