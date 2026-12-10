(() => {
  if (window.__cdzAIHelperLoaded) return;
  window.__cdzAIHelperLoaded = true;

  let lastQuestionFingerprint = "";
  let lastResult = null;
  let lastResultFingerprint = "";
  let debounceTimer = null;
  let requestNumber = 0;
  let panelPaused = false;
  let panelCreationPromise = null;
  let panelMinimized = false;
  let expandedPanelSize = null;

  const PANEL_ID = "cdz-ai-helper-panel";
  const HL_STYLE_ID = "cdz-ai-helper-highlight-style";
  const HL_ATTR = "data-cdz-verdict";
  const ORDER_ATTR = "data-cdz-order";
  const POS_KEY = "cdzPanelPosition";
  const SIZE_KEY = "cdzPanelSize";

  // ---------- Текст ----------

  function getFlatText(element) {
    if (!element) return "";
    if (
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLInputElement
    ) {
      return String(element.value || "").trim();
    }
    return (element.innerText || element.textContent || "")
        .replace(/\u00a0/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/\s*\n\s*/g, " ")
        .trim();
  }

  function getMultilineText(element) {
    if (!element) return "";
    if (
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLInputElement
    ) {
      return String(element.value || "").trim();
    }
    return (element.innerText || element.textContent || "")
        .replace(/\u00a0/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
  }

  // ---------- Тип задания ----------

  function detectTaskType() {
    const subtitle = document.querySelector(
        ".PlayerDescriptionBlock-subtitle"
    );
    const sub = (subtitle?.innerText || "").toLowerCase();

    if (/по порядку|последовательност|расстав|восстанов.*порядок/i.test(sub)) {
      return "ordering";
    }
    if (/несколько вариант|выберите.*(несколько|все)/i.test(sub)) {
      return "multi";
    }
    if (/один вариант/i.test(sub)) {
      return "single";
    }
    if (/в строке|введите ответ|поле.*ответ/i.test(sub)) {
      return "text";
    }

    // Fallback по DOM
    if (document.querySelector('[aria-roledescription="sortable"]')) {
      return "ordering";
    }
    const checkboxes = document.querySelectorAll(
        '.PlayerOptionCheckable-preview input[type="checkbox"]'
    );
    if (checkboxes.length >= 2) return "multi";
    const radios = document.querySelectorAll(
        '.PlayerOptionCheckable-preview input[type="radio"]'
    );
    if (radios.length >= 2) return "single";
    if (
        document.querySelector(
            'textarea[placeholder*="ответ"]:not([aria-hidden="true"])'
        )
    ) {
      return "text";
    }

    return "single";
  }

  // ---------- Вопрос ----------

  function extractQuestion() {
    const container = document.querySelector(".css-gvoll6");
    if (!container) return null;

    const editor = container.querySelector(
        '[data-testid="textElementEditor"]'
    );
    if (!editor) return null;

    const text = getMultilineText(editor);
    if (!text) return null;

    // Код определяем по моноширинному шрифту или типичным конструкциям.
    const hasMonospace = !!editor.querySelector(
        '[style*="monospace"], [style*="Consolas"], [style*="mono"]'
    );
    const looksLikeCode = /(^|\n)\s*(def |class |import |from |print\(|for |while |if |elif |else:|return |=\s*int\(input)/m
        .test(text);

    return {
      text,
      kind: hasMonospace || looksLikeCode ? "code" : "text"
    };
  }

  // ---------- Опции ----------

  function getOptionElements() {
    const type = detectTaskType();
    if (type === "ordering") {
      return [
        ...document.querySelectorAll('[aria-roledescription="sortable"]')
      ];
    }
    if (type === "multi" || type === "single") {
      return [
        ...document.querySelectorAll(".PlayerOptionCheckable-preview")
      ];
    }
    return [];
  }

  function extractOptions() {
    return getOptionElements()
        .map(el => {
          const editor = el.querySelector(
              '[data-testid="textElementEditor"]'
          );
          return getFlatText(editor || el);
        })
        .filter(Boolean);
  }

  // ---------- Картинки ----------

  function extractImageUrls() {
    const imgs = [
      ...document.querySelectorAll(
          ".PlayerDescriptionBlock-files img, " +
          '[class*="PlayerMediaGalleryFileView"] img'
      )
    ];
    return imgs
        .map(img => img.currentSrc || img.src || "")
        .filter(url => url && !url.startsWith("data:"));
  }

  async function fetchImageAsBase64(url) {
    try {
      const resp = await fetch(url, { credentials: "include" });
      if (!resp.ok) return null;
      const blob = await resp.blob();
      if (blob.size > 4 * 1024 * 1024) return null; // >4MB — не шлём
      const mimeType = blob.type || "image/jpeg";
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(
            null,
            bytes.subarray(i, i + chunk)
        );
      }
      return { mimeType, data: btoa(binary) };
    } catch {
      return null;
    }
  }

  // ---------- Задание целиком ----------

  function extractTask() {
    const questionData = extractQuestion();
    if (!questionData) return null;

    const type = detectTaskType();
    const options = extractOptions();

    if (
        (type === "single" || type === "multi") &&
        options.length < 2
    ) {
      return null;
    }

    return {
      question: questionData.text,
      questionKind: questionData.kind,
      options,
      type,
      imageUrls: extractImageUrls()
    };
  }

  // ---------- Подсветка ----------

  function injectHighlightStyles() {
    if (document.getElementById(HL_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = HL_STYLE_ID;
    style.textContent = `
      .PlayerOptionCheckable-preview[${HL_ATTR}] {
        position: relative; outline: 2px solid transparent;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="correct"] {
        outline-color: #2e8b57 !important;
        background: rgba(46,139,87,.08) !important;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="incorrect"] {
        outline-color: #c0392b !important;
        background: rgba(192,57,43,.08) !important;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="uncertain"] {
        outline-color: #b8860b !important;
        background: rgba(184,134,11,.08) !important;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}]::after {
        content: attr(data-cdz-label);
        position: absolute; top: 4px; right: 8px;
        font: 600 10px/1.4 Arial, sans-serif;
        padding: 2px 6px; border-radius: 4px;
        color: #fff; background: #41475c;
        pointer-events: none; z-index: 2;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="correct"]::after {
        background: #2e8b57;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="incorrect"]::after {
        background: #c0392b;
      }
      .PlayerOptionCheckable-preview[${HL_ATTR}="uncertain"]::after {
        background: #b8860b;
      }

      [aria-roledescription="sortable"][${ORDER_ATTR}] {
        position: relative;
        outline: 2px solid #2e8b57 !important;
        background: rgba(46,139,87,.08) !important;
      }
      [aria-roledescription="sortable"][${ORDER_ATTR}]::after {
        content: "→ " attr(${ORDER_ATTR});
        position: absolute; top: -8px; right: 8px;
        font: 700 11px/1 Arial, sans-serif;
        padding: 3px 7px; border-radius: 10px;
        color: #fff; background: #2e8b57;
        pointer-events: none; z-index: 2;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function clearHighlights() {
    document
        .querySelectorAll(`[${HL_ATTR}], [${ORDER_ATTR}]`)
        .forEach(el => {
          el.removeAttribute(HL_ATTR);
          el.removeAttribute("data-cdz-label");
          el.removeAttribute(ORDER_ATTR);
        });
  }

  function highlightOptions(task, result) {
    injectHighlightStyles();
    clearHighlights();

    if (task.type === "single" || task.type === "multi") {
      const byIndex = new Map(
          (result.optionAnalysis || []).map(i => [i.index, i])
      );
      document
          .querySelectorAll(".PlayerOptionCheckable-preview")
          .forEach((el, index) => {
            const a = byIndex.get(index);
            if (!a) return;
            const verdict =
                a.verdict === "likely_correct" ? "correct"
                    : a.verdict === "likely_incorrect" ? "incorrect"
                        : "uncertain";
            el.setAttribute(HL_ATTR, verdict);
            const exceptionMode = result.answerMode === "exception";
            el.setAttribute(
                "data-cdz-label",
                exceptionMode
                    ? (verdict === "correct" ? "НУЖНО ВЫБРАТЬ"
                        : verdict === "incorrect" ? "НЕ ВЫБИРАТЬ" : "?")
                    : (verdict === "correct" ? "вероятно верно"
                        : verdict === "incorrect" ? "вероятно неверно" : "?")
            );
          });
      return;
    }

    if (task.type === "ordering" && Array.isArray(result.sequence)) {
      const els = [
        ...document.querySelectorAll('[aria-roledescription="sortable"]')
      ];
      // sequence — массив исходных индексов в правильном порядке.
      // Например [2,0,3,1] значит: первым идёт элемент с индексом 2.
      result.sequence.forEach((originalIndex, orderIdx) => {
        if (typeof originalIndex !== "number") return;
        const el = els[originalIndex];
        if (!el) return;
        el.setAttribute(ORDER_ATTR, orderIdx + 1);
      });
    }
  }

  function reapplyIfNeeded() {
    if (!lastResult) return;
    const task = extractTask();
    if (!task) return;
    if (JSON.stringify(task) !== lastResultFingerprint) return;

    const els = getOptionElements();
    const missing = els.some(
        el => !el.hasAttribute(HL_ATTR) && !el.hasAttribute(ORDER_ATTR)
    );
    if (missing) highlightOptions(task, lastResult);
  }

  // ---------- Панель ----------

  async function loadPanelGeometry() {
    const stored = await chrome.storage.local.get([POS_KEY, SIZE_KEY]);
    return {
      pos: stored[POS_KEY] || { left: window.innerWidth - 400, top: 60 },
      size: stored[SIZE_KEY] || { width: 380, height: 500 }
    };
  }

  async function savePanelGeometry(pos, size) {
    await chrome.storage.local.set({
      [POS_KEY]: pos,
      [SIZE_KEY]: size
    });
  }

  function applyGeometry(panel, pos, size) {
    panel.style.left = `${pos.left}px`;
    panel.style.top = `${pos.top}px`;
    panel.style.width = `${size.width}px`;
    panel.style.height = `${size.height}px`;
  }

  async function createPanel() {
    if (document.getElementById(PANEL_ID)) return document.getElementById(PANEL_ID);
    if (panelCreationPromise) return panelCreationPromise;

    panelCreationPromise = (async () => {
    const { pos, size } = await loadPanelGeometry();

    const panel = document.createElement("section");
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="cdz-header" id="cdz-drag-handle">
        <strong>ЦДЗ — AI разбор</strong>
        <div class="cdz-header-buttons">
          <button id="cdz-settings" title="Настройки">⚙</button>
          <button id="cdz-pause" title="Пауза">⏸</button>
          <button id="cdz-refresh" title="Повторить">↻</button>
          <button id="cdz-minimize" title="Свернуть">−</button>
        </div>
      </div>
      <div id="cdz-content">
        <div class="cdz-muted">Ожидание задания...</div>
      </div>
      <div class="cdz-footer">
        ИИ может ошибаться. Проверь объяснение самостоятельно.
      </div>
    `;
    document.documentElement.appendChild(panel);

    const style = document.createElement("style");
    style.textContent = `
      #${PANEL_ID} {
        position: fixed; z-index: 2147483647;
        min-width: 280px; min-height: 200px; overflow: hidden;
        display: flex; flex-direction: column;
        background: #171923; color: #f7f7fb;
        border: 1px solid #44485a; border-radius: 12px;
        box-shadow: 0 8px 35px rgba(0,0,0,.45);
        font: 14px/1.5 Arial, sans-serif; resize: both;
      }
      #${PANEL_ID} * { box-sizing: border-box; }
      #${PANEL_ID} .cdz-header {
        display: flex; justify-content: space-between; align-items: center;
        padding: 10px 12px; background: #252a3a;
        border-bottom: 1px solid #44485a;
        cursor: move; user-select: none; flex-shrink: 0;
      }
      #${PANEL_ID} .cdz-header-buttons { display: flex; gap: 4px; }
      #${PANEL_ID} button {
        border: 0; border-radius: 6px; padding: 3px 8px;
        cursor: pointer; color: white; background: #41475c; font-size: 14px;
      }
      #${PANEL_ID} button:hover { background: #4f5670; }
      #${PANEL_ID} #cdz-content { padding: 12px; overflow-y: auto; flex: 1; }
      #${PANEL_ID} .cdz-footer {
        padding: 8px 12px; border-top: 1px solid #44485a;
        color: #aeb4c5; font-size: 11px; flex-shrink: 0;
      }
      #${PANEL_ID}.cdz-minimized {
        height: auto !important; min-height: 0 !important;
        resize: none; overflow: hidden;
      }
      #${PANEL_ID}.cdz-minimized #cdz-content,
      #${PANEL_ID}.cdz-minimized .cdz-footer { display: none !important; }
      #${PANEL_ID} .cdz-muted { color: #aeb4c5; }
      #${PANEL_ID} .cdz-question {
        font-weight: bold; margin-bottom: 12px;
        white-space: pre-wrap; word-break: break-word;
      }
      #${PANEL_ID} .cdz-code {
        background: #0f1117; border: 1px solid #2f3444;
        border-radius: 8px; padding: 10px; margin: 10px 0;
        font: 12px/1.5 Consolas, Monaco, monospace;
        white-space: pre; overflow-x: auto; color: #d7dbe5;
      }
      #${PANEL_ID} .cdz-answer {
        padding: 10px; border-radius: 8px; background: #293d34;
        border: 1px solid #3d7657; margin: 10px 0;
      }
      #${PANEL_ID} .cdz-option {
        padding: 9px; margin: 7px 0; border-radius: 7px;
        background: #252a3a; border: 1px solid #41475c;
      }
      #${PANEL_ID} .cdz-option.correct { border-color:#3b9c68;background:#203b30; }
      #${PANEL_ID} .cdz-option.incorrect { border-color:#a65a5a;background:#402929; }
      #${PANEL_ID} .cdz-option.uncertain { border-color:#a18b4d;background:#3c3525; }
      #${PANEL_ID} .cdz-small { color:#c1c6d3;font-size:12px;margin-top:4px; }
      #${PANEL_ID} .cdz-error { color:#ffaaaa;white-space:pre-wrap; }
      #${PANEL_ID} .cdz-confidence { color:#c1c6d3;font-size:12px;margin-top:8px; }
      #${PANEL_ID} .cdz-type {
        display:inline-block;margin-bottom:8px;padding:2px 8px;
        border-radius:10px;background:#2b3244;color:#b8c2d8;font-size:11px;
      }
      #${PANEL_ID} .cdz-sequence { margin:10px 0;counter-reset:cdzseq; }
      #${PANEL_ID} .cdz-seq-item {
        counter-increment:cdzseq;padding:8px 10px;margin:6px 0;
        background:#203b30;border:1px solid #3b9c68;border-radius:7px;
      }
      #${PANEL_ID} .cdz-seq-item::before {
        content:counter(cdzseq) ". ";color:#6fd39b;font-weight:bold;
      }
      #${PANEL_ID} .cdz-settings { display:flex;flex-direction:column;gap:8px; }
      #${PANEL_ID} .cdz-settings label {
        font-size:12px;color:#b8c2d8;display:flex;flex-direction:column;gap:4px;
      }
      #${PANEL_ID} .cdz-settings input,
      #${PANEL_ID} .cdz-settings select {
        background:#0f1117;color:#f7f7fb;border:1px solid #44485a;
        border-radius:6px;padding:6px 8px;font:13px Arial,sans-serif;width:100%;
      }
      #${PANEL_ID} .cdz-settings-actions { display:flex;gap:8px;margin-top:6px; }
      #${PANEL_ID} .cdz-settings-actions button { padding:6px 12px; }
      #${PANEL_ID} .cdz-saved { color:#6fd39b;font-size:12px; }
      #${PANEL_ID} .cdz-insert {
        display:block;margin-top:10px;padding:8px 12px;
        background:#2e8b57;color:#fff;border-radius:6px;border:0;
        cursor:pointer;font-size:13px;
      }
      #${PANEL_ID} .cdz-insert:hover { background:#3aa66a; }
    `;
    document.documentElement.appendChild(style);

    applyGeometry(panel, pos, size);

    // Drag
    const handle = panel.querySelector("#cdz-drag-handle");
    let dragState = null;

    handle.addEventListener("mousedown", e => {
      if (e.target.closest("button")) return;
      const r = panel.getBoundingClientRect();
      dragState = {
        startX: e.clientX, startY: e.clientY,
        startLeft: r.left, startTop: r.top,
        width: r.width, height: r.height
      };
      e.preventDefault();
    });

    window.addEventListener("mousemove", e => {
      if (!dragState) return;
      const left = dragState.startLeft + (e.clientX - dragState.startX);
      const top = dragState.startTop + (e.clientY - dragState.startY);
      panel.style.left = `${Math.max(-dragState.width + 100, Math.min(window.innerWidth - 80, left))}px`;
      panel.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, top))}px`;
    });

    window.addEventListener("mouseup", () => {
      if (!dragState) return;
      dragState = null;
      const r = panel.getBoundingClientRect();
      savePanelGeometry(
          { left: r.left, top: r.top },
          { width: r.width, height: r.height }
      );
    });

    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        if (panelMinimized) return;
        const r = panel.getBoundingClientRect();
        savePanelGeometry(
            { left: r.left, top: r.top },
            { width: r.width, height: r.height }
        );
      }).observe(panel);
    }

    panel.querySelector("#cdz-minimize").addEventListener("click", async () => {
      const button = panel.querySelector("#cdz-minimize");
      if (!panelMinimized) {
        const rect = panel.getBoundingClientRect();
        expandedPanelSize = { width: rect.width, height: rect.height };
        panel.classList.add("cdz-minimized");
        panel.style.height = "auto";
        panelMinimized = true;
        button.textContent = "□";
        button.title = "Развернуть";
      } else {
        panel.classList.remove("cdz-minimized");
        const restore = expandedPanelSize || size;
        panel.style.width = `${restore.width}px`;
        panel.style.height = `${restore.height}px`;
        panelMinimized = false;
        button.textContent = "−";
        button.title = "Свернуть";
        await savePanelGeometry(
          { left: panel.getBoundingClientRect().left, top: panel.getBoundingClientRect().top },
          restore
        );
      }
    });

    panel.querySelector("#cdz-refresh").addEventListener("click", () => {
      lastQuestionFingerprint = "";
      scheduleAnalysis(true);
    });

    panel.querySelector("#cdz-pause").addEventListener("click", () => {
      panelPaused = !panelPaused;
      panel.querySelector("#cdz-pause").textContent = panelPaused ? "▶" : "⏸";
      if (panelPaused) {
        clearHighlights();
        setContent('<div class="cdz-muted">Анализ приостановлен.</div>');
      } else {
        scheduleAnalysis(true);
      }
    });

    panel.querySelector("#cdz-settings").addEventListener("click", showSettings);

    return panel;
    })();
    try {
      return await panelCreationPromise;
    } finally {
      panelCreationPromise = null;
    }
  }

  async function setContent(html) {
    const panel = await createPanel();
    const c = panel?.querySelector("#cdz-content");
    if (c) c.innerHTML = html;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;",
      '"': "&quot;", "'": "&#039;"
    })[ch]);
  }

  const TYPE_LABELS = {
    single: "Одиночный выбор",
    multi: "Множественный выбор",
    ordering: "Расстановка по порядку",
    text: "Ввод ответа"
  };

  function typeBadge(type, kind) {
    const label = TYPE_LABELS[type] || type;
    const extra = kind === "code" ? " · код" : "";
    return `<div class="cdz-type">${escapeHtml(label + extra)}</div>`;
  }

  function showLoading(task) {
    setContent(`
      ${typeBadge(task.type, task.questionKind)}
      <div class="cdz-question">${escapeHtml(task.question)}</div>
      <div class="cdz-muted">Анализирую...</div>
    `);
  }

  function renderResult(task, result) {
    const type = task.type;
    const kind = task.questionKind;

    // ORDERING
    if (type === "ordering") {
      const seq = Array.isArray(result.sequence) ? result.sequence : [];
      const items = seq.map(item => {
        let text;
        if (typeof item === "number") {
          text = task.options[item] ?? `[элемент ${item}]`;
        } else if (typeof item === "object" && item !== null) {
          text = item.text || item.label || JSON.stringify(item);
        } else {
          text = String(item);
        }
        return `<div class="cdz-seq-item">${escapeHtml(text)}</div>`;
      }).join("");

      setContent(`
        ${typeBadge(type, kind)}
        <div class="cdz-question">${escapeHtml(task.question)}</div>
        <div class="cdz-answer"><strong>Наиболее частый порядок:</strong></div>
        ${result.consensusNote ? `<div class="cdz-muted">${escapeHtml(result.consensusNote)}</div>` : ""}
        <div class="cdz-sequence">${items || '<div class="cdz-muted">Модель не вернула порядок.</div>'}</div>
        <div class="cdz-answer">
          <strong>Объяснение:</strong>
          <div>${escapeHtml(result.reasoning || "")}</div>
        </div>
        <div class="cdz-confidence">Уверенность: ${result.confidence}%</div>
      `);
      return;
    }

    // TEXT / CODE
    if (type === "text") {
      const answer = result.answer || result.codeOutput || "";
      setContent(`
        ${typeBadge(type, kind)}
        <div class="cdz-question">${escapeHtml(task.question)}</div>
        ${
          answer
              ? (kind === "code"
                  ? `<div class="cdz-answer"><strong>Ответ (вывод программы):</strong></div>
                   <div class="cdz-code">${escapeHtml(answer)}</div>`
                  : `<div class="cdz-answer"><strong>Ответ:</strong><div>${escapeHtml(answer)}</div></div>`)
              : ""
      }
        ${result.consensusNote ? `<div class="cdz-muted">${escapeHtml(result.consensusNote)}</div>` : ""}
        ${answer ? `<button class="cdz-insert" id="cdz-do-insert">Вставить в поле ответа</button>` : ""}
        <div class="cdz-answer">
          <strong>Объяснение:</strong>
          <div>${escapeHtml(result.reasoning || "")}</div>
        </div>
        <div class="cdz-confidence">Уверенность: ${result.confidence}%</div>
      `);

      const insertBtn = document.getElementById("cdz-do-insert");
      if (insertBtn && answer) {
        insertBtn.addEventListener("click", () => {
          const inserted = insertAnswerToField(answer);
          insertBtn.textContent = inserted
              ? "Вставлено в поле ответа"
              : "Поле ответа не найдено";
          insertBtn.disabled = inserted;
          if (!inserted) {
            insertBtn.title = "Кликните по полю ответа на странице и попробуйте снова.";
          }
        });
      }
      return;
    }

    // SINGLE / MULTI
    const byIndex = new Map(
        (result.optionAnalysis || []).map(i => [i.index, i])
    );

    const optionsHtml = task.options.map((option, index) => {
      const a = byIndex.get(index) || {
        verdict: "uncertain", reason: "Нет оценки."
      };
      let cls = "uncertain";
      let label = "Не уверен";
      if (a.verdict === "likely_correct") {
        cls = "correct";
        label = result.answerMode === "exception" ? "Нужно выбрать" : "Вероятно подходит";
      } else if (a.verdict === "likely_incorrect") {
        cls = "incorrect";
        label = result.answerMode === "exception" ? "Не выбирать" : "Вероятно не подходит";
      }

      return `
        <div class="cdz-option ${cls}">
          <strong>${index + 1}. ${escapeHtml(option)}</strong>
          <div class="cdz-small">${label}</div>
          <div class="cdz-small">${escapeHtml(a.reason)}</div>
        </div>
      `;
    }).join("");

    setContent(`
      ${typeBadge(type, kind)}
      <div class="cdz-question">${escapeHtml(task.question)}</div>
      <div class="cdz-answer">
        <strong>Наиболее частый ответ:</strong>
        <div>${escapeHtml(result.likelyAnswer || "")}</div>
      </div>
      ${result.consensusNote ? `<div class="cdz-muted">${escapeHtml(result.consensusNote)}</div>` : ""}
      <strong>Разбор вариантов:</strong>
      ${optionsHtml}
      <div class="cdz-answer">
        <strong>Объяснение:</strong>
        <div>${escapeHtml(result.reasoning || "")}</div>
      </div>
      <div class="cdz-confidence">Уверенность модели: ${result.confidence}%</div>
    `);
  }

  function insertAnswerToField(answer) {
    const panel = document.getElementById(PANEL_ID);
    const isVisible = (el) => {
      if (!el || el.disabled || el.readOnly || el.getAttribute("aria-hidden") === "true") return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" &&
          rect.width > 0 && rect.height > 0 && !panel?.contains(el);
    };
    const isEditable = (el) => {
      if (!el || panel?.contains(el)) return false;
      if (el instanceof HTMLTextAreaElement) return true;
      if (el instanceof HTMLInputElement) {
        return ["text", "search", "number", "url", "email"].includes(el.type);
      }
      return el.isContentEditable || el.getAttribute("role") === "textbox";
    };

    const selectors = [
      'textarea[placeholder*="ответ" i]',
      'input[placeholder*="ответ" i]',
      '[contenteditable="true"][aria-label*="ответ" i]',
      '[role="textbox"][aria-label*="ответ" i]',
      'textarea:not([aria-hidden="true"])',
      'input[type="text"]:not([aria-hidden="true"])',
      'input[type="number"]:not([aria-hidden="true"])',
      '[contenteditable="true"]:not([aria-hidden="true"])',
      '[role="textbox"]:not([aria-hidden="true"])'
    ];

    let field = null;
    for (const selector of selectors) {
      field = [...document.querySelectorAll(selector)].find(el => isEditable(el) && isVisible(el));
      if (field) break;
    }

    // If the page uses a custom editor, prefer the currently focused editable field.
    if (!field && isEditable(document.activeElement) && isVisible(document.activeElement)) {
      field = document.activeElement;
    }
    if (!field) return false;

    field.focus();
    if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
      const proto = field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      if (!descriptor?.set) return false;
      descriptor.set.call(field, String(answer));
      field.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertText", data: String(answer)
      }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      field.textContent = String(answer);
      field.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertText", data: String(answer)
      }));
    }
    return true;
  }

  function showError(error) {
    setContent(`
      <div class="cdz-error">
        <strong>Не удалось выполнить анализ</strong>
        <p>${escapeHtml(error)}</p>
      </div>
    `);
  }

  // ---------- Настройки ----------

  const PROVIDER_OPTIONS = [
    { value: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", defaultModel: "gemini-2.5-flash" },
    { value: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini" },
    { value: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "google/gemini-2.5-flash" },
    { value: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat" },
    { value: "custom", label: "Свой (OpenAI-совместимый)", baseUrl: "", defaultModel: "" }
  ];

  async function showSettings() {
    const stored = await chrome.storage.local.get(["settings"]);
    const s = stored.settings || {};
    const current = s.provider || "gemini";
    const def = PROVIDER_OPTIONS.find(p => p.value === current)
        || PROVIDER_OPTIONS[0];

    setContent(`
      <div class="cdz-settings">
        <label>Провайдер
          <select id="cdz-set-provider">
            ${PROVIDER_OPTIONS.map(p =>
        `<option value="${p.value}"${p.value === current ? " selected" : ""}>${escapeHtml(p.label)}</option>`
    ).join("")}
          </select>
        </label>
        <label>Base URL
          <input id="cdz-set-baseurl" type="text"
            value="${escapeHtml(s.baseUrl || def.baseUrl)}"
            placeholder="https://api.example.com/v1">
        </label>
        <label>API-ключ
          <input id="cdz-set-apikey" type="password"
            value="${escapeHtml(s.apiKey || "")}" autocomplete="off">
        </label>
        <label>Модель
          <input id="cdz-set-model" type="text"
            value="${escapeHtml(s.model || def.defaultModel)}">
        </label>
        <div class="cdz-settings-actions">
          <button id="cdz-set-save">Сохранить</button>
          <button id="cdz-set-cancel">Назад</button>
        </div>
        <div id="cdz-set-status" class="cdz-saved"></div>
      </div>
    `);

    const pSel = document.getElementById("cdz-set-provider");
    const bInp = document.getElementById("cdz-set-baseurl");
    const mInp = document.getElementById("cdz-set-model");

    pSel.addEventListener("change", () => {
      const d = PROVIDER_OPTIONS.find(x => x.value === pSel.value);
      if (d) { bInp.value = d.baseUrl; mInp.value = d.defaultModel; }
    });

    document.getElementById("cdz-set-cancel").addEventListener("click", () => {
      if (lastResult) {
        const task = extractTask();
        if (task) renderResult(task, lastResult);
        else setContent('<div class="cdz-muted">Настройки закрыты.</div>');
      } else {
        setContent('<div class="cdz-muted">Настройки закрыты. Нажмите «Повторить» для анализа.</div>');
      }
    });

    document.getElementById("cdz-set-save").addEventListener("click", async () => {
      const status = document.getElementById("cdz-set-status");
      const settings = {
        provider: pSel.value,
        baseUrl: bInp.value.trim().replace(/\/+$/, ""),
        apiKey: document.getElementById("cdz-set-apikey").value.trim(),
        model: mInp.value.trim()
      };
      if (!settings.apiKey) {
        status.textContent = "Укажите API-ключ.";
        return;
      }
      if (!settings.model) {
        status.textContent = "Укажите название модели.";
        return;
      }
      if (settings.provider !== "gemini" && !settings.baseUrl) {
        status.textContent = "Укажите Base URL.";
        return;
      }
      try {
        await chrome.storage.local.set({ settings });
        status.textContent = "Настройки сохранены.";
        setTimeout(() => scheduleAnalysis(true), 300);
      } catch (error) {
        status.textContent = `Не удалось сохранить: ${error.message}`;
      }
    });
  }

  // ---------- Анализ ----------

  async function analyze(task, fingerprint) {
    if (panelPaused) return;
    const currentRequest = ++requestNumber;
    clearHighlights();
    lastResult = null;
    lastResultFingerprint = "";
    showLoading(task);

    try {
      // Ошибки загрузки отдельных изображений не должны ломать анализ текста.
      const images = [];
      for (const url of task.imageUrls || []) {
        const img = await fetchImageAsBase64(url);
        if (img) images.push(img);
      }

      const response = await chrome.runtime.sendMessage({
        type: "ANALYZE_QUESTION",
        payload: { ...task, images }
      });
      if (currentRequest !== requestNumber) return;
      if (!response?.success) {
        throw new Error(response?.error || "Неизвестная ошибка.");
      }

      const currentTask = extractTask();
      if (!currentTask) return;
      if (getTaskFingerprint(currentTask) !== fingerprint) return;

      if (!response.result || typeof response.result !== "object") {
        throw new Error("Сервер вернул пустой или некорректный результат.");
      }
      renderResult(task, response.result);
      highlightOptions(task, response.result);
      lastResult = response.result;
      lastResultFingerprint = fingerprint;
    } catch (error) {
      if (currentRequest === requestNumber) showError(error.message);
    }
  }

  function getTaskFingerprint(task) {
    return JSON.stringify({
      q: task.question,
      o: task.options,
      t: task.type,
      k: task.questionKind,
      i: task.imageUrls || []
    });
  }

  function scheduleAnalysis(force = false) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (panelPaused) return;
      const task = extractTask();
      if (!task) return;
      // fingerprint без imageUrls — чтобы не дёргать анализ при
      // перерисовке <img>, url картинки не меняется, но подстрахуемся
      const fp = getTaskFingerprint(task);
      if (!force && fp === lastQuestionFingerprint) return;
      lastQuestionFingerprint = fp;
      analyze(task, fp);
    }, 700);
  }

  const observer = new MutationObserver(() => {
    scheduleAnalysis();
    reapplyIfNeeded();
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true
  });

  document.addEventListener("click", event => {
    const target = event.target.closest("button, [role='button']");
    if (!target) return;
    const text = getFlatText(target);
    if (
        /далее|назад|вперёд|вперед/i.test(text) ||
        target.closest("[class*='Progress']")
    ) {
      scheduleAnalysis();
    }
  }, true);

  createPanel().then(() => scheduleAnalysis());
})();
