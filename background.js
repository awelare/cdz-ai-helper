const PROVIDERS = {
  gemini: {
    format: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash"
  },
  openai: {
    format: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini"
  },
  openrouter: {
    format: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash"
  },
  deepseek: {
    format: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat"
  },
  custom: { format: "openai", baseUrl: "", defaultModel: "" }
};

const BASE_RULES = [
  "Правила:",
  "- Не выдумывай факты.",
  "- Если данных недостаточно, укажи это и снизь confidence.",
  "- Отвечай на русском языке.",
  "- Верни только валидный JSON без Markdown-обёрток."
].join("\n");

async function getSettings() {
  const stored = await chrome.storage.local.get("settings");
  const settings = stored.settings || {};
  // Поддерживаем старые настройки с одним провайдером.
  const providers = Array.isArray(settings.providers) && settings.providers.length
    ? settings.providers
    : [{ provider: settings.provider || "gemini", apiKey: settings.apiKey || "", model: settings.model || "", baseUrl: settings.baseUrl || "", enabled: true }];
  return { providers: providers.filter(p => p && p.enabled !== false).slice(0, 5) };
}

function resolveProvider(settings) {
  const p = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  return {
    ...p,
    apiKey: String(settings.apiKey || "").trim(),
    model: String(settings.model || p.defaultModel || "").trim(),
    baseUrl: String(settings.baseUrl || p.baseUrl || "").trim().replace(/\/+$/, "")
  };
}

function buildPrompt(type, payload) {
  const question = String(payload.question || "");
  const options = Array.isArray(payload.options) ? payload.options : [];
  const optionsText = options.map((o, i) => `${i}. ${String(o)}`).join("\n");
  const imageNote = (payload.images || []).length
    ? "\nК вопросу приложено изображение. Учитывай его при анализе.\n"
    : "";

  if (type === "ordering") {
    return `Ты — учебный помощник. Определи правильный порядок элементов.
Условие:
${question}
${imageNote}
Элементы (индекс. текст):
${optionsText}

${BASE_RULES}

Верни JSON следующей структуры:
{"sequence":[2,0,3,1],"reasoning":"краткое объяснение","confidence":0}
sequence — массив индексов исходных элементов, каждый индекс от 0 до ${options.length - 1}, без повторов. Длина массива должна быть ${options.length}.`;
  }

  if (type === "text") {
    const isCode = payload.questionKind === "code";
    return `Ты — ${isCode ? "помощник по программированию. Определи фактический вывод кода" : "учебный помощник"}.
${isCode ? "Код / условие" : "Вопрос"}:
${question}
${imageNote}

${BASE_RULES}

Верни JSON:
{"answer":"точный ответ","reasoning":"краткое объяснение","confidence":0}
${isCode ? "Для answer сохрани переводы строк и пробелы в выводе программы." : ""}`;
  }

  const exceptionMode = /\bexcept\b|\bnot\b|\bodd one out\b|кроме|за исключением|выпада\w* из|не подходит|не подходят|не характер\w*|не использу\w*|не является|не являются|лишн\w* вариант|выберите неверн\w*/i.test(question);

  return `Ты — учебный помощник. Проанализируй варианты и найди именно те, которые требуется выбрать по условию.
Вопрос:
${question}
${imageNote}
Варианты (индексы начинаются с нуля):
${optionsText}

${BASE_RULES}

КРИТИЧЕСКИ ВАЖНО:
${exceptionMode
  ? `Это задание на исключение: нужно выбрать варианты, которые НЕ соответствуют объекту/условию. Не путай истинность факта вообще с правильностью выбора. Например, если спрашивают «все признаки, кроме двух», то обычные верные признаки НЕ нужно выбирать, а два неподходящих признака и есть правильный ответ. Для выбранного исключения ставь verdict="likely_correct" (это правильный ответ на задание), даже если утверждение о признаке фактически неверно для указанного объекта. Для подходящих признаков ставь verdict="likely_incorrect" (их выбирать не нужно). В reason объясни именно соответствие/несоответствие признака объекту.`
  : `Оценивай каждый вариант по точной формулировке вопроса. likely_correct означает, что вариант нужно выбрать как ответ на вопрос, а не просто что содержащийся в нём факт верен.`}

Сначала самостоятельно определи полный набор индексов, которые являются ответом на вопрос. Затем согласуй с ним optionAnalysis: likely_correct должны стоять РОВНО у выбранных вариантов, у остальных — likely_incorrect или uncertain. Не допускай противоречия между selectedIndices, likelyAnswer и разбором.

Верни JSON:
{"answerMode":"${exceptionMode ? 'exception' : 'normal'}","selectedIndices":[3,4],"reasoning":"краткое объяснение","optionAnalysis":[{"index":0,"verdict":"likely_correct","reason":"обоснование"}],"likelyAnswer":"номера выбранных вариантов, например 4, 5","confidence":0}
answerMode: exception / normal.
selectedIndices — полный список индексов выбранных вариантов, индексы с нуля, без пропусков и повторов.
verdict: likely_correct / likely_incorrect / uncertain.
optionAnalysis должен содержать ровно ${options.length} объектов — по одному на каждый вариант с индексами от 0 до ${options.length - 1}. Для multi может быть несколько выбранных вариантов.`;
}

function stripFence(value) {
  return String(value || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

function parseModelJson(text) {
  const cleaned = stripFence(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Некоторые API добавляют текст до/после JSON. Извлекаем только объект.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Модель вернула невалидный JSON. Попробуйте повторить запрос.");
  }
}

async function readApiResponse(resp, providerName) {
  const raw = await resp.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { data = { raw }; }

  if (!resp.ok) {
    const message = data?.error?.message || data?.message || data?.raw ||
      `${providerName}: HTTP ${resp.status}`;
    throw new Error(`${providerName}: ${message}`);
  }
  return data;
}

async function callGemini(provider, prompt, images) {
  const url = `${provider.baseUrl}/models/${encodeURIComponent(provider.model)}:generateContent`;
  const parts = [{ text: prompt }];

  for (const image of images) {
    if (!image?.data || !image?.mimeType) continue;
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  }

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": provider.apiKey
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        maxOutputTokens: 4096
      }
    })
  });

  const data = await readApiResponse(resp, "Gemini");
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter(part => typeof part.text === "string" && !part.thought)
    .map(part => part.text)
    .join("");
  if (!text) {
    const reason = candidate?.finishReason ? ` Причина: ${candidate.finishReason}.` : "";
    throw new Error(`Gemini не вернул текстовый ответ.${reason}`);
  }
  return text;
}

async function callOpenAI(provider, prompt, images) {
  const baseUrl = provider.baseUrl.replace(/\/+$/, "");
  const url = `${baseUrl}/chat/completions`;
  const userContent = [{ type: "text", text: prompt }];

  for (const image of images) {
    if (!image?.data || !image?.mimeType) continue;
    userContent.push({
      type: "image_url",
      image_url: { url: `data:${image.mimeType};base64,${image.data}` }
    });
  }

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify({
      model: provider.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Отвечай только валидным JSON." },
        { role: "user", content: userContent }
      ]
    })
  });

  const data = await readApiResponse(resp, provider.provider || "API");
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(part => part?.text || "").join("");
  }
  throw new Error("API вернул пустой ответ. Проверьте модель и настройки провайдера.");
}

function selectedFromResult(result, optionCount) {
  if (Array.isArray(result.selectedIndices)) {
    return [...new Set(result.selectedIndices.filter(i => Number.isInteger(i) && i >= 0 && i < optionCount))].sort((a,b) => a-b);
  }
  // Совместимость с моделями, которые вернули только номера вариантов (1-based).
  const answer = String(result.likelyAnswer || result.answer || "");
  const nums = [...answer.matchAll(/(?:^|\D)(\d{1,2})(?=\D|$)/g)].map(m => Number(m[1]) - 1);
  return [...new Set(nums.filter(i => i >= 0 && i < optionCount))].sort((a,b) => a-b);
}

function tally(items, keyFn) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFn(item.result);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()].sort((a,b) => b[1].length - a[1].length);
}

function makeConsensus(results, errors, type, optionCount) {
  if (!results.length) {
    throw new Error(`Ни один провайдер не ответил. ${errors.map(e => e.name + ': ' + e.message).join(' | ')}`);
  }
  let groups;
  let keyFn;
  if (type === "ordering") {
    keyFn = r => JSON.stringify(Array.isArray(r.sequence) ? r.sequence : []);
  } else if (type === "text") {
    keyFn = r => String(r.answer || "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
  } else {
    keyFn = r => JSON.stringify(selectedFromResult(r, optionCount));
  }
  groups = tally(results, keyFn);
  const [winningKey, winners] = groups[0];
  const tied = groups.length > 1 && groups[1][1].length === winners.length;
  const representative = winners[0].result;
  const votes = winners.length;
  const total = results.length;
  const output = { ...representative };

  if (type === "ordering") {
    try { output.sequence = JSON.parse(winningKey); } catch { output.sequence = representative.sequence || []; }
  } else if (type === "text") {
    output.answer = representative.answer || "";
  } else {
    const selected = selectedFromResult(representative, optionCount);
    const selectedSet = new Set(selected);
    output.selectedIndices = selected;
    output.likelyAnswer = selected.map(i => String(i + 1)).join(", ");
    output.optionAnalysis = (representative.optionAnalysis || []).map(item => ({
      ...item,
      verdict: selectedSet.has(item.index) ? "likely_correct" : "likely_incorrect"
    }));
  }

  const errorsText = errors.length
    ? ` Не ответили ${errors.length}: ${errors.map(e => e.name).join(", ")}.`
    : "";
  output.consensus = {
    votes,
    total,
    tied,
    groups: groups.map(([key, group]) => ({ key, votes: group.length, providers: group.map(x => x.name) })),
    errors: errors.map(e => ({ name: e.name, message: e.message }))
  };
  output.confidence = Math.round((votes / total) * 100);
  output.consensusNote = tied
    ? `Ничья: лидирующие варианты набрали по ${votes} из ${total}. Результат предварительный.${errorsText}`
    : `Совпадение: ${votes} из ${total} ответивших провайдеров.${errorsText}`;
  if (type !== "text" && type !== "ordering" && tied) {
    output.reasoning = `Есть разногласие между провайдерами. Наиболее частый вариант не имеет единоличного большинства. ${output.reasoning || ""}`.trim();
  }
  return output;
}

async function analyzeQuestion(payload) {
  if (!payload || !String(payload.question || "").trim()) {
    throw new Error("Вопрос не прочитан. Убедитесь, что задание отображается на странице.");
  }

  const settings = await getSettings();
  const providers = settings.providers.map((saved, index) => {
    const provider = resolveProvider(saved);
    provider.provider = saved.provider;
    provider.name = `${saved.provider || "Провайдер"} #${index + 1}`;
    if (!provider.apiKey) throw new Error(`${provider.name}: не указан API-ключ в настройках.`);
    if (!provider.model) throw new Error(`${provider.name}: не указана модель в настройках.`);
    if (!provider.baseUrl) throw new Error(`${provider.name}: не указан Base URL в настройках.`);
    return provider;
  });
  if (!providers.length) throw new Error("В настройках не включён ни один провайдер.");

  const type = ["single", "multi", "ordering", "text"].includes(payload.type)
    ? payload.type : "single";
  const prompt = buildPrompt(type, payload);
  const images = Array.isArray(payload.images) ? payload.images : [];

  const settled = await Promise.all(providers.map(async provider => {
    try {
      const raw = provider.format === "gemini"
        ? await callGemini(provider, prompt, images)
        : await callOpenAI(provider, prompt, images);
      const result = parseModelJson(raw);
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Некорректный JSON.");
      const confidence = Number(result.confidence);
      result.confidence = Number.isFinite(confidence) ? Math.max(0, Math.min(100, confidence)) : 0;
      if (type === "ordering" && !Array.isArray(result.sequence)) throw new Error("Нет массива sequence.");
      if (type === "text" && typeof result.answer !== "string") throw new Error("Нет поля answer.");
      if ((type === "single" || type === "multi") && !Array.isArray(result.optionAnalysis)) throw new Error("Нет разбора вариантов.");
      return { ok: true, item: { name: provider.name, result } };
    } catch (error) {
      return { ok: false, error: { name: provider.name, message: error?.message || "Неизвестная ошибка" } };
    }
  }));

  const results = settled.filter(x => x.ok).map(x => x.item);
  const errors = settled.filter(x => !x.ok).map(x => x.error);
  const optionCount = Array.isArray(payload.options) ? payload.options.length : 0;
  const result = makeConsensus(results, errors, type, optionCount);

  if (type === "ordering") {
    const valid = result.sequence.length === optionCount &&
      new Set(result.sequence).size === result.sequence.length &&
      result.sequence.every(i => Number.isInteger(i) && i >= 0 && i < optionCount);
    if (!valid) throw new Error("Большинство провайдеров вернуло некорректный порядок. Попробуйте изменить набор моделей.");
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "ANALYZE_QUESTION") return undefined;

  analyzeQuestion(message.payload)
    .then(result => sendResponse({ success: true, result }))
    .catch(error => sendResponse({
      success: false,
      error: error?.message || "Неизвестная ошибка при обращении к API."
    }));

  return true; // Асинхронный sendResponse.
});
