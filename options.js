const PROVIDERS = [
  { value: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", defaultModel: "gemini-2.5-flash" },
  { value: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini" },
  { value: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "google/gemini-2.5-flash" },
  { value: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat" },
  { value: "custom", label: "Свой (OpenAI-совместимый)", baseUrl: "", defaultModel: "" }
];

const providerSel = document.getElementById("provider");
const baseUrlInput = document.getElementById("baseUrl");
const apiKeyInput = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const status = document.getElementById("status");
const saveButton = document.getElementById("save");

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get("settings");
    const settings = stored.settings || {};
    providerSel.value = settings.provider || "gemini";
    const def = PROVIDERS.find(p => p.value === providerSel.value) || PROVIDERS[0];
    baseUrlInput.value = settings.baseUrl ?? def.baseUrl;
    modelInput.value = settings.model ?? def.defaultModel;
    apiKeyInput.value = settings.apiKey || "";
  } catch (error) {
    status.textContent = `Не удалось загрузить настройки: ${error.message}`;
  }
}

providerSel.addEventListener("change", () => {
  const def = PROVIDERS.find(p => p.value === providerSel.value);
  if (!def) return;
  baseUrlInput.value = def.baseUrl;
  modelInput.value = def.defaultModel;
});

saveButton.addEventListener("click", async () => {
  const settings = {
    provider: providerSel.value,
    baseUrl: baseUrlInput.value.trim().replace(/\/+$/, ""),
    apiKey: apiKeyInput.value.trim(),
    model: modelInput.value.trim()
  };

  if (!settings.apiKey) {
    status.textContent = "Сначала укажите API-ключ.";
    apiKeyInput.focus();
    return;
  }
  if (!settings.model) {
    status.textContent = "Укажите название модели.";
    modelInput.focus();
    return;
  }
  if (settings.provider !== "gemini" && !settings.baseUrl) {
    status.textContent = "Укажите Base URL провайдера.";
    baseUrlInput.focus();
    return;
  }

  saveButton.disabled = true;
  status.textContent = "Сохранение…";
  try {
    await chrome.storage.local.set({ settings });
    status.textContent = "Настройки сохранены.";
  } catch (error) {
    status.textContent = `Ошибка сохранения: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

loadSettings();
