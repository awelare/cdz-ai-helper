const PROVIDERS = [
  { value: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", defaultModel: "gemini-2.5-flash" },
  { value: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini" },
  { value: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "google/gemini-2.5-flash" },
  { value: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat" },
  { value: "custom", label: "Свой (OpenAI-совместимый)", baseUrl: "", defaultModel: "" }
];

const container = document.getElementById("providers");
const status = document.getElementById("status");
const addButton = document.getElementById("addProvider");
const saveButton = document.getElementById("save");

function providerOptions(selected) {
  return PROVIDERS.map(p => `<option value="${p.value}" ${p.value === selected ? "selected" : ""}>${p.label}</option>`).join("");
}

function addCard(data = {}, enabled = true) {
  if (container.children.length >= 5) return;
  const p = PROVIDERS.find(x => x.value === data.provider) || PROVIDERS[0];
  const card = document.createElement("section");
  card.className = "provider-card";
  card.innerHTML = `
    <div class="card-head">
      <h2>Провайдер ${container.children.length + 1}</h2>
      <label class="enabled"><input class="enabled-input" type="checkbox" ${enabled ? "checked" : ""}> Использовать</label>
      <button class="remove" type="button">Удалить</button>
    </div>
    <label>Провайдер</label>
    <select class="provider">${providerOptions(p.value)}</select>
    <label>Base URL</label>
    <input class="baseUrl" type="url" placeholder="https://api.example.com/v1" value="${escapeAttr(data.baseUrl ?? p.baseUrl)}">
    <label>API Key</label>
    <input class="apiKey" type="password" autocomplete="off" placeholder="Вставьте API-ключ" value="${escapeAttr(data.apiKey || "")}">
    <label>Модель</label>
    <input class="model" type="text" placeholder="Название модели" value="${escapeAttr(data.model ?? p.defaultModel)}">
  `;
  card.querySelector(".provider").addEventListener("change", event => {
    const next = PROVIDERS.find(x => x.value === event.target.value);
    card.querySelector(".baseUrl").value = next.baseUrl;
    card.querySelector(".model").value = next.defaultModel;
  });
  card.querySelector(".remove").addEventListener("click", () => {
    if (container.children.length === 1) {
      status.textContent = "Нужен хотя бы один провайдер.";
      return;
    }
    card.remove();
    renumber();
  });
  container.appendChild(card);
  renumber();
  updateAddButton();
}

function escapeAttr(value) {
  return String(value).replace(/[&"<>']/g, ch => ({"&":"&amp;", "\"":"&quot;", "<":"&lt;", ">":"&gt;", "'":"&#39;"}[ch]));
}

function renumber() {
  [...container.children].forEach((card, i) => card.querySelector("h2").textContent = `Провайдер ${i + 1}`);
}

function updateAddButton() {
  addButton.disabled = container.children.length >= 5;
}

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get("settings");
    const settings = stored.settings || {};
    // Совместимость со старой конфигурацией с одним провайдером.
    const list = Array.isArray(settings.providers) && settings.providers.length
      ? settings.providers
      : [{ provider: settings.provider || "gemini", baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model }];
    container.innerHTML = "";
    list.slice(0, 5).forEach((p, i) => addCard(p, p.enabled !== false && (i === 0 || p.enabled === true)));
  } catch (error) {
    status.textContent = `Не удалось загрузить настройки: ${error.message}`;
  }
}

addButton.addEventListener("click", () => addCard({}, true));
saveButton.addEventListener("click", async () => {
  const cards = [...container.children];
  const providers = cards.map(card => ({
    enabled: card.querySelector(".enabled-input").checked,
    provider: card.querySelector(".provider").value,
    baseUrl: card.querySelector(".baseUrl").value.trim().replace(/\/+$/, ""),
    apiKey: card.querySelector(".apiKey").value.trim(),
    model: card.querySelector(".model").value.trim()
  }));
  const active = providers.filter(p => p.enabled);
  if (!active.length) { status.textContent = "Включи хотя бы одного провайдера."; return; }
  for (let i = 0; i < providers.length; i++) {
    const p = providers[i];
    if (!p.enabled) continue;
    if (!p.apiKey) { status.textContent = `У провайдера ${i + 1} не указан API-ключ.`; return; }
    if (!p.model) { status.textContent = `У провайдера ${i + 1} не указана модель.`; return; }
    if (!p.baseUrl) { status.textContent = `У провайдера ${i + 1} не указан Base URL.`; return; }
  }
  saveButton.disabled = true;
  status.textContent = "Сохранение…";
  try {
    await chrome.storage.local.set({ settings: { providers } });
    status.textContent = `Сохранено. Активных провайдеров: ${active.length}.`;
  } catch (error) {
    status.textContent = `Ошибка сохранения: ${error.message}`;
  } finally {
    saveButton.disabled = false;
  }
});

loadSettings();
