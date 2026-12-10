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
  return {
    provider: "gemini",
    apiKey: "",
    model: "",
    baseUrl: "",
    ...(stored.settings || {})
  };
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

  return `Ты — учебный помощник. Проанализируй варианты ответа.
Вопрос:
${question}
${imageNote}
Варианты:
${optionsText}

${BASE_RULES}

Верни JSON:
{"reasoning":"краткое объяснение","optionAnalysis":[{"index":0,"verdict":"likely_correct","reason":"обоснование"}],"likelyAnswer":"дословный текст наиболее вероятного варианта","confidence":0}
verdict: likely_correct / likely_incorrect / uncertain.
optionAnalysis должен содержать ровно ${options.length} объектов — по одному на каждый вариант с индексами от 0 до ${options.length - 1}. Для multi может быть несколько верных вариантов.`;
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

async function analyzeQuestion(payload) {
  if (!payload || !String(payload.question || "").trim()) {
    throw new Error("Вопрос не прочитан. Убедитесь, что задание отображается на странице.");
  }

  const settings = await getSettings();
  const provider = resolveProvider(settings);
  provider.provider = settings.provider;

  if (!provider.apiKey) throw new Error("Не указан API-ключ в настройках.");
  if (!provider.model) throw new Error("Не указана модель в настройках.");
  if (!provider.baseUrl) throw new Error("Не указан Base URL провайдера.");

  const type = ["single", "multi", "ordering", "text"].includes(payload.type)
    ? payload.type : "single";
  const prompt = buildPrompt(type, payload);
  const images = Array.isArray(payload.images) ? payload.images : [];
  const text = provider.format === "gemini"
    ? await callGemini(provider, prompt, images)
    : await callOpenAI(provider, prompt, images);

  const result = parseModelJson(text);
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("Модель вернула JSON неожиданного формата.");
  }

  const confidence = Number(result.confidence);
  result.confidence = Number.isFinite(confidence)
    ? Math.max(0, Math.min(100, confidence)) : 0;

  if (type === "ordering") {
    if (!Array.isArray(result.sequence)) throw new Error("В ответе отсутствует массив sequence.");
    const valid = result.sequence.length === (payload.options || []).length &&
      new Set(result.sequence).size === result.sequence.length &&
      result.sequence.every(i => Number.isInteger(i) && i >= 0 && i < (payload.options || []).length);
    if (!valid) throw new Error("Модель вернула некорректный порядок элементов. Нажмите «Повторить».");
  } else if (type === "text" && typeof result.answer !== "string") {
    throw new Error("В ответе отсутствует поле answer.");
  } else if ((type === "single" || type === "multi") && !Array.isArray(result.optionAnalysis)) {
    throw new Error("В ответе отсутствует разбор вариантов.");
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
