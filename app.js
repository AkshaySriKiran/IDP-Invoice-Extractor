/* =============================================================
 * OmniParse IDP Engine Logic
 * Client-Side Parser, TF-IDF Cog-Search, and SheetJS Export
 * ============================================================= */

// Configure PDF.js Worker safely
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
}

// Invoice line-item registry (AP / commercial documents)
let invoicesRegistry = [];
let extractionQualityMetrics = {
  pageSamples: [],
  ocrConfidence: null,
  modelAccuracy: null,
  pagesProcessed: 0
};

// Document storage for contextual searches
let loadedPages = [];

function initDocumentContext() {
  loadedPages = [];
}

// Global active filters
let currentSearchQuery = "";
let highlightRecordIds = [];

// Filtered view for Excel export
let filteredInvoices = [];

// Safe Lucide icon rendering wrapper
function safeCreateIcons() {
  if (typeof lucide !== 'undefined' && lucide.createIcons) {
    lucide.createIcons();
  }
}

/* -------------------------------------------------------------
 * Theme: dark (default) + light, persisted in localStorage
 * ------------------------------------------------------------- */
const THEME_STORAGE_KEY = "idp_theme";

function getPreferredTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch (e) {}
  return "light";
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch (e) {}

  const toggleBtn = document.getElementById("theme-toggle-btn");
  const toggleLabel = document.getElementById("theme-toggle-label");
  if (toggleBtn) {
    toggleBtn.title = next === "dark" ? "Switch to light mode" : "Switch to dark mode";
    toggleBtn.setAttribute("aria-label", next === "dark" ? "Switch to light mode" : "Switch to dark mode");
  }
  if (toggleLabel) {
    toggleLabel.textContent = next === "dark" ? "Light" : "Dark";
  }
  safeCreateIcons();
}

function initThemeToggle() {
  applyTheme(getPreferredTheme());
  const toggleBtn = document.getElementById("theme-toggle-btn");
  if (!toggleBtn) return;
  toggleBtn.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    applyTheme(current === "dark" ? "light" : "dark");
  });
}

initThemeToggle();

/* -------------------------------------------------------------
 * Python FastAPI extraction backend
 * UI stays in JS; heavy PDF/OCR/LLM work runs on the API.
 * ------------------------------------------------------------- */
const API_BASE_KEY = "omniparse_api_base";
let apiBaseUrl = "http://127.0.0.1:8001";
try {
  const savedApiBase = localStorage.getItem(API_BASE_KEY);
  if (savedApiBase) apiBaseUrl = savedApiBase.replace(/\/$/, "");
} catch (e) {}

async function checkPythonApiHealth() {
  try {
    const resp = await fetch(`${apiBaseUrl}/api/health`, { method: "GET" });
    if (!resp.ok) return false;
    const data = await resp.json();
    // Require the invoice API specifically — port 8001 may be occupied by the
    // maintenance API from the sibling /1 project (same /api/health shape).
    return data && data.status === "ok" && data.service === "omniparse-invoice-api";
  } catch (e) {
    return false;
  }
}

async function extractViaPythonApi(file) {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("engine", engineMode === "ollama" ? "ollama" : "gemini");
  form.append("parse_strategy", parseStrategy === "native" ? "native" : "ocr");
  form.append("gemini_api_key", geminiApiKey || "");
  form.append("gemini_model", geminiModel || "gemini-3.6-flash");
  form.append("ollama_url", ollamaUrl || "http://localhost:11434");
  form.append("ollama_model", ollamaModel || "");

  const startVal = pageRangeStartInput && pageRangeStartInput.value ? parseInt(pageRangeStartInput.value, 10) : NaN;
  const endVal = pageRangeEndInput && pageRangeEndInput.value ? parseInt(pageRangeEndInput.value, 10) : NaN;
  if (!isNaN(startVal) && startVal > 0) form.append("page_start", String(startVal));
  if (!isNaN(endVal) && endVal > 0) form.append("page_end", String(endVal));

  if (learnedPatterns && learnedPatterns.length > 0) {
    form.append("learned_patterns", JSON.stringify(learnedPatterns));
  }

  progressStatus.innerText = `Sending to Python API (${apiBaseUrl})...`;
  progressFill.style.width = "15%";

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 600000); // 10 min for large PDFs
  let resp;
  try {
    resp = await fetch(`${apiBaseUrl}/api/extract`, {
      method: "POST",
      body: form,
      signal: controller.signal
    });
  } catch (err) {
    if (err.name === "AbortError") throw new Error("Python API timed out.");
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = errJson.detail || JSON.stringify(errJson);
    } catch (e) {
      detail = await resp.text();
    }
    throw new Error(detail || `API HTTP ${resp.status}`);
  }

  progressFill.style.width = "85%";
  progressStatus.innerText = "Merging invoice lines into grid...";
  return resp.json();
}

function applyApiExtractResult(result, file) {
  const invoices = (result && result.invoices) || [];
  invoicesRegistry = invoices.map((row, idx) => {
    const mapped = mapInvoiceRow(row, row.page || row.pageNum || 1);
    mapped.id = row.id || idx + 1;
    return mapped;
  });

  loadedPages = ((result && result.pages) || []).map(p => ({
    pageNum: p.pageNum,
    text: p.text || ""
  }));

  const meta = (result && result.meta) || {};
  (meta.warnings || []).forEach(w => appendChatSystemMessage(`⚠️ ${w}`));

  progressFill.style.width = "100%";
  progressStatus.innerText = "Extraction finished!";
  progressOverlay.classList.remove("active");
  activeDocName.innerHTML = `<i data-lucide="file-text"></i><span>${escapeHTML(file.name)}</span>`;
  activeDocName.style.borderColor = "var(--accent-cyan-glow)";
  activeDocName.style.color = "var(--accent-cyan)";
  activeDocName.style.background = "hsla(190, 90%, 50%, 0.05)";
  safeCreateIcons();

  appendChatSystemMessage(
    `Python API extracted **${meta.invoice_count != null ? meta.invoice_count : invoicesRegistry.length}** invoice lines from **"${file.name}"**` +
    `${meta.pages_processed ? ` (${meta.pages_processed}/${meta.pages_total || meta.pages_processed} pages)` : ""}` +
    `${meta.engine ? ` via **${meta.engine}**` : ""}.`
  );
  renderGrid();
  syncVerifyFormFromRegistry();
  normalizeInvoiceRegistry(file.name);
  applyApiQualityMetrics(meta);
  appendExtractionQualityMessage();
  isExtracting = false;
}

// DOM Elements
const invoicesTable = document.getElementById("invoices-table");
const invoicesTableBody = document.getElementById("invoices-table-body");
const tableEmpty = document.getElementById("table-empty");
const countInvoices = document.getElementById("count-invoices");
const countVendors = document.getElementById("count-vendors");
const countInvoiceDocs = document.getElementById("count-invoice-docs");
const filterTabs = document.getElementById("filter-tabs");
const gridSearch = document.getElementById("grid-search");
const addRowBtn = document.getElementById("add-row-btn");
const exportBtn = document.getElementById("export-btn");
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const browseBtn = document.getElementById("browse-btn");
const pageRangeStartInput = document.getElementById("page-range-start");
const pageRangeEndInput = document.getElementById("page-range-end");
const viewerPageRange = document.getElementById("viewer-page-range");
const progressOverlay = document.getElementById("progress-overlay");
const progressFill = document.getElementById("progress-fill");
const progressTitle = document.getElementById("progress-title");
const progressStatus = document.getElementById("progress-status");
const activeDocName = document.getElementById("active-doc-name");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const chatMessages = document.getElementById("chat-messages");

// AI Engine configuration state
let engineMode = "gemini"; // "gemini" | "ollama"
let parseStrategy = "ocr"; // default OCR for scanned invoices
let ollamaUrl = "http://localhost:11434";
let ollamaModel = "";
let isExtracting = false;
let abortExtraction = false;

const ENGINE_MODE_KEY = "omniparse_engine_mode";
try {
  const savedEngineMode = localStorage.getItem(ENGINE_MODE_KEY);
  if (savedEngineMode === "gemini" || savedEngineMode === "ollama") {
    engineMode = savedEngineMode;
  } else if (savedEngineMode === "heuristics") {
    // Heuristics removed in invoices-only app — fall back to Gemini
    engineMode = "gemini";
  }
} catch (e) {}

function saveEngineMode() {
  try {
    localStorage.setItem(ENGINE_MODE_KEY, engineMode);
  } catch (e) {}
}

function isOllamaMode() {
  return engineMode === "ollama";
}

function isGeminiMode() {
  return engineMode === "gemini";
}

// Persisted Ollama connection settings — remembers the last endpoint/model used
// across page reloads instead of always resetting to the hardcoded default above.
const OLLAMA_SETTINGS_KEY = "omniparse_ollama_settings";
let savedOllamaSettings = null;
try {
  const rawOllamaSettings = localStorage.getItem(OLLAMA_SETTINGS_KEY);
  if (rawOllamaSettings) {
    savedOllamaSettings = JSON.parse(rawOllamaSettings);
    if (savedOllamaSettings && savedOllamaSettings.url) {
      ollamaUrl = savedOllamaSettings.url;
    }
    if (savedOllamaSettings && savedOllamaSettings.model) {
      ollamaModel = savedOllamaSettings.model;
    }
  }
} catch (e) {
  console.error("Failed to load saved Ollama settings", e);
}

function saveOllamaSettings() {
  try {
    localStorage.setItem(OLLAMA_SETTINGS_KEY, JSON.stringify({ url: ollamaUrl, model: ollamaModel }));
  } catch (e) {}
}

// Google Gemini API (cloud) engine configuration state.
// SECURITY: never hardcode API keys in source. Keys are entered in Settings and stored only in
// this browser's localStorage (not committed to git). Anyone with the page can still see the key
// in DevTools/network — for public deploys, proxy through a backend instead.
let geminiApiKey = "";
let geminiModel = "gemini-3.6-flash"; // Bogel scanned invoices — best multimodal Flash

const GEMINI_SETTINGS_KEY = "omniparse_gemini_settings";
const GEMINI_FALLBACK_MODEL = "gemini-3.6-flash";
const GEMINI_RECOMMENDED_MODELS = [
  {
    id: "gemini-3.1-flash-lite",
    label: "gemini-3.1-flash-lite — cheaper / faster"
  },
  {
    id: "gemini-3.5-flash",
    label: "gemini-3.5-flash — previous Flash"
  },
  {
    id: "gemini-3.6-flash",
    label: "gemini-3.6-flash — best for Bogel scanned invoices (Recommended)"
  }
];
const RETIRED_GEMINI_MODEL_PATTERNS = [
  /^gemini-1\./i,
  /^gemini-2\.0-/i,
  /^gemini-2\.5-flash$/i,
  /^gemini-2\.5-pro$/i,
  /^gemini-pro$/i,
  /^gemini-flash$/i
];

function isRetiredGeminiModel(modelName) {
  const name = String(modelName || "").trim();
  if (!name) return true;
  return RETIRED_GEMINI_MODEL_PATTERNS.some(rx => rx.test(name));
}

function normalizeGeminiModel(modelName) {
  const name = String(modelName || "").trim().replace(/^models\//, "");
  if (!name || isRetiredGeminiModel(name)) return GEMINI_FALLBACK_MODEL;
  return name;
}

function geminiModelLabel(modelId) {
  const id = normalizeGeminiModel(modelId);
  const recommended = GEMINI_RECOMMENDED_MODELS.find(m => m.id === id);
  if (recommended) return recommended.label;
  const lower = id.toLowerCase();
  if (lower.includes("flash-lite") || lower.includes("flashlite")) {
    return `${id} — Flash-Lite: best for high-volume, simpler extraction`;
  }
  if (lower.includes("pro")) {
    return `${id} — Pro: best for dense invoices`;
  }
  if (lower.includes("flash")) {
    return `${id} — Flash: better for dense invoices`;
  }
  return id;
}

function populateGeminiModelSelect(availableModelIds, preferredModelId) {
  if (!geminiModelInput) return;

  const available = new Set(
    (availableModelIds || [])
      .map(id => String(id || "").trim().replace(/^models\//, ""))
      .filter(Boolean)
  );
  const hasAvailabilityFilter = available.size > 0;

  geminiModelInput.innerHTML = "";

  // Only show the short curated list (never dump every API model).
  GEMINI_RECOMMENDED_MODELS.forEach(model => {
    if (hasAvailabilityFilter && !available.has(model.id)) return;
    const option = document.createElement("option");
    option.value = model.id;
    option.innerText = model.label;
    geminiModelInput.appendChild(option);
  });

  // If Verify Key's live list omitted our curated IDs, still show the short list.
  if (geminiModelInput.options.length === 0) {
    GEMINI_RECOMMENDED_MODELS.forEach(model => {
      const option = document.createElement("option");
      option.value = model.id;
      option.innerText = model.label;
      geminiModelInput.appendChild(option);
    });
  }

  const preferred = normalizeGeminiModel(preferredModelId || geminiModel);
  const optionIds = Array.from(geminiModelInput.options).map(o => o.value);
  let selected = optionIds.includes(preferred) ? preferred : null;
  if (!selected) {
    selected = optionIds.find(id => id === "gemini-3.6-flash")
      || optionIds.find(id => id === "gemini-3.5-flash")
      || optionIds.find(id => id === "gemini-3.1-flash-lite")
      || optionIds[0];
  }
  geminiModelInput.value = selected;
  geminiModel = normalizeGeminiModel(selected);
}

let savedGeminiSettings = null;
try {
  const rawGeminiSettings = localStorage.getItem(GEMINI_SETTINGS_KEY);
  if (rawGeminiSettings) {
    savedGeminiSettings = JSON.parse(rawGeminiSettings);
    if (savedGeminiSettings && typeof savedGeminiSettings.apiKey === "string") {
      geminiApiKey = savedGeminiSettings.apiKey.trim();
    }
    if (savedGeminiSettings && savedGeminiSettings.model) {
      geminiModel = normalizeGeminiModel(savedGeminiSettings.model);
      if (geminiModel !== savedGeminiSettings.model) {
        savedGeminiSettings.model = geminiModel;
        localStorage.setItem(GEMINI_SETTINGS_KEY, JSON.stringify({
          apiKey: geminiApiKey,
          model: geminiModel
        }));
      }
    }
  }
} catch (e) {
  console.error("Failed to load saved Gemini settings", e);
}

function saveGeminiSettings() {
  try {
    // Persist only in local browser storage — never write secrets into source files.
    localStorage.setItem(GEMINI_SETTINGS_KEY, JSON.stringify({
      apiKey: String(geminiApiKey || "").trim(),
      model: geminiModel
    }));
  } catch (e) {}
}

function clearGeminiApiKey() {
  geminiApiKey = "";
  if (geminiApiKeyInput) geminiApiKeyInput.value = "";
  saveGeminiSettings();
}

function looksLikeGeminiApiKey(key) {
  const raw = String(key || "").trim();
  // AI Studio now issues auth keys as "AQ...." and older standard keys as "AIza...".
  return /^(AIza[0-9A-Za-z_\-]{20,}|AQ\.[0-9A-Za-z_\-]{20,})$/.test(raw);
}

function geminiAuthHint(key) {
  const raw = String(key || "").trim();
  if (!raw) return "Paste a Gemini API key from Google AI Studio (https://aistudio.google.com/apikey).";
  if (raw.startsWith("ya29.")) {
    return "This looks like an OAuth access token, not a Gemini API key. Create an API key at https://aistudio.google.com/apikey.";
  }
  if (!looksLikeGeminiApiKey(raw)) {
    return "Unexpected key format. Gemini AI Studio keys usually start with AIza... or AQ.";
  }
  return "";
}

function buildGeminiUrl(path) {
  return `https://generativelanguage.googleapis.com/v1beta/${path.replace(/^\//, "")}`;
}

function geminiFetchHeaders() {
  return {
    "Content-Type": "application/json",
    "x-goog-api-key": String(geminiApiKey || "").trim()
  };
}

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Parse Retry-After as delta-seconds or HTTP-date. Returns ms to wait (0 if absent/invalid).
function parseRetryAfterMs(retryAfterHeader) {
  if (!retryAfterHeader) return 0;
  const raw = String(retryAfterHeader).trim();
  if (!raw) return 0;

  // Delta-seconds (integer), including decimals some proxies send.
  if (/^\d+(\.\d+)?$/.test(raw)) {
    return Math.max(0, Math.round(parseFloat(raw) * 1000));
  }

  const asDate = Date.parse(raw);
  if (!isNaN(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return 0;
}

// Gemini generateContent with 429-aware exponential backoff retries.
// Sleeps only inside THIS request's coroutine — other concurrent page workers keep running.
async function fetchGeminiGenerateContent(modelName, fetchBody, options = {}) {
  const timeoutMs = options.timeoutMs || 180000;
  const maxAttempts = options.maxAttempts || 5;
  const requestLabel = options.requestLabel || modelName;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(buildGeminiUrl(`models/${modelName}:generateContent`), {
        method: "POST",
        headers: geminiFetchHeaders(),
        body: JSON.stringify(fetchBody),
        signal: controller.signal
      });

      // Tier 1 overload shows up as 503 more often than 429 — retry both the same way.
      if (response.status !== 429 && response.status !== 503) {
        return response;
      }

      // Drain body so the connection can be reused; do not block sibling workers.
      try { await response.text(); } catch (e) { /* ignore */ }

      const retryAfterHeader = response.headers.get("retry-after");
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
      // Slightly longer base backoff for 503 overload vs pure 429.
      const base = response.status === 503 ? 1200 : 800;
      const backoffMs = Math.min(25000, base * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 300);
      const waitMs = Math.max(retryAfterMs, backoffMs);
      lastError = new Error(
        `Gemini API ${response.status === 503 ? "overloaded (503)" : "rate limited (429)"} ` +
        `on attempt ${attempt}/${maxAttempts}`
      );
      if (attempt < maxAttempts) {
        console.warn(
          `[${requestLabel}] ${lastError.message}. ` +
          `Retry-After=${retryAfterHeader || "n/a"} → pausing THIS request ${waitMs}ms ` +
          `(other concurrent pages continue).`
        );
        await sleepMs(waitMs);
        continue;
      }
      throw lastError;
    } catch (fetchErr) {
      if (fetchErr.name === "AbortError") {
        throw new Error("Gemini API took too long to respond (timeout). The page/image might be too complex.");
      }
      // Re-throw intentional rate-limit exhaustion from above.
      if (fetchErr === lastError && attempt >= maxAttempts) throw fetchErr;

      lastError = fetchErr;
      if (attempt < maxAttempts) {
        const waitMs = Math.min(12000, 500 * Math.pow(2, attempt - 1));
        console.warn(`[${requestLabel}] Gemini network error on attempt ${attempt}/${maxAttempts}: ${fetchErr.message}. Retrying this request in ${waitMs}ms...`);
        await sleepMs(waitMs);
        continue;
      }
      throw fetchErr;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError || new Error("Gemini API request failed after retries.");
}

// Equipment Manifest state — invoices-only product
let equipmentManifest = null;
const activeEquipmentCategory = "Invoice";

// Few-Shot Learned Patterns (invoice corrections only)
let learnedPatterns = [];
try {
  const savedPatterns = localStorage.getItem("omniparse_learned_patterns");
  if (savedPatterns) {
    const parsed = JSON.parse(savedPatterns);
    learnedPatterns = Array.isArray(parsed)
      ? parsed.filter(p => p && (p.type === "invoices" || !p.type))
      : [];
  }
} catch (e) {
  console.error("Failed to load learned patterns", e);
}

async function fetchManifest() {
  try {
    const res = await fetch("equipment_manifest.json");
    if (res.ok) {
      equipmentManifest = await res.json();
      console.log("Equipment manifest loaded successfully:", equipmentManifest.version);
    } else {
      console.error("Failed to load equipment_manifest.json", res.status);
    }
  } catch (err) {
    console.warn("Error fetching equipment manifest (likely file:// CORS block), using fallback.", err);
    equipmentManifest = {
      categories: {
        "Invoice": { keywords: ["invoice", "vat", "po", "waybill", "naira", "payment", "bill to", "amount due"] }
      }
    };
  }
}
fetchManifest();

let bogelExtractionHints = null;

async function loadBogelHints() {
  if (bogelExtractionHints) return bogelExtractionHints;
  try {
    const resp = await fetch("bogel_extraction_hints.json");
    if (resp.ok) {
      bogelExtractionHints = await resp.json();
    }
  } catch (e) {
    console.warn("Could not load bogel_extraction_hints.json", e);
  }
  return bogelExtractionHints;
}

function inferBogelDocumentType(fileName) {
  const name = String(fileName || "").toLowerCase();
  const map = (bogelExtractionHints && bogelExtractionHints.filename_type_map) || {};
  for (const [key, label] of Object.entries(map)) {
    if (name.includes(key)) return label;
  }
  return "";
}

function normalizeInvoiceRegistry(fileName) {
  if (!invoicesRegistry.length) return;

  const mergeFields = (bogelExtractionHints && bogelExtractionHints.header_merge_fields) || HEADER_FIELD_COLS;
  mergeFields.forEach(col => {
    const donor = invoicesRegistry.find(r => !isBlankOrNA(r[col]));
    if (!donor) return;
    const val = donor[col];
    invoicesRegistry.forEach(r => {
      if (isBlankOrNA(r[col])) r[col] = val;
    });
  });

  const head = invoicesRegistry[0];
  const docType = inferBogelDocumentType(fileName || currentPreviewFileName);
  if (docType) {
    invoicesRegistry.forEach(r => {
      if (isBlankOrNA(r.invoice_type)) r.invoice_type = docType;
    });
  }

  const derived = (bogelExtractionHints && bogelExtractionHints.derived_fields) || {};
  if (derived.lookup_po_from_po_number && isBlankOrNA(head.lookup_po) && !isBlankOrNA(head.po_number)) {
    invoicesRegistry.forEach(r => {
      if (isBlankOrNA(r.lookup_po)) r.lookup_po = head.po_number;
    });
  }
  if (derived.posting_date_from_invoice_date && isBlankOrNA(head.posting_date) && !isBlankOrNA(head.invoice_date)) {
    invoicesRegistry.forEach(r => {
      if (isBlankOrNA(r.posting_date)) r.posting_date = head.invoice_date;
    });
  }

  const fn = String(fileName || currentPreviewFileName || "").toLowerCase();
  if (/fuel|ago|pms/.test(fn)) {
    invoicesRegistry.forEach(r => {
      if (isBlankOrNA(r.currency) && (!isBlankOrNA(r.grand_total) || !isBlankOrNA(r.line_amount))) {
        r.currency = "NGN";
      }
    });
  }
}

// Settings DOM Elements
const engineModeSelect = document.getElementById("engine-mode");
const ollamaSettingsGroup = document.getElementById("ollama-settings-group");
const ollamaUrlInput = document.getElementById("ollama-url");
const ollamaModelSelect = document.getElementById("ollama-model-select");
const btnTestOllama = document.getElementById("btn-test-ollama");
const ollamaInfoText = document.getElementById("ollama-info-text");
const ollamaStatusBadge = document.getElementById("ollama-status-badge");
const cancelExtractBtn = document.getElementById("cancel-extract-btn");
const parseStrategySelect = document.getElementById("parse-strategy");
const parseStrategyGroup = document.getElementById("parse-strategy-group");
const geminiSettingsGroup = document.getElementById("gemini-settings-group");
const geminiApiKeyInput = document.getElementById("gemini-api-key");
const geminiModelInput = document.getElementById("gemini-model-select");
const btnTestGemini = document.getElementById("btn-test-gemini");
const btnClearGeminiKey = document.getElementById("btn-clear-gemini-key");
const geminiInfoText = document.getElementById("gemini-info-text");

// Reflect any restored/persisted endpoint into the input immediately
if (ollamaUrlInput && ollamaUrl) {
  ollamaUrlInput.value = ollamaUrl;
}
if (geminiApiKeyInput && geminiApiKey) {
  geminiApiKeyInput.value = geminiApiKey;
}
if (geminiModelInput && geminiModel) {
  geminiModelInput.value = geminiModel;
}

// Settings event listeners
if (parseStrategySelect) {
  parseStrategySelect.addEventListener("change", (e) => {
    parseStrategy = e.target.value;
  });
}
if (engineModeSelect) {
  engineModeSelect.addEventListener("change", (e) => {
    engineMode = e.target.value;
    saveEngineMode();
    if (engineMode === "ollama") {
      ollamaSettingsGroup.style.display = "block";
      if (geminiSettingsGroup) geminiSettingsGroup.style.display = "none";
      if (parseStrategyGroup) parseStrategyGroup.style.display = "block";
      updateOllamaStatus("offline", "Ollama Mode Selected");
      syncOllama();
    } else {
      engineMode = "gemini";
      engineModeSelect.value = "gemini";
      ollamaSettingsGroup.style.display = "none";
      if (geminiSettingsGroup) geminiSettingsGroup.style.display = "block";
      if (parseStrategyGroup) parseStrategyGroup.style.display = "block";
      updateOllamaStatus("offline", "Gemini API Selected");
      syncGemini();
    }
  });
}

if (ollamaUrlInput) {
  ollamaUrlInput.addEventListener("change", (e) => {
    ollamaUrl = e.target.value.trim();
    saveOllamaSettings();
  });
}

if (ollamaModelSelect) {
  ollamaModelSelect.addEventListener("change", (e) => {
    ollamaModel = e.target.value;
    saveOllamaSettings();
  });
}

if (btnTestOllama) {
  btnTestOllama.addEventListener("click", () => {
    syncOllama();
  });
}

if (geminiApiKeyInput) {
  geminiApiKeyInput.addEventListener("change", (e) => {
    geminiApiKey = e.target.value.trim();
    saveGeminiSettings();
  });
  geminiApiKeyInput.addEventListener("input", (e) => {
    geminiApiKey = e.target.value.trim();
  });
}

if (geminiModelInput) {
  geminiModelInput.addEventListener("change", (e) => {
    geminiModel = normalizeGeminiModel(e.target.value.trim());
    saveGeminiSettings();
  });
}

if (btnTestGemini) {
  btnTestGemini.addEventListener("click", () => {
    syncGemini();
  });
}

if (btnClearGeminiKey) {
  btnClearGeminiKey.addEventListener("click", () => {
    clearGeminiApiKey();
    if (geminiInfoText) {
      geminiInfoText.innerText = "API key cleared from this browser. Paste a new key and click Verify Key.";
      geminiInfoText.className = "ollama-info";
    }
    updateOllamaStatus("offline", "Key cleared", "");
  });
}

if (cancelExtractBtn) {
  cancelExtractBtn.addEventListener("click", () => {
    abortExtraction = true;
    isExtracting = false;
    if (progressOverlay) progressOverlay.classList.remove("active");
    if (progressFill) progressFill.style.width = "0%";
    appendChatSystemMessage("Extraction cancelled. You can upload another document.");
  });
}

function updateOllamaStatus(status, text, infoClass = "") {
  if (!ollamaStatusBadge) return;
  const dot = ollamaStatusBadge.querySelector(".status-dot");
  const label = ollamaStatusBadge.querySelector(".status-text");
  
  dot.className = "status-dot " + status;
  
  if (engineMode === "gemini") {
    label.innerText = status === "online" ? "Gemini Active" : "Gemini Offline";
  } else {
    label.innerText = status === "online" ? "Ollama Active" : "Ollama Offline";
  }
  
  // Ollama and Gemini each have their own info box in the settings panel (only one is visible
  // at a time depending on engineMode), so route the status text to whichever is active.
  const activeInfoEl = engineMode === "gemini" ? geminiInfoText : ollamaInfoText;
  if (activeInfoEl) {
    activeInfoEl.className = "ollama-info " + infoClass;
    if (status === "online") {
      activeInfoEl.innerText = engineMode === "gemini" ? `Connected successfully! Active model: ${geminiModel}` : `Connected successfully! Active model: ${ollamaModel}`;
    } else if (status === "syncing") {
      activeInfoEl.innerText = engineMode === "gemini" ? "Verifying Gemini API key..." : "Syncing local models with Ollama...";
    } else if (status === "error") {
      activeInfoEl.innerText = text;
    } else {
      activeInfoEl.innerText = engineMode === "gemini" ? "Gemini not verified. Click 'Verify Key' to test the connection." : "Ollama not verified. Click 'Sync' to connect.";
    }
  }
}

async function syncOllama() {
  if (!isOllamaMode()) {
    console.log("Skipping Ollama sync — engine mode is", engineMode);
    return;
  }
  const syncIcon = btnTestOllama ? btnTestOllama.querySelector("i") : null;
  if (syncIcon) syncIcon.classList.add("spin-loading");
  updateOllamaStatus("syncing", "Syncing...");
  
  try {
    const res = await fetch(`${ollamaUrl}/api/tags`);
    if (!res.ok) {
      throw new Error(`HTTP error ${res.status}`);
    }
    const data = await res.json();
    if (syncIcon) syncIcon.classList.remove("spin-loading");
    
    if (data.models && data.models.length > 0) {
      ollamaModelSelect.innerHTML = "";
      let selectedIndex = 0;
      let bestPreferenceFound = null;
      // Remembering the model previously used on THIS endpoint takes priority over the generic heuristics below
      const rememberedModel = (savedOllamaSettings && savedOllamaSettings.url === ollamaUrl) ? savedOllamaSettings.model : null;
      data.models.forEach((model, idx) => {
        const option = document.createElement("option");
        option.value = model.name;
        option.innerText = model.name;
        ollamaModelSelect.appendChild(option);
        
        const lowerName = model.name.toLowerCase();
        if (rememberedModel && model.name === rememberedModel) {
          selectedIndex = idx;
          bestPreferenceFound = "remembered";
        } else if (lowerName.includes("manual") && bestPreferenceFound !== "remembered" && bestPreferenceFound !== "manual") {
          selectedIndex = idx;
          bestPreferenceFound = "manual";
        } else if (lowerName.includes("llama3") && !bestPreferenceFound) {
          selectedIndex = idx;
          bestPreferenceFound = "llama3";
        }
      });
      ollamaModelSelect.selectedIndex = selectedIndex;
      ollamaModel = data.models[selectedIndex].name;
      updateOllamaStatus("online", "Connected", "success");
      saveOllamaSettings();
    } else {
      throw new Error("No models installed. Pull a model first, e.g. 'ollama run llama3'");
    }
  } catch (err) {
    if (syncIcon) syncIcon.classList.remove("spin-loading");
    console.error("Ollama connection failed", err);
    updateOllamaStatus(
      "error", 
      `Connection failed: ${err.message}. Ensure Ollama (or NoLlama) is running at ${ollamaUrl} and CORS is enabled.`, 
      "error"
    );
    ollamaModelSelect.innerHTML = `<option value="llama3">llama3 (Fallback)</option>`;
    ollamaModel = "llama3";
  }
}

// Verify the Gemini API key/model by hitting the lightweight models.list endpoint
async function syncGemini() {
  const syncIcon = btnTestGemini ? btnTestGemini.querySelector("i") : null;
  if (syncIcon) syncIcon.classList.add("spin-loading");
  updateOllamaStatus("syncing", "Verifying...");

  try {
    // Always read the latest value from the input before verifying.
    if (geminiApiKeyInput && geminiApiKeyInput.value.trim()) {
      geminiApiKey = geminiApiKeyInput.value.trim();
    }
    if (!geminiApiKey) {
      throw new Error("No API key entered.");
    }
    if (!looksLikeGeminiApiKey(geminiApiKey)) {
      throw new Error(geminiAuthHint(geminiApiKey) || "Invalid Gemini API key format.");
    }

    const res = await fetch(buildGeminiUrl("models"), {
      method: "GET",
      headers: {
        "x-goog-api-key": String(geminiApiKey || "").trim()
      }
    });
    if (syncIcon) syncIcon.classList.remove("spin-loading");

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const apiMsg = (errBody.error && errBody.error.message) || `HTTP error ${res.status}`;
      throw new Error(`${apiMsg} If this persists, create a fresh key at https://aistudio.google.com/apikey`);
    }
    const data = await res.json();

    // Google periodically retires model versions (e.g. old "-flash"/"-pro" names stop being
    // available to new API keys). Only keep models this key can actually call for extraction,
    // and populate the dropdown from that live list instead of trusting a hardcoded name.
    const usableModels = (data.models || []).filter(m =>
      Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent")
    );

    if (usableModels.length === 0) {
      throw new Error("Key is valid, but no generateContent-capable models were returned by the API.");
    }

    if (geminiModelInput) {
      // Remembering the model previously used with this same key takes priority.
      const rememberedModel = normalizeGeminiModel(
        (savedGeminiSettings && savedGeminiSettings.apiKey === geminiApiKey) ? savedGeminiSettings.model : null
      );
      const availableIds = usableModels.map(m => m.name.replace(/^models\//, ""));
      populateGeminiModelSelect(availableIds, rememberedModel || geminiModel || "gemini-3.6-flash");
    }

    updateOllamaStatus("online", "Connected", "success");
    saveGeminiSettings();
  } catch (err) {
    if (syncIcon) syncIcon.classList.remove("spin-loading");
    console.error("Gemini connection failed", err);
    updateOllamaStatus(
      "error",
      `Connection failed: ${err.message}. Check your API key and network connection.`,
      "error"
    );
  }
}

// Helper: keep only real extracted text; missing values stay empty (manual review fills them)
function sanitizeVal(val) {
  if (val === null || val === undefined) return "";
  const s = String(val).trim();
  if (
    s === "" ||
    s.toLowerCase() === "null" ||
    s.toLowerCase() === "undefined" ||
    s.toLowerCase() === "na" ||
    s.toLowerCase() === "n/a" ||
    s.toLowerCase() === "none" ||
    s === "-"
  ) {
    return "";
  }
  return s;
}

function extractContentTokens(text) {
  const stop = new Set([
    "the", "and", "for", "with", "from", "into", "that", "this", "then", "than",
    "are", "was", "were", "have", "has", "had", "will", "shall", "should", "can",
    "must", "not", "all", "any", "page", "unit", "system", "check", "inspect"
  ]);
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(t => t && !stop.has(t) && (t.length >= 4 || /^\d+$/.test(t)));
  return Array.from(new Set(tokens));
}

function isTextGroundedInSource(candidateText, sourceText) {
  const source = String(sourceText || "").toLowerCase();
  if (!source.trim()) return false;
  const tokens = extractContentTokens(candidateText);
  if (tokens.length === 0) return false;

  const matchedTokens = tokens.filter(t => source.includes(t));
  // Short paraphrases need stricter overlap; longer procedure text can be a bit looser.
  const isShort = tokens.length <= 8;
  const tokenThreshold = isShort
    ? Math.max(3, Math.ceil(tokens.length * 0.7))
    : Math.max(2, Math.ceil(tokens.length * 0.5));
  const tokenOk = matchedTokens.length >= tokenThreshold;

  // Require contiguous phrase evidence so index-title word reuse alone is not enough.
  const words = String(candidateText || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(w => w.length >= 3);
  let phraseOk = false;
  if (words.length >= 3) {
    for (let i = 0; i <= words.length - 3; i++) {
      const trigram = `${words[i]} ${words[i + 1]} ${words[i + 2]}`.trim();
      if (trigram.length >= 10 && source.includes(trigram)) {
        phraseOk = true;
        break;
      }
    }
  }
  if (!phraseOk && words.length >= 2) {
    for (let i = 0; i <= words.length - 2; i++) {
      const bigram = `${words[i]} ${words[i + 1]}`.trim();
      if (bigram.length >= 12 && source.includes(bigram)) {
        phraseOk = true;
        break;
      }
    }
  }
  return tokenOk && phraseOk;
}

function isCleanInvoiceRow(row) {
  const vendor = sanitizeVal(row.vendor_name);
  const invNo = sanitizeVal(row.invoice_number);
  const desc = sanitizeVal(row.description);
  const total = sanitizeVal(row.grand_total);
  const lineAmt = sanitizeVal(row.line_amount);
  return Boolean(vendor || invNo || desc || total || lineAmt);
}

function mapInvoiceRow(item, pageNum) {
  return {
    id: 0,
    vendor_name: sanitizeVal(item.vendor_name),
    vendor_address: sanitizeVal(item.vendor_address || item.address),
    vendor_country: sanitizeVal(item.vendor_country || item.country),
    vendor_id: sanitizeVal(item.vendor_id || item.vendor_code),
    company_code: sanitizeVal(item.company_code),
    business_unit: sanitizeVal(item.business_unit),
    invoice_number: sanitizeVal(item.invoice_number),
    invoice_date: sanitizeVal(item.invoice_date),
    due_date: sanitizeVal(item.due_date),
    posting_date: sanitizeVal(item.posting_date),
    buyer_name: sanitizeVal(item.buyer_name),
    po_number: sanitizeVal(item.po_number),
    lookup_po: sanitizeVal(item.lookup_po),
    grn: sanitizeVal(item.grn || item.grn_number),
    grn_total: sanitizeVal(item.grn_total),
    invoice_type: sanitizeVal(item.invoice_type),
    reference_no: sanitizeVal(item.reference_no || item.waybill_number),
    project_context: sanitizeVal(item.project_context || item.rig_well_job),
    description: sanitizeVal(item.description || item.line_description),
    quantity: sanitizeVal(item.quantity),
    unit_price: sanitizeVal(item.unit_price),
    line_amount: sanitizeVal(item.line_amount),
    currency: sanitizeVal(item.currency),
    vat_amount: sanitizeVal(item.vat_amount),
    grand_total: sanitizeVal(item.grand_total),
    bank_details: sanitizeVal(item.bank_details),
    payment_terms: sanitizeVal(item.payment_terms),
    notes: sanitizeVal(item.notes),
    page: pageNum
  };
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isLikelyIndexOrTOCPage(pageText, pageNum = null) {
  if (!pageText) return false;

  const text = String(pageText);
  const lower = text.toLowerCase();
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  if (lower.includes("table of contents")) return true;

  const dotLeaderCount = (text.match(/\.{3,}/g) || []).length;
  const pageRefCount = (lower.match(/\bpage\s+\d{1,3}\b/g) || []).length;
  const contentsWordCount = (lower.match(/\bcontents?\b/g) || []).length;
  const indexWordCount = (lower.match(/\bindex\b/g) || []).length;
  const numberedEntryCount = (text.match(/[A-Za-z][A-Za-z0-9 ,\-\/\(\)]{10,120}(?:\.{2,}\s*|\s{2,})\d{1,3}\b/g) || []).length;
  const sectionEntryCount = (lower.match(/\b(?:chapter|section|appendix|figure|fig\.?|table)\s*[a-z0-9\.\-]{0,12}\s+[a-z][^.!?\n]{0,80}\s+\d{1,3}\b/g) || []).length;
  const tocLineCount = lines.filter(l => /(?:\.{2,}\s*)?\d{1,3}$/.test(l) && /[a-z]/i.test(l) && l.length > 8).length;
  const headingLikeLineCount = lines.filter(l => /^(?:\d+(?:\.\d+)*)\s+[A-Za-z]/.test(l) && !/[.!?]/.test(l)).length;
  const shortLineCount = lines.filter(l => l.split(/\s+/).length <= 14).length;
  const trailingPageNumLineCount = lines.filter(l => /\b\d{1,3}$/.test(l) && l.split(/\s+/).length <= 16).length;
  // Two-column TOCs often leave bare page numbers as their own tokens/lines.
  const barePageNumCount = (text.match(/(?:^|\s)\d{1,3}(?=\s|$)/g) || []).length;
  const sentenceCount = (text.match(/[.!?]/g) || []).length;
  const frontMatter = typeof pageNum === "number" && pageNum <= 8;

  if (dotLeaderCount >= 3) return true;
  if (sectionEntryCount >= 4) return true;
  if ((contentsWordCount > 0 || indexWordCount > 0) && numberedEntryCount >= 4) return true;
  if ((pageRefCount + numberedEntryCount) >= 8 && (dotLeaderCount >= 1 || contentsWordCount > 0 || indexWordCount > 0)) return true;
  // Continuation index pages often have many short heading lines ending with page numbers.
  if (tocLineCount >= 6 && headingLikeLineCount >= 4) return true;
  // Front-matter continuation index: lots of short lines that terminate in page numbers.
  if (frontMatter && trailingPageNumLineCount >= 6 && shortLineCount >= 8) return true;
  // Dense page-number listing with almost no prose sentences (typical TOC / index).
  if (frontMatter && barePageNumCount >= 8 && sentenceCount <= 2 && shortLineCount >= 6) return true;
  if (frontMatter && barePageNumCount >= 10 && sentenceCount <= 3) return true;

  return false;
}

function buildTextFromPdfTextContent(textContent) {
  if (!textContent || !Array.isArray(textContent.items)) return "";
  const items = textContent.items
    .map(item => ({
      str: String(item.str || "").trim(),
      x: Array.isArray(item.transform) ? Number(item.transform[4]) || 0 : 0,
      y: Array.isArray(item.transform) ? Number(item.transform[5]) || 0 : 0,
      hasEOL: Boolean(item.hasEOL)
    }))
    .filter(item => item.str.length > 0);

  if (items.length === 0) return "";

  // Prefer explicit line breaks when available.
  if (items.some(item => item.hasEOL)) {
    const lines = [];
    let currentLine = "";
    items.forEach(item => {
      currentLine += (currentLine ? " " : "") + item.str;
      if (item.hasEOL) {
        lines.push(currentLine.trim());
        currentLine = "";
      }
    });
    if (currentLine) lines.push(currentLine.trim());
    return lines.join("\n");
  }

  // Fallback: cluster items by y-position to reconstruct line-aware text.
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 1.2) return b.y - a.y;
    return a.x - b.x;
  });
  const lines = [];
  let current = [];
  let currentY = sorted[0].y;
  const yTolerance = 2.0;

  sorted.forEach(item => {
    if (Math.abs(item.y - currentY) > yTolerance) {
      if (current.length > 0) {
        current.sort((a, b) => a.x - b.x);
        lines.push(current.map(t => t.str).join(" ").trim());
      }
      current = [item];
      currentY = item.y;
    } else {
      current.push(item);
    }
  });
  if (current.length > 0) {
    current.sort((a, b) => a.x - b.x);
    lines.push(current.map(t => t.str).join(" ").trim());
  }
  return lines.filter(Boolean).join("\n");
}


function shouldProcessPageWithLLM(pageText, pageNum = null) {
  if (!pageText) return false;
  if (isLikelyIndexOrTOCPage(pageText, pageNum)) return false;
  const lowerPageText = pageText.toLowerCase();
  if (lowerPageText.includes("table of contents")) return false;
  return true;
}

async function runOllamaRawTranscription(base64Image) {
  if (!isOllamaMode()) {
    throw new Error("Ollama transcription blocked: current engine mode is " + engineMode);
  }
  const systemPrompt = `You are a strict OCR engine.
DO NOT describe the image. DO NOT say "The image shows" or "This is a picture of".
Your ONLY task is to read the characters and text written in the image and output them.
If the handwriting is messy, make your absolute best guess at the characters.
Output ONLY the transcribed text. Absolutely NO conversational text or descriptions.`;

  const fetchBody = {
    model: ollamaModel,
    prompt: systemPrompt,
    stream: false,
    images: [base64Image],
    options: { temperature: 0.1 }
  };

  const response = await fetch(`${ollamaUrl}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fetchBody)
  });

  if (!response.ok) throw new Error("Ollama network response was not ok");
  const data = await response.json();
  return data.response.trim();
}

// Builds the shared invoice extraction prompt used by every LLM backend.
function buildExtractionPrompt(text, docName) {
  const isOcrVision = /OCR VISION EXTRACTION/i.test(String(text || ""));
  const bogelSection = (bogelExtractionHints && bogelExtractionHints.prompt_section) || "";
  let systemPrompt = `You are an expert AP / commercial invoice parser for oil & gas and industrial operations.
Your task is to analyze the scanned invoice / commercial document below and extract only what is actually printed or written on the document.

Put extracted commercial data in the "invoices" list — one JSON object per line item. Repeat invoice header fields on every line from the same invoice.

CRITICAL EXTRACTION RULES:
- ONLY fill a field when the value is clearly present on the invoice.
- If a field is missing, illegible, or not on the document, use an empty string "" — never invent, guess, or copy from examples.
- Do NOT invent amounts, dates, vendor IDs, company codes, GRNs, or ERP lookup values.
- ERP-only fields (company_code, business_unit, vendor_id, lookup_po, grn, grn_total, posting_date, invoice_type) stay "" unless explicitly printed on the invoice.
${isOcrVision ? `
OCR / SCANNED INVOICE RULES (CRITICAL):
- Read EVERY filled line item row. Do not stop after a few sample rows.
- Prefer completeness of real line rows over brevity.
- Capture handwritten amounts, stamps, and FX notes into notes when present.
` : ""}
Field rules (empty string "" when not on the document):
- vendor_name: supplier / issuer company name
- vendor_address, vendor_country, vendor_id: only if printed
- company_code, business_unit: only if printed (usually ERP — leave "")
- invoice_number: Invoice No. / C/I No. / NO.
- invoice_date: invoice / document date
- due_date, posting_date: only if present
- buyer_name: Bill To / Customer / "To:" party
- po_number: Customer PO / Purchase Order number
- lookup_po, grn, grn_total: only if printed
- invoice_type: only if labeled on the document
- reference_no: Ref no, Waybill no, or similar
- project_context: Rig, Well, Job Number, Field, Diverted To, Requester, billing period — one short string
- description: line-item product/service description
- quantity, unit_price, line_amount: line-level figures; "" when blank
- currency: NGN, USD, etc. Normalize N / Naira → NGN when currency symbol is present
- vat_amount: VAT / tax amount when present
- grand_total: invoice grand / net amount due (repeat on each line when present)
- bank_details: bank name + account number (+ SWIFT if present) in one string
- payment_terms: Net 30, advance %, etc.
- notes: amount in words, handwritten remarks, FX split notes — concise

Document types you may see: Fuel AGO/PMS invoices, handwritten invoices, multi-currency payment requests, PO advance requests, salary / non-Nipex invoices.
Prefer completeness of real line rows. Do NOT invent values.

Response MUST be strictly valid JSON (and only JSON).

CONFIDENCE METRICS (required):
Include a top-level "metrics" object assessing this page:
- ocr_confidence (0-100): How clearly you could read the document — scan quality, blur, handwriting legibility, cropping. Use 90+ for crisp digital text, 70-89 for readable scans, 50-69 for noisy/partial, below 50 for very poor.
- model_accuracy (0-100): Your confidence that extracted field values match what is actually printed — penalize guessed or uncertain values. Empty fields do not reduce this score.

Example Output Structure:
{
  "metrics": {
    "ocr_confidence": 82,
    "model_accuracy": 91
  },
  "invoices": [
    {
      "vendor_name": "EXAMPLE_VENDOR_DO_NOT_COPY",
      "vendor_address": "",
      "vendor_country": "",
      "vendor_id": "",
      "company_code": "",
      "business_unit": "",
      "invoice_number": "EXAMPLE_INV_NO",
      "invoice_date": "EXAMPLE_DATE",
      "due_date": "",
      "posting_date": "",
      "buyer_name": "EXAMPLE_BUYER",
      "po_number": "",
      "lookup_po": "",
      "grn": "",
      "grn_total": "",
      "invoice_type": "",
      "reference_no": "",
      "project_context": "",
      "description": "EXAMPLE_LINE_DESCRIPTION",
      "quantity": "1",
      "unit_price": "1000",
      "line_amount": "1000",
      "currency": "NGN",
      "vat_amount": "",
      "grand_total": "1000",
      "bank_details": "",
      "payment_terms": "",
      "notes": ""
    }
  ]
}`;

  if (bogelSection) {
    systemPrompt += `\n\n${bogelSection}`;
  }
  if (docName) {
    systemPrompt += `\n\nDocument file name (type hint): ${docName}`;
  }

  systemPrompt += `\n\n${learnedPatterns.length > 0 ?
  `CRITICAL LEARNING EXAMPLES:\nThe user has manually corrected past invoice extractions. You MUST strongly weigh these learned patterns when deciding how to extract and format data:\n${JSON.stringify(learnedPatterns, null, 2)}` 
  : ""}

Text to parse:
"""
${text}
"""`;
  return systemPrompt;
}

function extractFirstJsonObject(rawText) {
  const input = String(rawText || "").trim();
  if (!input) return "";

  // Strip common markdown fences before scanning.
  let text = input
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const start = text.indexOf("{");
  if (start === -1) return "";

  let depth = 0;
  let inString = false;
  let escaping = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaping) {
        escaping = false;
      } else if (ch === "\\") {
        escaping = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }

    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  // Truncated JSON: return best-effort slice from first brace.
  return text.slice(start);
}

function repairTruncatedJson(rawJson) {
  let s = String(rawJson || "").trim();
  if (!s) return s;

  // Normalize smart quotes that break JSON.parse
  s = s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");

  // Drop incomplete trailing property / object fragments (common Gemini cutoff).
  s = s.replace(/,\s*"[^"\n]*$/g, "");
  s = s.replace(/,\s*\{[\s\S]*$/g, "");
  s = s.replace(/:\s*"[^"\n]*$/g, ': ""');
  s = s.replace(/:\s*-?\d+(\.\d+)?\s*$/g, ": 0");
  s = s.replace(/,\s*$/g, "");

  // Remove trailing commas before ] or }
  s = s.replace(/,\s*([\]}])/g, "$1");

  let inString = false;
  let escaping = false;
  const stack = [];

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaping) escaping = false;
      else if (ch === "\\") escaping = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      if (stack.length && stack[stack.length - 1] === ch) stack.pop();
    }
  }

  if (inString) s += '"';
  // If we closed a string mid-value after a colon with nothing, ensure value exists.
  s = s.replace(/:\s*"$/g, ': ""');
  s = s.replace(/,\s*$/g, "");
  s = s.replace(/,\s*([\]}])/g, "$1");

  while (stack.length) {
    s += stack.pop();
  }
  return s;
}

function parseModelJsonResponse(rawResponseText) {
  let cleanResponse = String(rawResponseText || "").trim();
  const candidates = [];

  const firstObject = extractFirstJsonObject(cleanResponse);
  if (firstObject) candidates.push(firstObject);

  // Fallback for older greedy behavior / odd wrappers.
  const greedy = cleanResponse.match(/\{[\s\S]*\}/);
  if (greedy && greedy[0] && !candidates.includes(greedy[0])) {
    candidates.push(greedy[0]);
  }
  if (!candidates.includes(cleanResponse)) {
    candidates.push(cleanResponse);
  }

  // Add repaired variants for truncated / malformed Gemini output.
  const repaired = [];
  candidates.forEach(c => {
    const fixed = repairTruncatedJson(c);
    if (fixed && !candidates.includes(fixed) && !repaired.includes(fixed)) {
      repaired.push(fixed);
    }
  });
  candidates.push(...repaired);

  // Also try cutting back to earlier complete object ends.
  if (firstObject && firstObject.length > 40) {
    for (let i = firstObject.length - 2; i > 40; i--) {
      if (firstObject[i] === "}") {
        const slice = repairTruncatedJson(firstObject.slice(0, i + 1));
        if (slice && !candidates.includes(slice)) candidates.push(slice);
        // Don't generate too many candidates.
        if (candidates.length > 12) break;
      }
    }
  }

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      return { json: JSON.parse(candidate), raw: candidate };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Unable to parse model JSON response");
}

// Parses/normalizes LLM JSON into invoice line rows (map, quality filter, grounding).
function clampPct(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function computeGroundingAccuracy(rows, sourceText) {
  const source = String(sourceText || "");
  if (!source.trim() || !rows || !rows.length) return null;

  const probeCols = [
    "vendor_name", "invoice_number", "invoice_date", "grand_total",
    "description", "quantity", "unit_price", "line_amount", "po_number", "buyer_name"
  ];
  let scored = 0;
  let grounded = 0;
  rows.forEach(row => {
    probeCols.forEach(col => {
      const val = sanitizeVal(row[col]);
      if (!val) return;
      scored += 1;
      if (isTextGroundedInSource(val, source)) grounded += 1;
    });
  });
  if (!scored) return null;
  return Math.max(0, Math.min(100, Math.round((grounded / scored) * 100)));
}

function computeOcrConfidenceFallback(usedOcr, sourceText) {
  const nativeLen = String(sourceText || "").trim().length;
  if (usedOcr) {
    if (nativeLen >= 120) return 88;
    if (nativeLen >= 40) return 78;
    return 68;
  }
  if (nativeLen >= 800) return 98;
  if (nativeLen >= 200) return 90;
  if (nativeLen >= 80) return 82;
  return Math.max(45, Math.min(75, 45 + Math.floor(nativeLen / 2)));
}

function resetExtractionQualityMetrics() {
  extractionQualityMetrics = {
    pageSamples: [],
    ocrConfidence: null,
    modelAccuracy: null,
    pagesProcessed: 0
  };
}

function mergeExtractionQualityMetrics(metrics) {
  if (!metrics || metrics.ocrConfidence == null || metrics.modelAccuracy == null) return;
  extractionQualityMetrics.pageSamples.push(metrics);
  const samples = extractionQualityMetrics.pageSamples;
  extractionQualityMetrics.ocrConfidence = Math.round(
    samples.reduce((sum, sample) => sum + sample.ocrConfidence, 0) / samples.length
  );
  extractionQualityMetrics.modelAccuracy = Math.round(
    samples.reduce((sum, sample) => sum + sample.modelAccuracy, 0) / samples.length
  );
  extractionQualityMetrics.pagesProcessed = samples.length;
}

function applyApiQualityMetrics(meta) {
  if (!meta) return;
  if (meta.ocr_confidence == null && meta.model_accuracy == null) {
    computeDocumentQualityFallback();
    return;
  }
  extractionQualityMetrics.pageSamples = [];
  extractionQualityMetrics.ocrConfidence = clampPct(meta.ocr_confidence);
  extractionQualityMetrics.modelAccuracy = clampPct(meta.model_accuracy);
  extractionQualityMetrics.pagesProcessed = meta.pages_processed || 1;
  updateExtractionQualityMetrics();
}

function computeDocumentQualityFallback() {
  if (!invoicesRegistry.length) return;
  const usedOcr = parseStrategy === "ocr" || loadedPages.some(p => /OCR VISION/i.test(String(p.text || "")));
  const sourceText = loadedPages.map(p => p.text || "").join("\n");
  const ocrConfidence = computeOcrConfidenceFallback(usedOcr, sourceText);
  const modelAccuracy = computeGroundingAccuracy(invoicesRegistry, sourceText) ?? ocrConfidence;
  extractionQualityMetrics.pageSamples = [];
  extractionQualityMetrics.ocrConfidence = ocrConfidence;
  extractionQualityMetrics.modelAccuracy = modelAccuracy;
  extractionQualityMetrics.pagesProcessed = Math.max(1, loadedPages.length || extractionQualityMetrics.pagesProcessed || 1);
  updateExtractionQualityMetrics();
}

function processRawModelResponse(rawResponseText, docName, pageNum, base64Image, providerLabel, sourceText = "") {
  let cleanResponse = (rawResponseText || "").trim();
  try {
    const parsed = parseModelJsonResponse(cleanResponse);
    cleanResponse = parsed.raw;
    const resultJson = parsed.json;
    const output = { invoices: [], metrics: null };

    if (resultJson.invoices && Array.isArray(resultJson.invoices)) {
      output.invoices = resultJson.invoices.map(item => mapInvoiceRow(item, pageNum));
    }

    output.invoices = (output.invoices || []).filter(isCleanInvoiceRow);

    const sourcePageText = String(sourceText || "");
    // Guardrail: non-OCR pages must be text-grounded to reduce hallucinations.
    if (!base64Image) {
      if (sourcePageText.trim()) {
        output.invoices = output.invoices.filter(r => {
          const probe = `${r.vendor_name} ${r.invoice_number} ${r.description} ${r.grand_total}`;
          return isTextGroundedInSource(probe, sourcePageText);
        });
      }
    }

    const metricsRaw = resultJson.metrics && typeof resultJson.metrics === "object"
      ? resultJson.metrics
      : {};
    let ocrConfidence = clampPct(metricsRaw.ocr_confidence);
    let modelAccuracy = clampPct(metricsRaw.model_accuracy);

    if (modelAccuracy == null && sourcePageText.trim()) {
      modelAccuracy = computeGroundingAccuracy(output.invoices, sourcePageText);
    }
    if (ocrConfidence == null) {
      ocrConfidence = computeOcrConfidenceFallback(Boolean(base64Image), sourcePageText);
    }
    if (modelAccuracy == null) {
      modelAccuracy = ocrConfidence;
    }

    output.metrics = {
      ocrConfidence,
      modelAccuracy,
      page: pageNum
    };

    return output;
  } catch (parseErr) {
    console.error(`JSON Parsing failed for ${providerLabel || "LLM"} response:`, cleanResponse);
    throw new Error("JSON Parse Error: " + parseErr.message + " | Raw Output: " + cleanResponse.substring(0, 100) + "...");
  }
}

async function runOllamaExtractor(text, docName, pageNum, base64Image = null) {
  if (!isOllamaMode()) {
    throw new Error("Ollama extractor blocked: current engine mode is " + engineMode);
  }
  const systemPrompt = buildExtractionPrompt(text, docName);

  const fetchBody = {
    model: ollamaModel,
    prompt: systemPrompt,
    stream: false,
    format: "json",
    options: {
      temperature: 0.1
    }
  };
  if (base64Image) {
    fetchBody.images = [base64Image];
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 180000); // 180 seconds timeout

  let response;
  try {
    response = await fetch(`${ollamaUrl}/api/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(fetchBody),
      signal: controller.signal
    });
  } catch (fetchErr) {
    if (fetchErr.name === 'AbortError') {
      throw new Error("Ollama took too long to respond (timeout). The image might be too complex or the model is overloaded.");
    }
    throw fetchErr;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new Error(`Ollama API error: ${response.status}`);
  }

  const data = await response.json();
  return processRawModelResponse(data.response, docName, pageNum, base64Image, "Ollama", text);
}

// Gemini cloud extractor — same prompt/parsing pipeline as Ollama.
async function runGeminiExtractor(text, docName, pageNum, base64Image = null, mimeType = "image/jpeg") {
  if (!isGeminiMode()) {
    throw new Error("Gemini extractor blocked: current engine mode is " + engineMode);
  }
  const systemPrompt = buildExtractionPrompt(text, docName);
  let modelName = normalizeGeminiModel(geminiModel);

  const parts = [{ text: systemPrompt }];
  if (base64Image) {
    parts.push({ inline_data: { mime_type: mimeType || "image/jpeg", data: base64Image } });
  }

  const fetchBody = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      // Dense OCR spare tables need more output headroom than text pages.
      maxOutputTokens: base64Image ? 16384 : 8192
    }
  };

  async function postToGemini(activeModel) {
    return fetchGeminiGenerateContent(activeModel, fetchBody, {
      timeoutMs: 180000,
      requestLabel: `page-${pageNum}`
    });
  }

  let response = await postToGemini(modelName);

  // No automatic model fallback on 404 — that doubled traffic across two Flash models
  // in AI Studio usage. Fail loudly so the selected model can be fixed in settings.
  if (!response.ok) {
    let errDetail = "";
    try {
      const errJson = await response.json();
      errDetail = (errJson.error && errJson.error.message) || "";
    } catch (e) {}
    if (response.status === 404) {
      throw new Error(
        `Gemini model "${modelName}" returned 404 Not Found` +
        `${errDetail ? " - " + errDetail : ""}. ` +
        `Pick a live model in Settings (Verify Key) — automatic fallback is disabled to avoid dual-model token waste.`
      );
    }
    throw new Error(`Gemini API error: ${response.status}${errDetail ? " - " + errDetail : ""}`);
  }

  const data = await response.json();
  const candidate = data.candidates && data.candidates[0];
  const rawText = (candidate && candidate.content && candidate.content.parts && candidate.content.parts[0] && candidate.content.parts[0].text) || "";
  if (!rawText) {
    const blockReason = data.promptFeedback && data.promptFeedback.blockReason;
    throw new Error(`Gemini returned no content${blockReason ? " (blocked: " + blockReason + ")" : " (check API key/model name)"}.`);
  }

  return processRawModelResponse(rawText, docName, pageNum, base64Image, "Gemini", text);
}

// Single entry point used by all extraction call sites — dispatches to whichever cloud/local
// LLM engine is currently selected, so callers don't need to branch on engineMode themselves.
// mimeType is only relevant for Gemini (Ollama's API doesn't require one) and defaults to JPEG,
// which matches the canvas-rendered OCR pages; pass the real file type for uploaded images.
async function runLLMExtractor(text, docName, pageNum, base64Image = null, mimeType = "image/jpeg") {
  if (engineMode === "gemini") {
    return runGeminiExtractor(text, docName, pageNum, base64Image, mimeType);
  }
  if (engineMode === "ollama") {
    return runOllamaExtractor(text, docName, pageNum, base64Image);
  }
  throw new Error("LLM extractor is disabled in Heuristics mode.");
}

// Simple markdown formatter helper for chat replies
function renderMarkdown(text) {
  if (!text) return "";
  let html = escapeHTML(text);
  
  // Bold: **text**
  html = html.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  
  // Process lines for bullet points
  const lines = html.split(/\r?\n/);
  const processedLines = lines.map(line => {
    // Bullet points starting with * or -
    if (/^\s*[-*]\s+/.test(line)) {
      const p1 = line.replace(/^\s*[-*]\s+/, '');
      return `<span style="display:inline-block; padding-left:0.75rem; color:var(--accent-cyan); font-weight:500;">• ${p1}</span>`;
    }
    return line;
  });
  
  // Join lines with <br>
  return processedLines.join("<br>");
}

/* -------------------------------------------------------------
 * 1. UI Rendering Engine
 * ------------------------------------------------------------- */
function updateDashboardMetrics() {
  if (countInvoices) countInvoices.innerText = invoicesRegistry.length;

  const vendors = new Set(
    invoicesRegistry
      .map(r => String(r.vendor_name || "").trim().toLowerCase())
      .filter(v => v && v !== "na")
  );
  if (countVendors) countVendors.innerText = vendors.size;

  const docs = new Set(
    invoicesRegistry
      .map(r => String(r.invoice_number || "").trim().toLowerCase())
      .filter(v => v && v !== "na")
  );
  if (countInvoiceDocs) countInvoiceDocs.innerText = docs.size;
}

let renderGridDebounceTimer = null;
const RENDER_GRID_DEBOUNCE_MS = 180;

function getGridScrollEl() {
  return document.querySelector(".grid-container");
}

function renderGridPreservingScroll() {
  const scrollEl = getGridScrollEl();
  const prevTop = scrollEl ? scrollEl.scrollTop : 0;
  const prevLeft = scrollEl ? scrollEl.scrollLeft : 0;
  renderGrid();
  if (scrollEl) {
    scrollEl.scrollTop = prevTop;
    scrollEl.scrollLeft = prevLeft;
  }
}

// Debounce rapid concurrent page completions so the UI doesn't thrash/freeze scroll.
function scheduleRenderGrid(immediate = false) {
  if (immediate) {
    if (renderGridDebounceTimer) {
      clearTimeout(renderGridDebounceTimer);
      renderGridDebounceTimer = null;
    }
    renderGridPreservingScroll();
    return;
  }
  if (renderGridDebounceTimer) clearTimeout(renderGridDebounceTimer);
  renderGridDebounceTimer = setTimeout(() => {
    renderGridDebounceTimer = null;
    renderGridPreservingScroll();
  }, RENDER_GRID_DEBOUNCE_MS);
}

function renderGrid() {
  if (invoicesTableBody) invoicesTableBody.innerHTML = "";

  filteredInvoices = invoicesRegistry.filter(row => {
    if (currentSearchQuery) {
      const q = currentSearchQuery.toLowerCase();
      const matchText = `${row.vendor_name} ${row.invoice_number} ${row.buyer_name} ${row.po_number} ${row.reference_no} ${row.project_context} ${row.description} ${row.grand_total} ${row.notes}`.toLowerCase();
      if (!matchText.includes(q)) return false;
    }
    if (highlightRecordIds.length > 0 && !highlightRecordIds.includes(row.id)) return false;
    return true;
  });

  if (!filteredInvoices.length) {
    tableEmpty.style.display = "flex";
  } else {
    tableEmpty.style.display = "none";
    filteredInvoices.forEach(row => {
      const tr = document.createElement("tr");
      tr.setAttribute("data-id", row.id);
      tr.innerHTML = `
        <td class="page-cell" style="font-weight: 600;">#${row.id}</td>
        <td class="editable" data-col="description" style="white-space: normal; max-width: 160px;" title="${escapeHTML(row.description || "")}">${escapeHTML(row.description || "")}</td>
        <td class="editable" data-col="quantity">${escapeHTML(row.quantity || "")}</td>
        <td class="editable" data-col="unit_price">${escapeHTML(row.unit_price || "")}</td>
        <td class="editable" data-col="line_amount" style="font-weight: 600;">${escapeHTML(row.line_amount || "")}</td>
        <td class="page-cell editable" data-col="page" style="text-align: center;">${escapeHTML(String(row.page || ""))}</td>
        <td class="row-actions">
          <button class="row-btn btn-delete" title="Delete record"><i data-lucide="trash-2"></i></button>
        </td>
      `;
      invoicesTableBody.appendChild(tr);
    });
  }

  const chatFilterChip = document.getElementById("chat-filter-chip");
  if (highlightRecordIds.length === 0 && chatFilterChip) chatFilterChip.remove();
  if (filterTabs) {
    const activeChatFilterChip = document.getElementById("chat-filter-chip");
    filterTabs.style.display = (highlightRecordIds.length > 0 || activeChatFilterChip) ? "flex" : "none";
  }

  safeCreateIcons();
  attachTableListeners();
  updateDashboardMetrics();
  syncVerifyFormFromRegistry();
}

function escapeHTML(str) {
  if (!str) return '';
  return str.toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/* -------------------------------------------------------------
 * 2. In-Line Grid Editing
 * ------------------------------------------------------------- */

function attachTableListeners() {
  const editables = document.querySelectorAll(".data-table td.editable");
  editables.forEach(cell => {
    cell.addEventListener("dblclick", function() {
      if (this.classList.contains("editing")) return;

      const col = this.getAttribute("data-col");
      const tr = this.closest("tr");
      const id = parseInt(tr.getAttribute("data-id"));
      const originalValue = this.innerText.replace("Page ", "");

      this.classList.add("editing");
      const input = document.createElement("input");
      input.type = "text";
      input.value = originalValue;
      this.innerHTML = "";
      this.appendChild(input);
      input.focus();

      const saveEdit = () => {
        let newValue = input.value.trim();
        this.classList.remove("editing");
        const record = invoicesRegistry.find(r => r.id === id);
        if (record) {
          if (col === "page") newValue = parseInt(newValue) || "";
          record[col] = newValue;
          const patternToLearn = { ...record };
          delete patternToLearn.id;
          learnedPatterns.unshift({ type: "invoices", record: patternToLearn });
          if (learnedPatterns.length > 10) learnedPatterns.pop();
          try { localStorage.setItem("omniparse_learned_patterns", JSON.stringify(learnedPatterns)); } catch (e) {}
        }
        renderGrid();
      };

      const cancelEdit = () => {
        this.classList.remove("editing");
        renderGrid();
      };

      input.addEventListener("keydown", function(e) {
        if (e.key === "Enter") saveEdit();
        if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
      });
      input.addEventListener("blur", saveEdit);
    });
  });

  document.querySelectorAll(".data-table .btn-delete").forEach(btn => {
    btn.addEventListener("click", function() {
      const id = parseInt(this.closest("tr").getAttribute("data-id"));
      invoicesRegistry = invoicesRegistry.filter(r => r.id !== id);
      renderGrid();
    });
  });
}

addRowBtn?.addEventListener("click", () => {
  const newId = invoicesRegistry.length > 0 ? Math.max(...invoicesRegistry.map(r => r.id)) + 1 : 1;
  const row = blankInvoiceRow(newId);
  row.vendor_name = "Vendor";
  row.invoice_number = "Invoice No.";
  row.description = "Line Description";
  row.page = "";
  invoicesRegistry.unshift(row);
  renderGrid();
  setTimeout(() => {
    const firstCell = document.querySelector(`#invoices-table tr[data-id="${newId}"] td.editable`);
    if (firstCell) firstCell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  }, 50);
});

gridSearch?.addEventListener("input", (e) => {
  currentSearchQuery = e.target.value;
  highlightRecordIds = []; // clear AI search highlights when manual filtering
  renderGrid();
});

/* -------------------------------------------------------------
 * 3. SheetJS High-Fidelity Excel Export
 * ------------------------------------------------------------- */

exportBtn?.addEventListener("click", () => {
  if (filteredInvoices.length === 0) {
    alert("No invoice lines to export.");
    return;
  }

  const wb = XLSX.utils.book_new();
  const exportInvoices = filteredInvoices.map(r => ({
    "Record ID": `#${r.id}`,
    "Invoice No.": r.invoice_number || "",
    "Company Code": r.company_code || "",
    "Business Unit": r.business_unit || "",
    "Invoice Date": r.invoice_date || "",
    "Vendor": r.vendor_name || "",
    "Vendor Address": r.vendor_address || "",
    "Vendor Country": r.vendor_country || "",
    "Vendor ID": r.vendor_id || "",
    "Total": r.grand_total || "",
    "Currency": r.currency || "",
    "PO / Order Number": r.po_number || "",
    "LookUpPO": r.lookup_po || "",
    "GRN": r.grn || "",
    "GRN Total": r.grn_total || "",
    "Posting Date": r.posting_date || "",
    "Invoice Type": r.invoice_type || "",
    "Due Date": r.due_date || "",
    "Buyer / Customer": r.buyer_name || "",
    "Ref / Waybill": r.reference_no || "",
    "Rig / Well / Job": r.project_context || "",
    "Line Description": r.description || "",
    "Qty": r.quantity || "",
    "Unit Price": r.unit_price || "",
    "Line Amount": r.line_amount || "",
    "VAT": r.vat_amount || "",
    "Bank / Account": r.bank_details || "",
    "Payment Terms": r.payment_terms || "",
    "Comment": r.notes || "",
    "Source Page Reference": r.page ? `Page ${r.page}` : ""
  }));

  const wsInvoices = XLSX.utils.json_to_sheet(exportInvoices);
  wsInvoices['!cols'] = [
    { wch: 10 }, { wch: 22 }, { wch: 16 }, { wch: 14 }, { wch: 12 },
    { wch: 22 }, { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 36 },
    { wch: 8 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 10 },
    { wch: 14 }, { wch: 28 }, { wch: 14 }, { wch: 24 }, { wch: 14 }
  ];
  XLSX.utils.book_append_sheet(wb, wsInvoices, "Invoice Lines");
  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `OmniParse_Invoices_${dateStr}.xlsx`);
});

function resetExtractionUi() {
  isExtracting = false;
  abortExtraction = false;
  if (progressOverlay) progressOverlay.classList.remove("active");
  if (progressFill) progressFill.style.width = "0%";
}

function openFilePicker() {
  if (!fileInput) return;
  if (isExtracting) {
    alert("An extraction is already in progress. Cancel it first or wait for it to finish.");
    return;
  }
  fileInput.click();
}

function initFileUpload() {
  if (!dropZone || !fileInput) {
    console.error("Upload UI missing: drop-zone or file-input not found.");
    return;
  }

  ['dragenter', 'dragover'].forEach(eventName => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    }, false);
  });

  ['dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    }, false);
  });

  dropZone.addEventListener('drop', (e) => {
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      handleFileUpload(files[0]);
    }
  });

  if (browseBtn) {
    browseBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isExtracting) {
        e.preventDefault();
        alert("An extraction is already in progress. Cancel it first or wait for it to finish.");
      }
    });
  }

  const browseLink = document.getElementById("browse-link");
  if (browseLink) {
    browseLink.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isExtracting) {
        e.preventDefault();
        openFilePicker();
      }
    });
  }

  dropZone.addEventListener('click', (e) => {
    if (isExtracting || e.target.closest('#progress-overlay')) return;
    if (e.target.closest('.viewer-toolbar')) return;
    if (e.target.closest('#viewer-canvas-wrap')) return;
    if (e.target.closest('#viewer-page-range')) return;
    if (e.target.closest('#browse-link') || e.target.closest('#browse-btn')) return;
    const empty = document.getElementById("viewer-empty");
    if (empty && !empty.hidden && (e.target === empty || empty.contains(e.target))) {
      openFilePicker();
    }
  });

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleFileUpload(file);
    e.target.value = "";
  });
}

/* -------------------------------------------------------------
 * 4. Document File Reader Scraper (PDF.js)
 * ------------------------------------------------------------- */

const MAX_UPLOAD_SIZE_BYTES = 50 * 1024 * 1024; // 50MB, matches UI copy

async function handleFileUpload(file) {
  if (isExtracting) {
    alert("An extraction is already in progress. Please wait for it to finish or cancel it first.");
    return;
  }

  const extension = file.name.split('.').pop().toLowerCase();
  
  if (extension !== 'pdf' && extension !== 'txt' && extension !== 'jpg' && extension !== 'jpeg' && extension !== 'png') {
    alert("Unsupported file format! Please upload a PDF, TXT, or Image (JPG/PNG).");
    return;
  }

  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    alert(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Maximum supported size is 50MB.`);
    return;
  }

  // Starting a new document replaces previous invoice lines
  if (invoicesRegistry.length > 0) {
    const proceed = confirm(`Loading "${file.name}" will clear the current invoice grid (${invoicesRegistry.length} lines). Continue?`);
    if (!proceed) return;
  }
  invoicesRegistry = [];
  highlightRecordIds = [];
  resetExtractionQualityMetrics();
  updateExtractionQualityMetrics();
  renderGrid();

  await loadBogelHints();

  // Claim the extraction lock immediately
  // async FileReader setup below can't sneak in before the sub-parsers set it themselves
  isExtracting = true;

  // Show the source document alongside extraction for side-by-side review
  loadDocumentPreview(file).catch(err => {
    console.warn("Document preview failed:", err);
  });

  // Active parser overlay animations
  progressOverlay.classList.add("active");
  progressFill.style.width = "0%";
  progressTitle.innerText = `Processing "${file.name}"`;
  progressStatus.innerText = "Checking Python API...";

  try {
    // Prefer FastAPI backend for heavy extraction; fall back to in-browser parser.
    const apiUp = await checkPythonApiHealth();
    if (apiUp) {
      progressStatus.innerText = "Python API online — extracting...";
      const result = await extractViaPythonApi(file);
      applyApiExtractResult(result, file);
      return;
    }

    appendChatSystemMessage(`ℹ️ Python API not reachable at **${apiBaseUrl}** — using in-browser extractor. Start it with \`./start-api.sh\`.`);
    progressStatus.innerText = "Initializing file reader (browser fallback)...";

    if (extension === 'pdf') {
      await extractPDFText(file);
    } else if (extension === 'txt') {
      await extractTXTText(file);
    } else {
      await extractImageText(file);
    }
  } catch (error) {
    console.error(error);
    alert(`Error parsing document: ${error.message}`);
    resetExtractionUi();
  }
}



// Read plain text invoice / commercial document
function extractTXTText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async function(e) {
      const text = e.target.result;
      loadedPages = [{ pageNum: 1, text: text }];
      isExtracting = true;
      abortExtraction = false;

      try {
        const counts = { invoices: 0 };
        let llmChunksProcessed = 0;
        let totalChunksCount = 0;
        const engineLabel = engineMode === "gemini" ? `Gemini (${geminiModel})` : `Ollama (${ollamaModel})`;

        if (engineMode !== "ollama" && engineMode !== "gemini") {
          throw new Error("Select Gemini or Ollama to extract invoices.");
        }

        const maxChunkSize = 8000;
        const chunks = [];
        if (text.length > maxChunkSize) {
          let i = 0;
          while (i < text.length) {
            let end = i + maxChunkSize;
            if (end < text.length) {
              const searchWindow = text.substring(Math.max(i, end - 500), end);
              const lastNewline = searchWindow.lastIndexOf('\n');
              if (lastNewline !== -1) end = end - 500 + lastNewline + 1;
            }
            chunks.push(text.substring(i, end));
            i = end;
          }
          totalChunksCount = chunks.length;
          appendChatSystemMessage(`Text is large. Splitting into **${chunks.length} chunks** for ${engineLabel}...`);
        } else {
          chunks.push(text);
          totalChunksCount = 1;
        }

        for (let idx = 0; idx < chunks.length; idx++) {
          if (abortExtraction) {
            appendChatSystemMessage("Extraction aborted by user.");
            break;
          }
          if (!shouldProcessPageWithLLM(chunks[idx], 1)) continue;
          llmChunksProcessed++;
          progressStatus.innerText = `Processing chunk ${idx + 1} of ${chunks.length} with ${engineLabel}...`;
          progressFill.style.width = `${Math.round(((idx + 1) / chunks.length) * 100)}%`;
          const result = await runLLMExtractor(chunks[idx], file.name, 1);
          mergeExtractionResult(result, counts);
          renderGrid();
        }

        progressFill.style.width = "100%";
        progressStatus.innerText = "Complete!";

        setTimeout(() => {
          progressOverlay.classList.remove("active");
          activeDocName.innerHTML = `<i data-lucide="file-text"></i><span>${escapeHTML(file.name)}</span>`;
          activeDocName.style.borderColor = "var(--accent-cyan-glow)";
          activeDocName.style.color = "var(--accent-cyan)";
          activeDocName.style.background = "hsla(190, 90%, 50%, 0.05)";
          safeCreateIcons();
          appendChatSystemMessage(`Parsed **"${file.name}"** with **${engineLabel}** (${llmChunksProcessed}/${totalChunksCount} chunks). Extracted **${counts.invoices || 0}** invoice lines.`);
          appendExtractionQualityMessage();
          renderGrid();
          isExtracting = false;
          resolve();
        }, 1000);
      } catch (err) {
        console.error("Invoice text parsing failed:", err);
        alert(`${engineMode === "gemini" ? "Gemini API" : "Ollama"} parsing failed: ${err.message}`);
        progressOverlay.classList.remove("active");
        renderGrid();
        isExtracting = false;
        reject(err);
      }
    };
    reader.onerror = () => {
      isExtracting = false;
      reject(new Error("File reading failed."));
    };
    reader.readAsText(file);
  });
}

// Resolve the optional "From Page" / "To Page" inputs into a valid, clamped
// [start, end] range for the given document. Blank/invalid inputs fall back
// to parsing the entire document (start=1, end=totalPages).
function resolvePageRange(totalPages) {
  let start = parseInt(pageRangeStartInput && pageRangeStartInput.value, 10);
  let end = parseInt(pageRangeEndInput && pageRangeEndInput.value, 10);
  const hasStart = !isNaN(start) && start > 0;
  const hasEnd = !isNaN(end) && end > 0;

  if (!hasStart && !hasEnd) {
    return { start: 1, end: totalPages, isPartial: false };
  }

  if (!hasStart) start = 1;
  if (!hasEnd) end = totalPages;

  // Clamp into valid document bounds, and swap if entered backwards
  start = Math.max(1, Math.min(start, totalPages));
  end = Math.max(1, Math.min(end, totalPages));
  if (end < start) {
    const tmp = start;
    start = end;
    end = tmp;
  }

  return { start, end, isPartial: (start !== 1 || end !== totalPages) };
}

function getLLMConcurrency() {
  // Tier 1: 8x caused ~50% success (mostly 404 fallback churn + 503 overload).
  // Cap at 4; 503/429 retries stay per-request. Ollama stays sequential.
  return engineMode === "gemini" ? 4 : 1;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runner() {
    while (nextIndex < items.length) {
      if (abortExtraction) return;
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  const poolSize = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: poolSize }, () => runner()));
  return results;
}

function pageOrderKey(row) {
  const p = parseInt(row && row.page, 10);
  return Number.isFinite(p) ? p : Number.MAX_SAFE_INTEGER;
}

// Keep grid/export order sequential by page even when concurrent calls finish out of order.
function assembleRegistriesInPageOrder() {
  const sorted = [...invoicesRegistry].sort((a, b) => {
    const pa = pageOrderKey(a);
    const pb = pageOrderKey(b);
    if (pa !== pb) return pa - pb;
    return String(a.description || a.vendor_name || a.invoice_number || "")
      .localeCompare(String(b.description || b.vendor_name || b.invoice_number || ""));
  });
  sorted.forEach((row, idx) => { row.id = idx + 1; });
  invoicesRegistry = sorted;
}

function mergeExtractionResult(result, counts) {
  if (!result) return;
  if (result.invoices && result.invoices.length > 0) {
    counts.invoices = (counts.invoices || 0) + result.invoices.length;
    const startingId = invoicesRegistry.length > 0 ? Math.max(...invoicesRegistry.map(r => r.id)) + 1 : 1;
    result.invoices.forEach((r, rIdx) => { r.id = startingId + rIdx; });
    invoicesRegistry = [...invoicesRegistry, ...result.invoices];
  }
  if (result.metrics) {
    mergeExtractionQualityMetrics(result.metrics);
  }
  assembleRegistriesInPageOrder();
  normalizeInvoiceRegistry(currentPreviewFileName);
}

// Page-by-page PDF read with single-page LLM parser, parallelized via concurrency pool.
// Full page text is sent (no truncation). Grid refreshes after every page.
function extractPDFText(file) {
  return new Promise((resolve, reject) => {
    const fileReader = new FileReader();
    fileReader.onload = async function() {
      const typedarray = new Uint8Array(this.result);
      isExtracting = true;
      abortExtraction = false;
      
      try {
        const pdf = await pdfjsLib.getDocument(typedarray).promise;
        const totalPages = pdf.numPages;
        const { start: rangeStart, end: rangeEnd, isPartial: isPartialRange } = resolvePageRange(totalPages);
        loadedPages = [];
        let compiledText = "";
        const counts = { invoices: 0 };
        let llmPagesProcessed = 0;
        let prevPageWasIndex = false;
        const llmJobs = [];
        const useLLM = engineMode === "ollama" || engineMode === "gemini";
        const engineLabel = engineMode === "gemini" ? "Gemini" : "Ollama";
        const concurrency = useLLM ? getLLMConcurrency() : 1;

        if (isPartialRange) {
          appendChatSystemMessage(`Parsing only pages **${rangeStart}\u2013${rangeEnd}** of **${totalPages}** total pages, as requested.`);
        }
        if (useLLM) {
          appendChatSystemMessage(
            engineMode === "gemini"
              ? `Single-page parser with **${concurrency}x Gemini concurrency**, **per-request 429/503 backoff** (no model fallback on 404), **page-ordered assembly**, and **debounced grid refresh**.`
              : `Single-page parser with **${engineLabel}** (one page at a time for local accuracy).`
          );
        }

        // Read pages and queue single-page extraction jobs (full text, no truncation).
        for (let pageNum = rangeStart; pageNum <= rangeEnd; pageNum++) {
          if (abortExtraction) {
            appendChatSystemMessage("Extraction stopped by user request.");
            break;
          }

          progressTitle.innerText = isPartialRange
            ? `Parsing Page ${pageNum} of ${totalPages} (Range ${rangeStart}-${rangeEnd})`
            : `Parsing Page ${pageNum} of ${totalPages}`;
          const progressPercent = Math.round(((pageNum - rangeStart + 1) / (rangeEnd - rangeStart + 1)) * 40);
          progressFill.style.width = `${progressPercent}%`;
          progressStatus.innerText = useLLM ? `Reading page ${pageNum}...` : "Extracting layout string layers...";

          const page = await pdf.getPage(pageNum);
          const textContent = await page.getTextContent();
          const nativePageText = buildTextFromPdfTextContent(textContent);
          let pageText = nativePageText;
          let base64Image = null;

          // Scanned invoices often have no text layer. Auto-OCR when native text is empty/weak
          // so Native mode does not silently skip real spare-parts pages.
          const nativeLen = (nativePageText || "").trim().length;
          const forceOcrForScan = useLLM && nativeLen < 40;
          const useOcr = useLLM && (parseStrategy === "ocr" || forceOcrForScan);
          if (forceOcrForScan && parseStrategy !== "ocr" && pageNum === rangeStart) {
            appendChatSystemMessage(`⚠️ **Scanned PDF detected**: little/no selectable text. Auto-enabling **OCR Vision** for this document so spare-parts tables can be read from page images.`);
          }

          // Always build native text first so TOC/index detection works even in OCR mode.
          // Render OCR images at 2x scale for dense NOV-style spare lists.
          if (useOcr) {
            const viewport = page.getViewport({ scale: 2.0 });
            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d");
            canvas.height = viewport.height;
            canvas.width = viewport.width;
            await page.render({ canvasContext: ctx, viewport }).promise;
            base64Image = canvas.toDataURL("image/jpeg", 0.92).split(",")[1];
            pageText = nativePageText && nativePageText.trim().length > 0
              ? nativePageText
              : "OCR VISION EXTRACTION - Use provided image to extract text.";
          }

          loadedPages.push({ pageNum, text: pageText });
          compiledText += ` ${pageText}`;

          // Never treat OCR-placeholder pages as TOC/index (no real text to classify).
          const tocProbe = nativePageText && nativePageText.trim().length > 40 ? nativePageText : "";
          const isIndexPage = tocProbe ? isLikelyIndexOrTOCPage(tocProbe, pageNum) : false;
          const indexProbe = tocProbe || "";
          const isLikelyContinuation = prevPageWasIndex && pageNum <= 8 && (indexProbe.match(/(?:\.{2,}\s*)?\d{1,3}\b/g) || []).length >= 5;
          if (isIndexPage || isLikelyContinuation) {
            prevPageWasIndex = true;
            console.log(`Skipping Page ${pageNum}: detected as TOC/Index page.`);
            continue;
          }
          prevPageWasIndex = false;

          if (useLLM) {
            if (engineMode === "ollama" && useOcr && pageNum === rangeStart) {
              const lowerModel = ollamaModel.toLowerCase();
              if (!lowerModel.includes("vision") && !lowerModel.includes("llava") && !lowerModel.includes("minicpm") && !lowerModel.includes("qwen")) {
                appendChatSystemMessage(`⚠️ **Model Warning**: You are using OCR Vision mode with **${ollamaModel}**, which appears to be a text-only model! Vision extraction will fail and return 0 results. Please select a vision model (e.g., \`llama3.2-vision\` or \`llava\`).`);
              }
            }
            if (!useOcr && !shouldProcessPageWithLLM(pageText, pageNum)) {
              console.log(`Skipping Page ${pageNum} in ${engineLabel} mode: page filtered out.`);
              continue;
            }
            llmJobs.push({
              pageNum,
              pageText, // full page text — no truncation
              base64Image
            });
          } else {
            // Heuristics engine removed — invoices require Gemini or Ollama
            continue;
          }
        }

        // Parallel single-page extraction (one page per request; concurrency-limited).
        if (useLLM && llmJobs.length > 0 && !abortExtraction) {
          let completed = 0;
          llmPagesProcessed = llmJobs.length;
          progressStatus.innerText = `${engineLabel}: extracting ${llmJobs.length} pages (${concurrency}x concurrent, single-page parser)...`;

          let mergeChain = Promise.resolve();
          const mergeSafe = (result) => {
            mergeChain = mergeChain.then(() => {
              // mergeExtractionResult also re-sorts registries by page number.
              mergeExtractionResult(result, counts);
            });
            return mergeChain;
          };

          await mapWithConcurrency(llmJobs, concurrency, async (job) => {
            if (abortExtraction) return null;
            try {
              const result = await runLLMExtractor(job.pageText, file.name, job.pageNum, job.base64Image);
              await mergeSafe(result);
            } catch (err) {
              console.warn(`${engineLabel} failed on Page ${job.pageNum}:`, err);
              if (job.base64Image) {
                appendChatSystemMessage(`⚠️ **Page ${job.pageNum} Warning**: Failed to parse with ${engineLabel}. Skipping page...`);
              } else {
                appendChatSystemMessage(`⚠️ **Page ${job.pageNum} Warning**: Failed to parse with ${engineLabel} (${err.message}). Skipping page...`);
              }
            } finally {
              completed += 1;
              const extractPercent = 40 + Math.round((completed / llmJobs.length) * 60);
              progressFill.style.width = `${extractPercent}%`;
              progressTitle.innerText = `${engineLabel}: ${completed}/${llmJobs.length} pages`;
              progressStatus.innerText = `Single-page extract (${concurrency} concurrent)...`;
              // Debounced refresh — avoids thrashing when many pages finish together.
              scheduleRenderGrid(completed === llmJobs.length);
            }
            return null;
          });
          await mergeChain;
          assembleRegistriesInPageOrder();
          scheduleRenderGrid(true);
        } else if (!useLLM) {
          appendChatSystemMessage("⚠️ Select **Gemini** or **Ollama** to extract invoices from PDFs.");
          assembleRegistriesInPageOrder();
          scheduleRenderGrid(true);
        }

        if (abortExtraction) {
          appendChatSystemMessage("Extraction stopped by user request.");
        }

        progressFill.style.width = "100%";
        progressStatus.innerText = `Extraction finished!`;
        
        setTimeout(() => {
          progressOverlay.classList.remove("active");
          activeDocName.innerHTML = `<i data-lucide="file-text"></i><span>${escapeHTML(file.name)}</span>`;
          activeDocName.style.borderColor = "var(--accent-cyan-glow)";
          activeDocName.style.color = "var(--accent-cyan)";
          activeDocName.style.background = "hsla(190, 90%, 50%, 0.05)";
          safeCreateIcons();
          
          const pagesInRange = rangeEnd - rangeStart + 1;
          const labelModeText = engineMode === "ollama"
            ? `local LLM (${ollamaModel}) processing ${llmPagesProcessed} / ${pagesInRange} pages`
            : `Gemini API (${geminiModel}) processing ${llmPagesProcessed} / ${pagesInRange} pages (${concurrency}x concurrent)`;
          const rangeLabel = isPartialRange ? `pages ${rangeStart}-${rangeEnd} of ${totalPages}` : `${totalPages} pages`;
          appendChatSystemMessage(`Completed PDF processing for **"${file.name}"** (${rangeLabel}) using **${labelModeText}**. Extracted **${counts.invoices || 0}** invoice lines.`);
          appendExtractionQualityMessage();
          
          if ((counts.invoices || 0) === 0 && compiledText.trim().length < 200) {
            appendChatSystemMessage(`⚠️ **Document Scan Warning**: Little searchable text detected in **"${file.name}"**. Use **OCR Vision** so scanned invoice pages can be read.`);
          }
          
          renderGrid();
          isExtracting = false;
          resolve();
        }, 400);

      } catch (err) {
        isExtracting = false;
        reject(err);
      }
    };
    
    fileReader.readAsArrayBuffer(file);
  });
}

async function extractImageText(file) {
  return new Promise((resolve, reject) => {
    const fileReader = new FileReader();

    fileReader.onload = async function() {
      try {
        const base64Data = fileReader.result.split(',')[1];
        const engineLabel = engineMode === "gemini" ? `Gemini (${geminiModel})` : `Ollama (${ollamaModel})`;
        progressFill.style.width = "50%";
        progressStatus.innerText = `Analyzing invoice image with ${engineLabel}...`;

        let invoicesCount = 0;
        if (engineMode === "ollama" || engineMode === "gemini") {
          try {
            const result = await runLLMExtractor("OCR VISION EXTRACTION", file.name, 1, base64Data, file.type || "image/jpeg");
            const counts = { invoices: 0 };
            mergeExtractionResult(result, counts);
            invoicesCount = counts.invoices || 0;
            renderGrid();
          } catch (err) {
            console.warn(`${engineLabel} failed on image:`, err);
            appendChatSystemMessage(`⚠️ **Image Warning**: Failed to parse with ${engineLabel}. ${engineMode === "ollama" ? "Ensure you are using a vision model." : "Check your API key and model name."}`);
          }
        } else {
          appendChatSystemMessage(`⚠️ Select **Gemini** or **Ollama** to extract invoices from images.`);
        }

        progressFill.style.width = "100%";
        progressStatus.innerText = "Extraction finished!";

        setTimeout(() => {
          progressOverlay.classList.remove("active");
          activeDocName.innerHTML = `<i data-lucide="file-text"></i><span>${escapeHTML(file.name)}</span>`;
          activeDocName.style.borderColor = "var(--accent-cyan-glow)";
          activeDocName.style.color = "var(--accent-cyan)";
          activeDocName.style.background = "hsla(190, 90%, 50%, 0.05)";
          safeCreateIcons();
          appendChatSystemMessage(`Completed image processing for **"${file.name}"** using **${engineLabel}**. Extracted **${invoicesCount}** invoice lines.`);
          appendExtractionQualityMessage();
          renderGrid();
          isExtracting = false;
          resolve();
        }, 1200);
      } catch (err) {
        isExtracting = false;
        reject(err);
      }
    };

    fileReader.readAsDataURL(file);
  });
}

/* -------------------------------------------------------------
 * 5. Cognitive AI Copilot Chatbot Engine
 * ------------------------------------------------------------- */

function appendChatSystemMessage(text) {
  const msg = document.createElement("div");
  msg.className = "chat-message assistant";
  msg.innerHTML = `
    <div class="msg-avatar"><i data-lucide="bot"></i></div>
    <div class="msg-content" style="border-color: var(--accent-green-glow); background: hsla(145, 80%, 48%, 0.03);">
      <p>${escapeHTML(text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')}</p>
    </div>
  `;
  chatMessages.appendChild(msg);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  safeCreateIcons();
}

function appendUserMessage(text) {
  const msg = document.createElement("div");
  msg.className = "chat-message user";
  msg.innerHTML = `
    <div class="msg-avatar"><i data-lucide="user"></i></div>
    <div class="msg-content">
      <p>${escapeHTML(text)}</p>
    </div>
  `;
  chatMessages.appendChild(msg);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  safeCreateIcons();
}

// Client-Side Cognitive Matching and Context Extraction (asynchronous for Ollama RAG support)
// Sends a plain-text (non-JSON) prompt to whichever LLM engine is active and returns the raw
// reply text. Used by the RAG chatbot, which needs a conversational answer rather than the
// structured JSON extraction produced by runOllamaExtractor/runGeminiExtractor.
async function callLLMRagAnswer(ragPrompt) {
  if (engineMode === "gemini") {
    let modelName = normalizeGeminiModel(geminiModel);
    async function postRag(activeModel) {
      return fetchGeminiGenerateContent(activeModel, {
        contents: [{ role: "user", parts: [{ text: ragPrompt }] }],
        generationConfig: { temperature: 0.2 }
      }, { timeoutMs: 120000, maxAttempts: 4 });
    }

    let response = await postRag(modelName);

    if (!response.ok) {
      let errDetail = "";
      try {
        const errJson = await response.json();
        errDetail = (errJson.error && errJson.error.message) || "";
      } catch (e) {}
      if (response.status === 404) {
        throw new Error(
          `Gemini model "${modelName}" returned 404 Not Found` +
          `${errDetail ? " - " + errDetail : ""}. ` +
          `Pick a live model in Settings (Verify Key) — automatic fallback is disabled.`
        );
      }
      throw new Error(`Gemini API returned HTTP ${response.status}${errDetail ? " - " + errDetail : ""}`);
    }
    const data = await response.json();
    const candidate = data.candidates && data.candidates[0];
    const text = (candidate && candidate.content && candidate.content.parts && candidate.content.parts[0] && candidate.content.parts[0].text) || "";
    if (!text) {
      throw new Error("Gemini returned no content (check API key/model name).");
    }
    return text.trim();
  }

  if (engineMode !== "ollama") {
    throw new Error("LLM chat is disabled unless Ollama or Gemini mode is selected.");
  }

  const response = await fetch(`${ollamaUrl}/api/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: ollamaModel,
      prompt: ragPrompt,
      stream: false,
      options: {
        temperature: 0.2
      }
    })
  });
  if (!response.ok) {
    throw new Error(`Ollama Server returned HTTP ${response.status}`);
  }
  const data = await response.json();
  return data.response.trim();
}

async function processCognitiveChatSearch(query) {
  appendUserMessage(query);
  
  // Show typing loader
  const loader = document.createElement("div");
  loader.className = "chat-message assistant";
  loader.id = "chat-loader";
  loader.innerHTML = `
    <div class="msg-avatar"><i data-lucide="bot"></i></div>
    <div class="msg-content">
      <p>${engineMode === "ollama" ? "Synthesizing answer with local LLM..." : engineMode === "gemini" ? "Synthesizing answer with Gemini API..." : "Consulting cog-search indexes..."}</p>
    </div>
  `;
  chatMessages.appendChild(loader);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  safeCreateIcons();

  // Query Tokenization
  const tokens = query.toLowerCase().split(/\s+/).filter(t => t.length > 2);
  if (tokens.length === 0) {
    const loaderElem = document.getElementById("chat-loader");
    if (loaderElem) loaderElem.remove();
    appendAssistantReply("Could you please specify a longer query so I can parse the document indexes accurately?");
    return;
  }

  // Context Search on loadedPages
  let pageMatches = [];
  loadedPages.forEach(page => {
    let score = 0;
    tokens.forEach(token => {
      if (page.text.toLowerCase().includes(token)) {
        score += 1;
      }
    });
    if (score > 0) {
      pageMatches.push({ pageNum: page.pageNum, text: page.text, score: score });
    }
  });
  pageMatches.sort((a, b) => b.score - a.score);

  // Match invoice grid rows for optional AI filter
  let gridMatches = [];
  invoicesRegistry.forEach(row => {
    let score = 0;
    tokens.forEach(token => {
      const text = `${row.vendor_name} ${row.invoice_number} ${row.buyer_name} ${row.po_number} ${row.reference_no} ${row.project_context} ${row.description} ${row.grand_total} ${row.notes}`.toLowerCase();
      if (text.includes(token)) score += 1;
    });
    if (score > 0) gridMatches.push({ rowId: row.id, score });
  });
  gridMatches.sort((a, b) => b.score - a.score);
  const matchingRecordIds = gridMatches.map(m => m.rowId);

  // If a cloud/local LLM engine mode is active
  if (engineMode === "ollama" || engineMode === "gemini") {
    try {
      let contextText = "";
      let topPageNum = null;
      
      if (pageMatches.length > 0) {
        // Use the top 2 matching pages for rich context retrieval
        const topPages = pageMatches.slice(0, 2);
        topPageNum = topPages[0].pageNum;
        contextText = topPages.map(p => `[Page ${p.pageNum} text]:\n${p.text}`).join("\n\n");
      } else {
        contextText = "No relevant text matching this query was found in the document.";
      }

      const ragPrompt = `You are a helpful AI assistant for accounts payable / invoice review. Answer the user's question about the uploaded invoice or commercial document.
Answer using the provided document context below as your primary source of truth. If the answer cannot be found in the context, clearly say it is not explicitly mentioned, and optionally give a brief general AP note if relevant.
Keep the answer concise and useful. Do not invent invoice numbers, PO numbers, or amounts.

Document Context:
"""
${contextText}
"""

User Question: ${query}`;

      const aiReply = await callLLMRagAnswer(ragPrompt);

      const loaderElem = document.getElementById("chat-loader");
      if (loaderElem) loaderElem.remove();

      let responseHTML = `<div style="line-height: 1.5; white-space: normal;">${renderMarkdown(aiReply)}</div>`;
      
      const ragEngineLabel = engineMode === "gemini" ? `Gemini RAG (Model: <strong>${geminiModel}</strong>)` : `Ollama RAG (Model: <strong>${ollamaModel}</strong>)`;
      responseHTML += `<div class="msg-meta">
        <span>${ragEngineLabel}</span>
        ${topPageNum ? `<span class="page-ref">Page ${topPageNum}</span>` : '<span class="page-ref">General Context</span>'}
      </div>`;

      if (gridMatches.length > 0) {
        responseHTML += `<button class="msg-action-btn" onclick="applyChatFilter([${matchingRecordIds.join(',')}])">
          <i data-lucide="filter" style="width:14px;height:14px;"></i>
          <span>Filter Grid to ${gridMatches.length} Matches</span>
        </button>`;
      }

      const msg = document.createElement("div");
      msg.className = "chat-message assistant";
      msg.innerHTML = `
        <div class="msg-avatar"><i data-lucide="bot"></i></div>
        <div class="msg-content" style="border-color: var(--accent-cyan-glow);">
          ${responseHTML}
        </div>
      `;
      chatMessages.appendChild(msg);
      chatMessages.scrollTop = chatMessages.scrollHeight;
      safeCreateIcons();
      return;

    } catch (err) {
      const engineLabel = engineMode === "gemini" ? "Gemini" : "Ollama";
      console.error(`${engineLabel} RAG failed, falling back to heuristics:`, err);
      appendChatSystemMessage(`⚠️ **${engineLabel} connection failed**: ${err.message}. Falling back to keyword search index.`);
    }
  }

  // HEURISTICS TEXT-MATCHING FALLBACK
  setTimeout(() => {
    // Remove loader
    const loaderElem = document.getElementById("chat-loader");
    if (loaderElem) loaderElem.remove();

    if (pageMatches.length === 0 && gridMatches.length === 0) {
      appendAssistantReply(`I searched the invoice context but couldn't find matches relating to **"${query}"**. Try asking about **vendor**, **PO number**, **VAT**, **grand total**, or a **line description**.`);
      return;
    }

    // Synthesize response context
    let topPage = pageMatches[0];
    
    // Locate specific sentence containing matching terms inside the page for premium visual excerpt
    let excerpt = "";
    if (topPage) {
      const sentences = topPage.text.split(/(?<=[.?!])\s+/);
      const bestSentence = sentences.find(s => tokens.some(t => s.toLowerCase().includes(t)));
      excerpt = bestSentence ? bestSentence.trim() : topPage.text.slice(0, 150) + "...";
    }

    let responseHTML = "";
    if (gridMatches.length > 0) {
      responseHTML += `I identified **${gridMatches.length}** invoice line(s) matching your query. `;
      if (topPage) {
        responseHTML += `On **Page ${topPage.pageNum}**, the document states:`;
        responseHTML += `<div class="msg-excerpt">"${escapeHTML(excerpt)}"</div>`;
      }
      responseHTML += `<div class="msg-meta">
        <span>Context Match: <strong>${Math.min(tokens.length, topPage ? topPage.score : 1)} / ${tokens.length} keywords</strong></span>
        ${topPage ? `<span class="page-ref">Page ${topPage.pageNum}</span>` : ''}
      </div>`;
      responseHTML += `<button class="msg-action-btn" onclick="applyChatFilter([${matchingRecordIds.join(',')}])">
        <i data-lucide="filter" style="width:14px;height:14px;"></i>
        <span>Filter Grid to this Result</span>
      </button>`;
    } else {
      // Text context match only
      responseHTML += `I found a textual match in the document context on **Page ${topPage.pageNum}**:`;
      responseHTML += `<div class="msg-excerpt">"${escapeHTML(excerpt)}"</div>`;
      responseHTML += `<div class="msg-meta">
        <span>Keyword overlap: <strong>${topPage.score} matches</strong></span>
        <span class="page-ref">Page ${topPage.pageNum}</span>
      </div>`;
    }

    const msg = document.createElement("div");
    msg.className = "chat-message assistant";
    msg.innerHTML = `
      <div class="msg-avatar"><i data-lucide="bot"></i></div>
      <div class="msg-content">
        <p>${responseHTML}</p>
      </div>
    `;
    chatMessages.appendChild(msg);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    safeCreateIcons();

  }, 600);
}

function appendAssistantReply(text) {
  const msg = document.createElement("div");
  msg.className = "chat-message assistant";
  msg.innerHTML = `
    <div class="msg-avatar"><i data-lucide="bot"></i></div>
    <div class="msg-content">
      <p>${escapeHTML(text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')}</p>
    </div>
  `;
  chatMessages.appendChild(msg);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  safeCreateIcons();
}

// Triggered by the chatbot filter action buttons
window.applyChatFilter = function(rowIds) {
  highlightRecordIds = rowIds;

  const chip = document.createElement("button");
  chip.className = "tab-btn active";
  chip.id = "chat-filter-chip";
  chip.innerHTML = `<i data-lucide="sparkles" style="width:12px;height:12px;display:inline-block;margin-right:4px;"></i>AI Filtered Result`;

  const oldChip = document.getElementById("chat-filter-chip");
  if (oldChip) oldChip.remove();

  if (filterTabs) {
    filterTabs.style.display = "flex";
    filterTabs.appendChild(chip);
  }
  safeCreateIcons();

  chip.addEventListener("click", () => {
    highlightRecordIds = [];
    chip.remove();
    if (filterTabs) filterTabs.style.display = "none";
    renderGrid();
  });

  renderGrid();
};

// Chat Form Listener
chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = chatInput.value.trim();
  if (q) {
    processCognitiveChatSearch(q);
    chatInput.value = "";
  }
});

// Chat suggestions
document.addEventListener("click", (e) => {
  const suggestion = e.target.closest(".suggestion-chip");
  if (suggestion) {
    processCognitiveChatSearch(suggestion.innerText);
  }
});

/* -------------------------------------------------------------
 * Manual Review: document viewer + header field verification
 * ------------------------------------------------------------- */

const HEADER_FIELD_COLS = [
  "invoice_number", "company_code", "business_unit", "invoice_date",
  "vendor_name", "vendor_address", "vendor_country", "vendor_id",
  "grand_total", "currency", "po_number", "lookup_po", "grn", "grn_total",
  "posting_date", "invoice_type", "notes",
  "due_date", "buyer_name", "reference_no", "project_context",
  "vat_amount", "payment_terms", "bank_details"
];

const REQUIRED_HEADER_FIELDS = [
  "invoice_number", "invoice_date", "grand_total", "vendor_name", "po_number"
];

function blankInvoiceRow(id = 1) {
  return {
    id,
    vendor_name: "",
    vendor_address: "",
    vendor_country: "",
    vendor_id: "",
    company_code: "",
    business_unit: "",
    invoice_number: "",
    invoice_date: "",
    due_date: "",
    posting_date: "",
    buyer_name: "",
    po_number: "",
    lookup_po: "",
    grn: "",
    grn_total: "",
    invoice_type: "",
    reference_no: "",
    project_context: "",
    description: "",
    quantity: "",
    unit_price: "",
    line_amount: "",
    currency: "",
    vat_amount: "",
    grand_total: "",
    bank_details: "",
    payment_terms: "",
    notes: "",
    page: 1
  };
}

let viewerPdfDoc = null;
let viewerObjectUrl = null;
let viewerKind = null; // pdf | image | text
let viewerPage = 1;
let viewerPageCount = 0;
let viewerScale = 1.15;
let viewerRotation = 0;
let viewerRenderToken = 0;
let suppressVerifyFormSync = false;
let currentPreviewFileName = "";

const viewerEmpty = document.getElementById("viewer-empty");
const viewerCanvasWrap = document.getElementById("viewer-canvas-wrap");
const viewerCanvas = document.getElementById("viewer-canvas");
const viewerImage = document.getElementById("viewer-image");
const viewerText = document.getElementById("viewer-text");
const viewerPageLabel = document.getElementById("viewer-page-label");
const viewerZoomLabel = document.getElementById("viewer-zoom-label");
const viewerStage = document.getElementById("viewer-stage");
const thumbList = document.getElementById("thumb-list");
const errorCountEl = document.getElementById("error-count");
const errorsPill = document.getElementById("errors-pill");
const extractionMetricsWrap = document.getElementById("extraction-metrics-wrap");
const ocrConfidenceWrap = document.getElementById("ocr-confidence-wrap");
const ocrConfidenceRing = document.getElementById("ocr-confidence-ring");
const ocrConfidenceValue = document.getElementById("ocr-confidence-value");
const ocrConfidenceBreakdown = document.getElementById("ocr-confidence-breakdown");
const modelAccuracyWrap = document.getElementById("model-accuracy-wrap");
const modelAccuracyRing = document.getElementById("model-accuracy-ring");
const modelAccuracyValue = document.getElementById("model-accuracy-value");
const modelAccuracyBreakdown = document.getElementById("model-accuracy-breakdown");

function applyImageViewerTransform() {
  if (!viewerImage) return;
  viewerImage.style.transform = `rotate(${viewerRotation}deg) scale(${viewerScale})`;
  viewerImage.style.transformOrigin = "center center";
}

async function fitViewerToStage() {
  if (!viewerStage) return;
  const pad = 32;
  const availableW = Math.max(160, viewerStage.clientWidth - pad);
  const availableH = Math.max(160, viewerStage.clientHeight - pad);

  if (viewerKind === "pdf" && viewerPdfDoc) {
    const page = await viewerPdfDoc.getPage(viewerPage);
    const base = page.getViewport({ scale: 1, rotation: viewerRotation });
    viewerScale = Math.min(availableW / base.width, availableH / base.height, 3);
  } else if (viewerKind === "image" && viewerImage && viewerImage.naturalWidth) {
    const swapped = viewerRotation % 180 !== 0;
    const w = swapped ? viewerImage.naturalHeight : viewerImage.naturalWidth;
    const h = swapped ? viewerImage.naturalWidth : viewerImage.naturalHeight;
    viewerScale = Math.min(availableW / w, availableH / h, 3);
  }
  updateViewerChrome();
}

async function showViewerPage(pageNum) {
  if (pageNum) viewerPage = pageNum;
  if (viewerKind === "pdf") {
    await fitViewerToStage();
    await renderViewerPage();
  } else if (viewerKind === "image") {
    await fitViewerToStage();
    applyImageViewerTransform();
  }
  highlightActiveThumb();
  updateThumbDocMeta(currentPreviewFileName, viewerPageCount);
}

function setViewerUploadMode(showUploadUi) {
  if (viewerEmpty) viewerEmpty.hidden = !showUploadUi;
  if (viewerPageRange) viewerPageRange.hidden = !showUploadUi;
  if (viewerCanvasWrap) viewerCanvasWrap.hidden = showUploadUi;
}

async function loadDocumentPreview(file) {
  const extension = file.name.split(".").pop().toLowerCase();
  revokeViewerObjectUrl();
  viewerPdfDoc = null;
  viewerKind = null;
  viewerPage = 1;
  viewerPageCount = 0;
  viewerRotation = 0;
  viewerScale = 1;
  viewerRenderToken += 1;

  updateThumbDocMeta(file.name, 0);
  currentPreviewFileName = file.name;

  setViewerUploadMode(false);
  if (viewerCanvas) viewerCanvas.hidden = true;
  if (viewerImage) {
    viewerImage.hidden = true;
    viewerImage.removeAttribute("src");
  }
  if (viewerText) {
    viewerText.hidden = true;
    viewerText.textContent = "";
  }

  if (extension === "pdf") {
    viewerKind = "pdf";
    const buffer = await file.arrayBuffer();
    const pdfData = new Uint8Array(buffer.slice(0));
    viewerPdfDoc = await pdfjsLib.getDocument({ data: pdfData }).promise;
    viewerPageCount = viewerPdfDoc.numPages;
    updateThumbDocMeta(file.name, viewerPageCount);
    setViewerControlsEnabled(true);
    await showViewerPage(1);
    await buildPdfThumbnails();
  } else if (extension === "jpg" || extension === "jpeg" || extension === "png") {
    viewerKind = "image";
    viewerObjectUrl = URL.createObjectURL(file);
    viewerPageCount = 1;
    updateThumbDocMeta(file.name, 1);
    if (viewerImage) {
      viewerImage.hidden = false;
      viewerImage.onload = async () => {
        await fitViewerToStage();
        applyImageViewerTransform();
      };
      viewerImage.src = viewerObjectUrl;
    }
    setViewerControlsEnabled(true);
    updateViewerChrome();
    renderImageThumb();
  } else if (extension === "txt") {
    viewerKind = "text";
    const text = await file.text();
    viewerPageCount = 1;
    updateThumbDocMeta(file.name, 1);
    if (viewerText) {
      viewerText.hidden = false;
      viewerText.textContent = text.slice(0, 120000);
    }
    setViewerControlsEnabled(false);
    updateViewerChrome();
    if (thumbList) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "thumb-item active";
      btn.dataset.page = "1";
      btn.innerHTML = `
        <div class="thumb-frame thumb-frame-text"><pre>${escapeHTML(text.slice(0, 400))}</pre></div>
        <span class="thumb-num">1</span>`;
      btn.addEventListener("click", () => {
        if (viewerText) viewerText.scrollIntoView({ block: "center", behavior: "smooth" });
        highlightActiveThumb();
      });
      thumbList.innerHTML = "";
      thumbList.appendChild(btn);
    }
  } else {
    setViewerUploadMode(true);
    setViewerControlsEnabled(false);
    updateThumbDocMeta("", 0);
    if (thumbList) thumbList.innerHTML = `<div class="thumb-empty">No preview</div>`;
    currentPreviewFileName = "";
  }

  updateExtractionQualityMetrics();
}

function isBlankOrNA(val) {
  const s = String(val == null ? "" : val).trim();
  return !s || s.toUpperCase() === "NA";
}

function displayFieldValue(val) {
  if (val == null) return "";
  const s = String(val);
  return s.toUpperCase() === "NA" ? "" : s;
}

function syncVerifyFormFromRegistry() {
  const scrollRoot = document.getElementById("verify-form-scroll");
  if (!scrollRoot) return;

  const active = document.activeElement;
  if (active && scrollRoot.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
    updateErrorIndicators();
    return;
  }

  const source = invoicesRegistry[0] || null;
  suppressVerifyFormSync = true;
  HEADER_FIELD_COLS.forEach(col => {
    const el = document.getElementById(`vf-${col}`);
    if (!el) return;
    el.value = source ? displayFieldValue(source[col]) : "";
  });
  suppressVerifyFormSync = false;
  updateErrorIndicators();
}

function applyHeaderFieldToRegistry(col, value) {
  const cleaned = value.trim();
  if (!invoicesRegistry.length) {
    const blank = blankInvoiceRow(1);
    blank[col] = cleaned;
    invoicesRegistry = [blank];
    renderGrid();
    return;
  }

  invoicesRegistry.forEach(row => {
    row[col] = cleaned;
  });
  updateErrorIndicators();
  updateDashboardMetrics();
  updateVerifyMeta();
}

function applyQualityTier(wrap, value) {
  if (!wrap) return;
  wrap.classList.remove("score-high", "score-mid", "score-low");
  if (value == null) return;
  wrap.classList.add(value >= 85 ? "score-high" : value >= 55 ? "score-mid" : "score-low");
}

function setQualityMetric(wrap, ring, valueEl, breakdownEl, value, breakdown, title) {
  if (valueEl) valueEl.textContent = value == null ? "—" : `${value}%`;
  if (ring) ring.style.setProperty("--score-pct", String(value == null ? 0 : value));
  if (breakdownEl) breakdownEl.textContent = breakdown;
  applyQualityTier(wrap, value);
  if (wrap && title) wrap.title = title;
}

function appendExtractionQualityMessage() {
  if (extractionQualityMetrics.ocrConfidence == null && extractionQualityMetrics.modelAccuracy == null) {
    computeDocumentQualityFallback();
  }
  updateExtractionQualityMetrics();
  const metrics = extractionQualityMetrics;
  if (metrics.ocrConfidence == null && metrics.modelAccuracy == null) return;
  const pageLabel = metrics.pagesProcessed
    ? ` (${metrics.pagesProcessed} page${metrics.pagesProcessed === 1 ? "" : "s"})`
    : "";
  appendChatSystemMessage(
    `📊 **OCR confidence: ${metrics.ocrConfidence ?? "—"}%** · **Model accuracy: ${metrics.modelAccuracy ?? "—"}%**${pageLabel}.`
  );
}

function updateExtractionQualityMetrics() {
  const hasDocument = Boolean(currentPreviewFileName);
  const metrics = extractionQualityMetrics;
  const hasMetrics = metrics.ocrConfidence != null || metrics.modelAccuracy != null;

  if (!hasDocument || !hasMetrics) {
    setQualityMetric(
      ocrConfidenceWrap,
      ocrConfidenceRing,
      ocrConfidenceValue,
      ocrConfidenceBreakdown,
      null,
      hasDocument ? "Awaiting extraction" : "Upload a document",
      "OCR confidence — how clearly the scan or text layer could be read"
    );
    setQualityMetric(
      modelAccuracyWrap,
      modelAccuracyRing,
      modelAccuracyValue,
      modelAccuracyBreakdown,
      null,
      hasDocument ? "Awaiting extraction" : "Upload a document",
      "Model accuracy — confidence that extracted values match the document"
    );
    if (extractionMetricsWrap) {
      extractionMetricsWrap.title = "Quality metrics appear after extraction completes";
    }
    return;
  }

  const pageLabel = metrics.pagesProcessed
    ? `${metrics.pagesProcessed} page${metrics.pagesProcessed === 1 ? "" : "s"} averaged`
    : "Document-level estimate";

  setQualityMetric(
    ocrConfidenceWrap,
    ocrConfidenceRing,
    ocrConfidenceValue,
    ocrConfidenceBreakdown,
    metrics.ocrConfidence,
    pageLabel,
    `OCR confidence: ${metrics.ocrConfidence}% — scan legibility and read quality`
  );
  setQualityMetric(
    modelAccuracyWrap,
    modelAccuracyRing,
    modelAccuracyValue,
    modelAccuracyBreakdown,
    metrics.modelAccuracy,
    pageLabel,
    `Model accuracy: ${metrics.modelAccuracy}% — confidence extracted values match the source`
  );
  if (extractionMetricsWrap) {
    extractionMetricsWrap.title =
      `OCR confidence ${metrics.ocrConfidence}% · Model accuracy ${metrics.modelAccuracy}%`;
  }
}

function updateErrorIndicators() {
  let errors = 0;
  HEADER_FIELD_COLS.forEach(col => {
    const field = document.querySelector(`.verify-field[data-field="${col}"]`);
    const el = document.getElementById(`vf-${col}`);
    if (!field || !el) return;
    const missing = REQUIRED_HEADER_FIELDS.includes(col) && isBlankOrNA(el.value);
    field.classList.toggle("has-error", missing);
    field.classList.toggle("is-ok", !missing && !isBlankOrNA(el.value) && REQUIRED_HEADER_FIELDS.includes(col));
    if (missing) errors += 1;
  });

  invoicesRegistry.forEach(row => {
    if (isBlankOrNA(row.description)) errors += 1;
    if (isBlankOrNA(row.line_amount) && isBlankOrNA(row.grand_total)) errors += 1;
  });

  if (errorCountEl) errorCountEl.textContent = String(errors);
  if (errorsPill) errorsPill.classList.toggle("has-errors", errors > 0);
  updateVerifyMeta();
}

function updateVerifyMeta() {
  const source = invoicesRegistry[0] || null;
  const poBadge = document.getElementById("po-count-badge");
  if (poBadge) {
    const hasPo = source && !isBlankOrNA(source.po_number);
    poBadge.textContent = hasPo ? "1" : "0";
  }

  const dims = document.getElementById("line-items-dims");
  if (dims) {
    dims.textContent = `${invoicesRegistry.length} × 7`;
  }

  const vendorChip = document.getElementById("vendor-verify-chip");
  if (vendorChip) {
    const show = source && !isBlankOrNA(source.vendor_name);
    vendorChip.hidden = !show;
  }

  const lookupChip = document.getElementById("lookup-po-chip");
  if (lookupChip) {
    const show = source && !isBlankOrNA(source.lookup_po || source.po_number);
    lookupChip.hidden = !show;
  }
}

function initVerifyForm() {
  const form = document.getElementById("verify-form");
  const tail = document.querySelector(".verify-form-tail");
  const bindFields = (root) => {
    if (!root) return;
    root.querySelectorAll("[data-col]").forEach(el => {
      const commit = () => {
        if (suppressVerifyFormSync) return;
        const col = el.getAttribute("data-col");
        if (!col) return;
        applyHeaderFieldToRegistry(col, el.value);
      };
      el.addEventListener("change", commit);
      el.addEventListener("blur", () => {
        commit();
        updateErrorIndicators();
      });
      el.addEventListener("input", () => {
        if (suppressVerifyFormSync) return;
        updateErrorIndicators();
      });
    });
  };
  bindFields(form);
  bindFields(tail);

  if (errorsPill) {
    errorsPill.addEventListener("click", () => {
      const firstError = document.querySelector(".verify-field.has-error .verify-input, .verify-field.has-error textarea");
      if (firstError) {
        firstError.focus();
        firstError.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    });
  }

  const addPoBtn = document.getElementById("btn-add-po-item");
  if (addPoBtn) {
    addPoBtn.addEventListener("click", () => {
      const poInput = document.getElementById("vf-po_number");
      if (poInput) {
        poInput.focus();
        poInput.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    });
  }

  const approved = document.getElementById("vf-decision-approved");
  const reject = document.getElementById("vf-decision-reject");
  if (approved && reject) {
    approved.addEventListener("change", () => {
      if (approved.checked) reject.checked = false;
    });
    reject.addEventListener("change", () => {
      if (reject.checked) approved.checked = false;
    });
  }

  updateVerifyMeta();
  updateExtractionQualityMetrics();
}

function revokeViewerObjectUrl() {
  if (viewerObjectUrl) {
    URL.revokeObjectURL(viewerObjectUrl);
    viewerObjectUrl = null;
  }
}

function setViewerControlsEnabled(enabled) {
  ["viewer-prev-page", "viewer-next-page", "viewer-zoom-in", "viewer-zoom-out", "viewer-fit-width", "viewer-rotate"]
    .forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = !enabled;
    });
}

function updateViewerChrome() {
  if (viewerPageLabel) {
    viewerPageLabel.textContent = viewerPageCount
      ? `${viewerPage} of ${viewerPageCount}`
      : "—";
  }
  if (viewerZoomLabel) {
    viewerZoomLabel.textContent = `${Math.round(viewerScale * 100)}%`;
  }
  const prev = document.getElementById("viewer-prev-page");
  const next = document.getElementById("viewer-next-page");
  if (prev) prev.disabled = viewerPage <= 1;
  if (next) next.disabled = viewerPage >= viewerPageCount;
}

function updateThumbDocMeta(fileName, pageCount) {
  const nameEl = document.getElementById("thumb-doc-name");
  const pagesEl = document.getElementById("thumb-doc-pages");
  const docsCount = document.getElementById("thumb-docs-count");
  const pagesCount = document.getElementById("thumb-pages-count");

  if (nameEl) {
    const label = fileName || "No document";
    nameEl.textContent = label;
    nameEl.title = label;
  }
  if (pagesEl) {
    pagesEl.textContent = pageCount > 0 ? `Page ${viewerPage} of ${pageCount}` : "—";
  }
  if (docsCount) docsCount.textContent = fileName ? "1" : "0";
  if (pagesCount) pagesCount.textContent = String(pageCount || 0);
}

async function renderViewerPage() {
  if (!viewerPdfDoc || !viewerCanvas) return;
  const token = ++viewerRenderToken;
  const page = await viewerPdfDoc.getPage(viewerPage);
  if (token !== viewerRenderToken) return;

  const viewport = page.getViewport({ scale: viewerScale, rotation: viewerRotation });
  const ctx = viewerCanvas.getContext("2d");
  viewerCanvas.height = viewport.height;
  viewerCanvas.width = viewport.width;
  viewerCanvas.hidden = false;
  if (viewerImage) viewerImage.hidden = true;
  if (viewerText) viewerText.hidden = true;

  await page.render({ canvasContext: ctx, viewport }).promise;
  updateViewerChrome();
  highlightActiveThumb();
  updateThumbDocMeta(currentPreviewFileName, viewerPageCount);
}

async function buildPdfThumbnails() {
  if (!thumbList || !viewerPdfDoc) return;
  thumbList.innerHTML = "";

  const targetWidth = 220; // crisp preview inside ~118px CSS width (retina)
  const maxThumbs = Math.min(viewerPageCount, 60);

  for (let i = 1; i <= maxThumbs; i++) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "thumb-item" + (i === viewerPage ? " active" : "");
    btn.dataset.page = String(i);
    btn.title = `Page ${i}`;
    btn.innerHTML = `<div class="thumb-frame"><canvas></canvas></div><span class="thumb-num">${i}</span>`;
    btn.addEventListener("click", () => showViewerPage(i));
    thumbList.appendChild(btn);

    try {
      const page = await viewerPdfDoc.getPage(i);
      const unscaled = page.getViewport({ scale: 1 });
      const scale = targetWidth / unscaled.width;
      const viewport = page.getViewport({ scale });
      const canvas = btn.querySelector("canvas");
      const ctx = canvas.getContext("2d");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
    } catch (e) {
      console.warn("Thumb render failed for page", i, e);
      const frame = btn.querySelector(".thumb-frame");
      if (frame) frame.innerHTML = `<div class="thumb-empty" style="padding:1.5rem 0.4rem">Page ${i}</div>`;
    }
  }

  if (viewerPageCount > maxThumbs) {
    const more = document.createElement("div");
    more.className = "thumb-empty";
    more.textContent = `+${viewerPageCount - maxThumbs} more pages`;
    thumbList.appendChild(more);
  }
}

function renderImageThumb() {
  if (!thumbList || !viewerObjectUrl) return;
  thumbList.innerHTML = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "thumb-item active";
  btn.dataset.page = "1";
  btn.innerHTML = `<div class="thumb-frame"><img src="${viewerObjectUrl}" alt="Page 1"></div><span class="thumb-num">1</span>`;
  btn.addEventListener("click", () => showViewerPage(1));
  thumbList.appendChild(btn);
}

function highlightActiveThumb() {
  if (!thumbList) return;
  thumbList.querySelectorAll(".thumb-item").forEach(el => {
    const isActive = Number(el.dataset.page) === viewerPage;
    el.classList.toggle("active", isActive);
    if (isActive) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  });
}

function initDocumentViewerControls() {
  const prev = document.getElementById("viewer-prev-page");
  const next = document.getElementById("viewer-next-page");
  const zoomIn = document.getElementById("viewer-zoom-in");
  const zoomOut = document.getElementById("viewer-zoom-out");
  const fit = document.getElementById("viewer-fit-width");
  const rotate = document.getElementById("viewer-rotate");

  if (prev) {
    prev.addEventListener("click", () => {
      if (viewerPage <= 1) return;
      showViewerPage(viewerPage - 1);
    });
  }
  if (next) {
    next.addEventListener("click", () => {
      if (viewerPage >= viewerPageCount) return;
      showViewerPage(viewerPage + 1);
    });
  }
  if (zoomIn) {
    zoomIn.addEventListener("click", () => {
      viewerScale = Math.min(3, viewerScale + 0.15);
      if (viewerKind === "pdf") renderViewerPage();
      else if (viewerKind === "image") applyImageViewerTransform();
      updateViewerChrome();
    });
  }
  if (zoomOut) {
    zoomOut.addEventListener("click", () => {
      viewerScale = Math.max(0.4, viewerScale - 0.15);
      if (viewerKind === "pdf") renderViewerPage();
      else if (viewerKind === "image") applyImageViewerTransform();
      updateViewerChrome();
    });
  }
  if (fit) {
    fit.addEventListener("click", async () => {
      await fitViewerToStage();
      if (viewerKind === "pdf") await renderViewerPage();
      else if (viewerKind === "image") applyImageViewerTransform();
    });
  }
  if (rotate) {
    rotate.addEventListener("click", async () => {
      viewerRotation = (viewerRotation + 90) % 360;
      if (viewerKind === "pdf") {
        await fitViewerToStage();
        await renderViewerPage();
      } else if (viewerKind === "image") {
        await fitViewerToStage();
        applyImageViewerTransform();
      }
    });
  }

  if (thumbList && !thumbList.querySelector(".thumb-item")) {
    thumbList.innerHTML = `<div class="thumb-empty">Upload an invoice to preview pages</div>`;
  }
  setViewerControlsEnabled(false);
  setViewerUploadMode(true);
  updateViewerChrome();
  updateThumbDocMeta("", 0);
}

function openDrawer(drawerId, backdropId) {
  const drawer = document.getElementById(drawerId);
  const backdrop = document.getElementById(backdropId);
  if (drawer) {
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
  }
  if (backdrop) backdrop.hidden = false;
}

function closeDrawer(drawerId, backdropId) {
  const drawer = document.getElementById(drawerId);
  const backdrop = document.getElementById(backdropId);
  if (drawer) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }
  if (backdrop) backdrop.hidden = true;
}

function initDrawers() {
  const openSettings = document.getElementById("btn-open-settings");
  const closeSettings = document.getElementById("btn-close-settings");
  const settingsBackdrop = document.getElementById("settings-backdrop");
  const openChat = document.getElementById("btn-open-chat");
  const closeChat = document.getElementById("btn-close-chat");
  const chatBackdrop = document.getElementById("chat-backdrop");

  if (openSettings) openSettings.addEventListener("click", () => openDrawer("settings-drawer", "settings-backdrop"));
  if (closeSettings) closeSettings.addEventListener("click", () => closeDrawer("settings-drawer", "settings-backdrop"));
  if (settingsBackdrop) settingsBackdrop.addEventListener("click", () => closeDrawer("settings-drawer", "settings-backdrop"));

  if (openChat) openChat.addEventListener("click", () => openDrawer("chat-drawer", "chat-backdrop"));
  if (closeChat) closeChat.addEventListener("click", () => closeDrawer("chat-drawer", "chat-backdrop"));
  if (chatBackdrop) chatBackdrop.addEventListener("click", () => closeDrawer("chat-drawer", "chat-backdrop"));

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeDrawer("settings-drawer", "settings-backdrop");
      closeDrawer("chat-drawer", "chat-backdrop");
    }
  });
}

/* -------------------------------------------------------------
 * 6. Application Bootstrapper
 * ------------------------------------------------------------- */

function initApp() {
  resetExtractionUi();
  loadBogelHints();
  initFileUpload();
  initDocumentContext();
  initVerifyForm();
  initDocumentViewerControls();
  initDrawers();
  if (parseStrategySelect) {
    parseStrategySelect.value = parseStrategy;
  }
  renderGrid();

  if (engineModeSelect) {
    if (engineMode !== "ollama" && engineMode !== "gemini") engineMode = "gemini";
    engineModeSelect.value = engineMode;
    if (engineMode === "ollama") {
      ollamaSettingsGroup.style.display = "block";
      if (geminiSettingsGroup) geminiSettingsGroup.style.display = "none";
      syncOllama();
    } else {
      ollamaSettingsGroup.style.display = "none";
      if (geminiSettingsGroup) geminiSettingsGroup.style.display = "block";
      syncGemini();
    }
  }

  // Surface API availability in the header status label
  checkPythonApiHealth().then(ok => {
    const label = document.querySelector(".status-label");
    if (!label) return;
    if (ok) {
      label.textContent = "Python API Ready";
    } else {
      label.textContent = "Browser Engine Ready";
    }
  });
}

initApp();
