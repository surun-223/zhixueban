async function openVariantPractice(id, dialog, origin, options = {}) {
  const book = state.wrongbook;
  const body = $(".wrong-dialog-body", dialog);
  const endpoint = `/${id}/practice`;
  const isCurrent = () => dialog.open && book === state.wrongbook;
  // verifyMastery=掌握验证：答对才标「已掌握」，答错/超时退回「待复习」
  const verifyMastery = options.verifyMastery === true;
  const timeLimit = Number(options.timeLimit) > 0 ? Number(options.timeLimit) : 0; // 秒，0=不限时
  let countdownTimer = null;
  const footer = (extra = "") => `<div class="wrong-dialog-actions">
    <button class="ghost-button" type="button" data-practice-back>返回错题</button>${extra}
  </div>`;

  function bindBack() {
    $("[data-practice-back]", body).addEventListener("click", () => {
      stopCountdown();
      dialog.close();
      openWrongReview(id, origin);
    });
  }

  function bindSubmit(handler) {
    $("form", body).addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("button[type='submit']", body);
      button.disabled = true;
      try {
        await handler(new FormData(event.currentTarget));
      } catch (error) {
        if (!isCurrent()) return;
        const alert = $("[data-practice-error]", body);
        alert.textContent = error.message;
        alert.classList.remove("hidden");
      } finally {
        button.disabled = false;
      }
    });
  }

  function renderList(data, latest) {
    if (!isCurrent()) return;
    stopCountdown();
    if (data.pending) return renderAttempt(data.pending, data);
    const history = latest ? [latest, ...data.history.filter((entry) => entry.id !== latest.id)].slice(0, 12) : data.history;
    const recommended = data.topics.find(({ name }) => name === latest?.topic)?.id || data.suggestedTopic;
    body.innerHTML = `<h4>错题变式练习</h4>
      <p class="wrong-review-meta">${escapeHtml(data.item.title)}</p>
      ${latest ? `<section class="practice-result ${latest.correct ? "correct" : "incorrect"}" role="status">
        <strong>${latest.correct ? "回答正确" : "回答有误"}</strong>
        <p class="question-text">${escapeHtml(latest.stem)}</p>
        <p>你的答案：${escapeHtml(practiceSubmitted(latest))} · 正确答案：${escapeHtml(latest.expected)}</p>
        <p>${escapeHtml(latest.explanation)}</p>
        <small>下次复习：${escapeHtml(wrongDate(data.item.nextReviewAt))}</small>
      </section>` : ""}
      <form class="wrong-form">
        ${data.hasLocalBank ? `<label for="practice-topic">练习知识点</label>
        <select id="practice-topic" name="topic" required>
          <option value="">请选择与错题对应的知识点</option>
          ${data.topics.map(({ id, name }) => `<option value="${id}" ${id === recommended ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
        </select>` : '<p class="rag-meta">AI 将根据这道错题自动生成一道同类变式题。</p>'}
        <p class="rag-meta">答题有时间限制，超时按未作答处理；答对后 3 天复习，答错后 1 天复习。</p>
        <p class="rag-error hidden" role="alert" data-practice-error></p>
        ${footer(`<button class="primary-button" type="submit">${latest ? "再练一道" : "开始练习"}</button>`)}
      </form>
      ${history.length ? `<details class="wrong-answer"><summary>近期作答（${history.length}）</summary>
        <ol class="practice-history">${history.map((entry) => `<li><strong>${escapeHtml(entry.topic)} · ${entry.correct ? "正确" : "答错"}</strong>
          <p>${escapeHtml(entry.stem)}</p><small>你的答案：${escapeHtml(practiceSubmitted(entry))} · 正确答案：${escapeHtml(entry.expected)} · ${escapeHtml(wrongDate(entry.answeredAt))}</small>
          <p>${escapeHtml(entry.explanation)}</p></li>`).join("")}</ol></details>` : ""}`;
    bindBack();
    bindSubmit(async (form) => {
      const { attempt } = await wrongbookRequest(endpoint, "POST", { topic: form.get("topic") });
      if (isCurrent()) renderAttempt(attempt, { ...data, history });
    });
  }

  function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  async function sendAnswer(attempt, data, answer, timedOut) {
    const result = await wrongbookRequest(`${endpoint}/${attempt.id}`, "PUT", {
      answer, timedOut, verifyMastery
    });
    if (book !== state.wrongbook) return;
    if (result.item) {
      storeWrongItem(result.item);
      if (["qa", "wrongbook"].includes(state.currentView)) renderApp();
    }
    if (!isCurrent()) return;
    if (verifyMastery) {
      // 掌握验证：明确告诉学生「答对才算掌握，答错退回待复习」
      toast(result.attempt.correct
        ? "验证通过，这道题已标记为「已掌握」。"
        : (result.timedOut ? "答题超时，按未掌握处理，请在 24 小时后重试。" : "答错了，这道题仍为「未掌握」，24 小时后可再试。"));
    }
    renderList({ ...data, pending: null, item: result.item ?? data.item }, result.attempt);
  }

  function renderAttempt(attempt, data) {
    // 时长优先用 AI/题目估算的 estimatedSeconds；否则用调用方传入；都没有则默认 90 秒
    const limit = Number(attempt.estimatedSeconds) > 0
      ? Number(attempt.estimatedSeconds)
      : (Number(options.timeLimit) > 0 ? Number(options.timeLimit) : 90);
    const timerHtml = `<p class="practice-timer" role="timer" data-practice-timer>建议用时 <strong>${limit}</strong> 秒</p>`;
    body.innerHTML = `<h4>${escapeHtml(attempt.topic)}${verifyMastery ? ' <span class="wrong-status wrong-status-due">掌握验证</span>' : ""}</h4>
      ${verifyMastery ? '<p class="wrong-review-meta">答对才算真正掌握，答错或超时将退回「待复习」。</p>' : `<p class="wrong-review-meta">${attempt.type === "choice" ? "单选题" : "数值填空题"}</p>`}
      ${timerHtml}
      <p class="wrong-review-paper question-text">${escapeHtml(attempt.stem)}</p>
      <form class="wrong-form">
        ${attempt.type === "choice" ? `<fieldset class="practice-options"><legend>选择一个答案</legend>
          ${attempt.options.map((value, index) => `<label><input type="radio" name="answer" value="${index}" required /> <span>${"ABCD"[index]}. ${escapeHtml(value)}</span></label>`).join("")}
        </fieldset>` : '<label for="practice-answer">填写数值（可用整数、小数或分数）</label><input id="practice-answer" name="answer" maxlength="40" required autocomplete="off" />'}
        <p class="rag-error hidden" role="alert" data-practice-error></p>
        ${footer('<button class="primary-button" type="submit">提交答案</button>')}
      </form>`;
    bindBack();
    bindSubmit(async (form) => {
      stopCountdown();
      await sendAnswer(attempt, data, form.get("answer"), false);
    });
    // 倒计时：每秒刷新，归零自动按「超时未作答」提交（服务端强制判错）
    let remain = limit;
    const timerNode = $("[data-practice-timer]", body);
    let submitted = false;
    countdownTimer = setInterval(() => {
      if (!isCurrent() || submitted) { stopCountdown(); return; }
      remain -= 1;
      if (timerNode) {
        timerNode.firstChild && (timerNode.firstChild.textContent = "剩余 ");
        $("strong", timerNode).textContent = String(Math.max(0, remain));
        if (remain <= 10) timerNode.classList.add("is-urgent");
      }
      if (remain <= 0) {
        submitted = true;
        stopCountdown();
        sendAnswer(attempt, data, "", true).catch((err) => {
          if (!isCurrent()) return;
          const alert = $("[data-practice-error]", body);
          if (alert) { alert.textContent = err.message; alert.classList.remove("hidden"); }
        });
      }
    }, 1000);
  }

  body.innerHTML = `<p role="status">正在读取练习…</p>${footer()}`;
  bindBack();
  try {
    renderList(await wrongbookRequest(endpoint));
  } catch (error) {
    if (!isCurrent()) return;
    body.innerHTML = `<p class="rag-error" role="alert">${escapeHtml(error.message)}</p>${footer()}`;
    bindBack();
  }
}

function practiceSubmitted(attempt) {
  return attempt.options?.[Number(attempt.answer)] ?? attempt.answer;
}
