const messagesEl = document.querySelector("#messages");
const formEl = document.querySelector("#chatForm");
const inputEl = document.querySelector("#messageInput");
const statusEl = document.querySelector("#status");
const debugEl = document.querySelector("#debugContent");
const debugToggleEl = document.querySelector("#debugToggle");
const reloadBtn = document.querySelector("#reloadBtn");
const clearBtn = document.querySelector("#clearBtn");
const sendBtn = document.querySelector("#sendBtn");

const SCENE = document.body.dataset.scene === "interaction" ? "interaction" : "chat";
const HISTORY_KEY = SCENE === "interaction" ? "xia-interaction-history" : "xia-chat-history";
const SHARED_MEMORY_KEY = "xia-shared-memory";
const IS_INTERACTION = SCENE === "interaction";

let history = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
let proactiveTimer = null;
let proactiveInFlight = false;

const PROACTIVE_FIRST_DELAY_MS = 90 * 1000;
const PROACTIVE_INTERVAL_MS = 10 * 60 * 1000;
const PROACTIVE_AFTER_USER_DELAY_MS = 10 * 60 * 1000;
const PROACTIVE_MIN_IDLE_MS = 8 * 60 * 1000;
const PROACTIVE_OPEN_THREAD_DELAY_MS = 5 * 60 * 1000;
const ASSISTANT_MIN_THINK_MS = 1100;
const ASSISTANT_MAX_THINK_MS = 4200;
const ASSISTANT_MIN_GAP_MS = 900;
const ASSISTANT_MAX_GAP_MS = 3200;

function nowIso() {
  return new Date().toISOString();
}

function saveHistory() {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-60)));
}

function sharedMemory() {
  return JSON.parse(localStorage.getItem(SHARED_MEMORY_KEY) || "[]");
}

function saveSharedMemory(memory) {
  localStorage.setItem(SHARED_MEMORY_KEY, JSON.stringify(memory.slice(-30)));
}

function shouldRemember(message) {
  const text = String(message || "").trim();
  if (text.length < 3) return false;
  return !/^(嗯+|哦+|好+|行+|可以|哈哈+|……|\.\.\.)[。！？!?…]*$/.test(text);
}

function parseInteractionInput(message) {
  const raw = String(message || "");
  const actions = [];
  const actionPattern = /[（(]([^（）()]*)[）)]/gu;
  let match = actionPattern.exec(raw);
  while (match) {
    const action = match[1].trim();
    if (action) actions.push(action);
    match = actionPattern.exec(raw);
  }
  const speech = raw
    .replace(actionPattern, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { actions, speech, raw: raw.trim() };
}

function memoryContentFor(message) {
  if (!IS_INTERACTION) return `用户说：${String(message || "").trim()}`;
  const parsed = parseInteractionInput(message);
  const parts = [];
  if (parsed.actions.length) parts.push(`用户行动：${parsed.actions.join("；")}`);
  if (parsed.speech) parts.push(`用户说：${parsed.speech}`);
  return parts.join("；") || `用户说：${parsed.raw}`;
}

function rememberUserMessage(message) {
  if (!shouldRemember(message)) return;
  const memory = sharedMemory();
  const content = memoryContentFor(message);
  const last = memory.at(-1);
  if (last?.content === content && last?.scene === SCENE) return;
  memory.push({ scene: SCENE, content, createdAt: nowIso() });
  saveSharedMemory(memory);
}

function lastMessage() {
  return history.at(-1) || null;
}

function messageTime(item) {
  const time = item?.createdAt ? new Date(item.createdAt).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}

function idleMs() {
  const last = lastMessage();
  const time = messageTime(last);
  return time ? Date.now() - time : Infinity;
}

function looksOpenEnded(item) {
  if (!item?.content) return false;
  const text = String(item.content).trim();
  if (item.role === "user") return true;
  return /[？?…]$/.test(text) || /(吗|么|呢|吧|告诉我|发我|说说|讲给我听)[。！？?？…]*$/.test(text);
}

function nextProactiveDelay(defaultDelay = PROACTIVE_INTERVAL_MS) {
  const last = lastMessage();
  if (!last) return defaultDelay;
  const idle = idleMs();
  const minIdle = looksOpenEnded(last)
    ? PROACTIVE_MIN_IDLE_MS + PROACTIVE_OPEN_THREAD_DELAY_MS
    : PROACTIVE_MIN_IDLE_MS;
  return Math.max(defaultDelay, minIdle - idle, 30 * 1000);
}

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatMessageTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function renderMessages() {
  messagesEl.innerHTML = "";
  if (!history.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = IS_INTERACTION
      ? "互动页是游戏里的家中对话。微信和互动的聊天记录分开，但会共享同一份记忆。"
      : "给哥哥发句话吧。";
    messagesEl.appendChild(empty);
    return;
  }
  for (const item of history) {
    const row = document.createElement("div");
    row.className = `message-row ${item.role}`;
    if (item.role === "assistant") {
      const avatar = document.createElement("img");
      avatar.className = "avatar";
      avatar.src = "./avatar.png";
      avatar.alt = "哥哥";
      row.appendChild(avatar);
    }
    const node = document.createElement("div");
    node.className = `message ${item.role}`;
    const content = document.createElement("div");
    content.className = "message-content";
    content.textContent = item.content;
    node.appendChild(content);
    const time = formatMessageTime(item.createdAt);
    if (time) {
      const timeNode = document.createElement("div");
      timeNode.className = "message-time";
      timeNode.textContent = time;
      node.appendChild(timeNode);
    }
    row.appendChild(node);
    if (item.role === "user") {
      const avatar = document.createElement("div");
      avatar.className = "avatar user-avatar";
      avatar.textContent = "我";
      row.appendChild(avatar);
    }
    messagesEl.appendChild(row);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function compact(text, limit = 220) {
  const value = String(text || "");
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}

function renderHit(item, type) {
  const meta = [];
  if (item.score !== undefined) meta.push(`score ${item.score}`);
  if (item.minor_category) meta.push(item.minor_category);
  if (item.section) meta.push(item.section);
  if (item.trigger_phrase) meta.push(item.trigger_phrase);
  if (item.choice) meta.push(`选择:${item.choice}`);
  if (item.title) meta.push(item.title);
  if (item.type && type !== "dialogues") meta.push(item.type);
  const text = item.text || item.content || "";
  return `
    <div class="hit">
      <div class="hit-meta">${escapeHtml(meta.join(" · "))}</div>
      <div class="hit-text">${escapeHtml(compact(text))}</div>
    </div>
  `;
}

function splitAssistantReply(reply) {
  const normalized = String(reply || "")
    .replaceAll("\\n", "\n")
    .replace(/\\+/g, "\n");

  return normalized
    .split(/\n+/)
    .flatMap((part) => splitParagraph(part))
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitParagraph(text) {
  const value = String(text || "").trim();
  if (!value) return [];
  const sentences = value.match(/[^。！？!?]+[。！？!?]+|[^。！？!?]+$/g);
  if (!sentences || sentences.length <= 1) {
    return splitLongClause(value);
  }
  return sentences.flatMap((sentence) => splitLongClause(sentence.trim()));
}

function splitLongClause(text) {
  const value = String(text || "").trim();
  if (value.length <= 42) return [value];
  const commaParts = value.split(/(?<=[，,；;])\s*/).filter(Boolean);
  const chunks = [];
  let current = "";
  for (const part of commaParts) {
    if (!current || (current + part).length <= 36) {
      current += part;
    } else {
      chunks.push(current);
      current = part;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [value];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function jitter(ms, ratio = 0.18) {
  const spread = ms * ratio;
  return Math.round(ms + (Math.random() * 2 - 1) * spread);
}

function typingDelayFor(text, { first = false } = {}) {
  const length = [...String(text || "")].length;
  const base = first ? ASSISTANT_MIN_THINK_MS : ASSISTANT_MIN_GAP_MS;
  const perChar = first ? 42 : 30;
  const max = first ? ASSISTANT_MAX_THINK_MS : ASSISTANT_MAX_GAP_MS;
  return jitter(clamp(base + length * perChar, base, max));
}

async function commitAssistantReply(reply, pending = null) {
  const replyParts = splitAssistantReply(reply);
  if (pending) {
    const firstPart = replyParts.shift() || reply;
    await sleep(typingDelayFor(firstPart, { first: true }));
    pending.content = firstPart;
    pending.createdAt ||= nowIso();
    renderMessages();
  }
  for (const part of replyParts) {
    await sleep(typingDelayFor(part));
    history.push({ role: "assistant", content: part, createdAt: nowIso() });
    saveHistory();
    renderMessages();
  }
}

function renderDebug(data) {
  if (!debugToggleEl.checked) {
    debugEl.innerHTML = "";
    return;
  }
  if (!data) {
    debugEl.innerHTML = '<div class="status">还没有检索结果。</div>';
    return;
  }
  const retrieved = data.retrieved || {};
  const inferred = data.inferredMode ? `<div class="hit-meta">自动判断：${escapeHtml(data.inferredMode)}</div>` : "";
  debugEl.innerHTML = `
    ${inferred}
    <details class="debug-section" open>
      <summary>台词样本 ${retrieved.dialogues?.length || 0}</summary>
      <div class="debug-list">${(retrieved.dialogues || []).map((x) => renderHit(x, "dialogues")).join("") || '<div class="hit-meta">无命中</div>'}</div>
    </details>
    <details class="debug-section" open>
      <summary>世界观/故事线 ${retrieved.lore?.length || 0}</summary>
      <div class="debug-list">${(retrieved.lore || []).map((x) => renderHit(x, "lore")).join("") || '<div class="hit-meta">无命中</div>'}</div>
    </details>
    <details class="debug-section">
      <summary>风格样本 ${retrieved.style?.length || 0}</summary>
      <div class="debug-list">${(retrieved.style || []).map((x) => renderHit(x, "style")).join("") || '<div class="hit-meta">无命中</div>'}</div>
    </details>
    <details class="debug-section">
      <summary>Prompt</summary>
      <div class="debug-list">
        <div class="hit">
          <div class="hit-meta">system chars ${data.promptPreview?.systemChars ?? 0}</div>
          <div class="hit-text">${escapeHtml(compact(data.promptPreview?.user || "", 1200))}</div>
        </div>
      </div>
    </details>
  `;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    throw new Error(body.error || response.statusText);
  }
  return body;
}

async function loadStatus() {
  try {
    await api("/api/status");
    const sceneLabel = IS_INTERACTION ? "家中" : "微信";
    statusEl.textContent = `${sceneLabel} · 共享记忆 ${sharedMemory().length} 条`;
  } catch (err) {
    statusEl.innerHTML = `<span class="warning">${escapeHtml(err.message)}</span>`;
  }
}

async function sendMessage(message) {
  const contextBeforeMessage = history.slice(-12);
  history.push({ role: "user", content: message, createdAt: nowIso() });
  rememberUserMessage(message);
  saveHistory();
  renderMessages();
  if (!IS_INTERACTION) scheduleProactive(PROACTIVE_AFTER_USER_DELAY_MS);

  sendBtn.disabled = true;
  inputEl.disabled = true;
  const pending = { role: "assistant", content: "……", createdAt: nowIso() };
  history.push(pending);
  renderMessages();

  try {
    const payload = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        message,
        mode: "auto",
        scene: SCENE,
        history: contextBeforeMessage,
        sharedMemory: sharedMemory(),
      }),
    });
    await commitAssistantReply(payload.reply, pending);
    if (!payload.usedModel) {
      pending.content += "\n\n（当前没有可用模型 Key，接入模型后才能正常回复。）";
    }
    renderDebug(payload);
    loadStatus();
  } catch (err) {
    pending.role = "system";
    pending.content = `出错了：${err.message}`;
  } finally {
    saveHistory();
    renderMessages();
    sendBtn.disabled = false;
    inputEl.disabled = false;
    inputEl.focus();
  }
}

function scheduleProactive(delay = PROACTIVE_INTERVAL_MS) {
  if (IS_INTERACTION) return;
  if (proactiveTimer) clearTimeout(proactiveTimer);
  const safeDelay = nextProactiveDelay(delay);
  proactiveTimer = setTimeout(() => {
    sendProactiveMessage();
  }, safeDelay);
}

async function sendProactiveMessage() {
  if (proactiveInFlight || document.hidden) {
    scheduleProactive(PROACTIVE_INTERVAL_MS);
    return;
  }
  if (idleMs() < PROACTIVE_MIN_IDLE_MS || looksOpenEnded(lastMessage())) {
    scheduleProactive(PROACTIVE_INTERVAL_MS);
    return;
  }
  proactiveInFlight = true;
  try {
    const payload = await api("/api/proactive", {
      method: "POST",
      body: JSON.stringify({
        history: history.slice(-12),
        sharedMemory: sharedMemory(),
      }),
    });
    await commitAssistantReply(payload.reply);
    renderDebug(payload);
  } catch (err) {
    console.warn("proactive message failed", err);
  } finally {
    proactiveInFlight = false;
    saveHistory();
    scheduleProactive(PROACTIVE_INTERVAL_MS);
  }
}

formEl.addEventListener("submit", (event) => {
  event.preventDefault();
  const message = inputEl.value.trim();
  if (!message) return;
  inputEl.value = "";
  sendMessage(message);
});

inputEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    formEl.requestSubmit();
  }
});

reloadBtn.addEventListener("click", async () => {
  reloadBtn.disabled = true;
  try {
    await api("/api/reload", { method: "POST", body: "{}" });
    const sceneLabel = IS_INTERACTION ? "家中" : "微信";
    statusEl.textContent = `${sceneLabel} · 共享记忆 ${sharedMemory().length} 条 · 已重载`;
  } catch (err) {
    statusEl.innerHTML = `<span class="warning">${escapeHtml(err.message)}</span>`;
  } finally {
    reloadBtn.disabled = false;
  }
});

clearBtn.addEventListener("click", () => {
  history = [];
  saveHistory();
  renderMessages();
  renderDebug(null);
  loadStatus();
});

debugToggleEl.addEventListener("change", () => renderDebug(null));

renderMessages();
renderDebug(null);
loadStatus();
if (!IS_INTERACTION) scheduleProactive(PROACTIVE_FIRST_DELAY_MS);
