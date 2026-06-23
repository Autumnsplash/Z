import http from "node:http";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readLocalConfig() {
  const file = path.join(__dirname, "config.local.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.warn(`Could not read config.local.json: ${err.message}`);
    }
    return {};
  }
}

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = process.env.ZHOU_DATA_DIR || path.resolve(__dirname, "..");

function pickEnv(name, fallback = "") {
  const value = process.env[name];
  return value === undefined || value === null ? fallback : value;
}

function getModelSettings() {
  const config = readLocalConfig();
  return {
    provider: String(pickEnv("MODEL_PROVIDER", config.provider || "")).toLowerCase(),
    openaiApiKey: pickEnv("OPENAI_API_KEY", config.openai?.apiKey || ""),
    openaiModel: pickEnv("OPENAI_MODEL", config.openai?.model || "gpt-4.1-mini"),
    deepseekApiKey: pickEnv("DEEPSEEK_API_KEY", config.deepseek?.apiKey || ""),
    deepseekBaseUrl: pickEnv("DEEPSEEK_BASE_URL", config.deepseek?.baseUrl || "https://api.deepseek.com"),
    deepseekModel: pickEnv("DEEPSEEK_MODEL", config.deepseek?.model || "deepseek-v4-flash"),
    ollamaBaseUrl: pickEnv("OLLAMA_BASE_URL", config.ollama?.baseUrl || "http://127.0.0.1:11434"),
    ollamaModel: pickEnv("OLLAMA_MODEL", config.ollama?.model || ""),
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

let dataCache = null;
let dataError = null;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{Script=Han}a-z0-9]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text) {
  const normalized = normalize(text);
  const words = normalized.split(" ").filter(Boolean);
  const chars = [...normalized.replace(/\s+/g, "")].filter((ch) => /[\p{Script=Han}a-z0-9]/u.test(ch));
  const bigrams = [];
  for (let i = 0; i < chars.length - 1; i += 1) bigrams.push(chars[i] + chars[i + 1]);
  return new Set([...words.filter((word) => word.length > 1), ...bigrams]);
}

function parseJsonl(raw, fileName) {
  const rows = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (err) {
      rows.push({
        id: `${fileName}_parse_error_${i + 1}`,
        type: "parse_error",
        text: line,
        error: err.message,
      });
    }
  }
  return rows;
}

async function readMaybe(fileName) {
  const file = path.join(DATA_DIR, fileName);
  try {
    return await readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return "";
    throw err;
  }
}

function dialogueSearchText(row) {
  return [
    row.text,
    row.major_category,
    row.minor_category,
    row.section,
    row.trigger_phrase,
    row.choice,
    row.prompt_text,
    row.companion_activity,
    row.confide_section,
    row.confide_category,
    row.confide_topic,
    row.introduce_target,
    row.trigger_action,
    Array.isArray(row.trigger_aliases) ? row.trigger_aliases.join(" ") : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function loreSearchText(row) {
  return [
    row.title,
    row.content,
    row.type,
    Array.isArray(row.aliases) ? row.aliases.join(" ") : "",
    Array.isArray(row.related_terms) ? row.related_terms.join(" ") : "",
    Array.isArray(row.related_characters) ? row.related_characters.join(" ") : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function indexRows(rows, kind, searchTextFn) {
  return rows.map((row, index) => {
    const searchText = searchTextFn(row);
    return {
      ...row,
      _kind: kind,
      _index: index,
      _searchText: searchText,
      _tokens: tokenize(searchText),
    };
  });
}

async function loadData({ force = false } = {}) {
  if (dataCache && !force) return dataCache;
  dataError = null;
  try {
    const [profile, dialoguesRaw, storylineRaw, loreRaw, styleRaw] = await Promise.all([
      readMaybe("character_profile.md"),
      readMaybe("dialogues.jsonl"),
      readMaybe("world_storyline.jsonl"),
      readMaybe("world_lore.jsonl"),
      readMaybe("style_examples.jsonl"),
    ]);

    const dialogues = indexRows(parseJsonl(dialoguesRaw, "dialogues"), "dialogue", dialogueSearchText);
    const storyline = indexRows(parseJsonl(storylineRaw, "world_storyline"), "storyline", loreSearchText);
    const lore = indexRows(parseJsonl(loreRaw, "world_lore"), "lore", loreSearchText);
    const style = indexRows(parseJsonl(styleRaw, "style_examples"), "style", loreSearchText);

    dataCache = {
      loadedAt: new Date().toISOString(),
      dataDir: DATA_DIR,
      profile,
      dialogues,
      storyline,
      lore,
      style,
      counts: {
        dialogues: dialogues.length,
        storyline: storyline.length,
        lore: lore.length,
        style: style.length,
        profileChars: profile.length,
      },
    };
    return dataCache;
  } catch (err) {
    dataError = err;
    throw err;
  }
}

function modeBoost(row, mode) {
  if (!mode || mode === "auto") return 0;
  if (mode === "voice" && row.minor_category === "传声筒") return 6;
  if (mode === "companion" && row.minor_category === "陪伴") return 6;
  if (mode === "confide" && row.minor_category === "倾诉") return 6;
  if (mode === "touch" && (row.minor_category === "点触互动" || row.minor_category === "轻松一下")) return 6;
  if (mode === "lore" && (row._kind === "lore" || row._kind === "storyline")) return 8;
  return 0;
}

function directMatchBoost(row, query) {
  const text = normalize(query);
  const hay = normalize(row._searchText);
  let score = 0;
  if (text && hay.includes(text)) score += 8;

  const aliases = Array.isArray(row.trigger_aliases) ? row.trigger_aliases : [];
  for (const alias of aliases) {
    const a = normalize(alias);
    if (a && (text.includes(a) || hay.includes(a))) score += 10;
  }

  for (const field of ["trigger_phrase", "confide_topic", "companion_activity", "trigger_action", "title"]) {
    const value = normalize(row[field]);
    if (value && (text.includes(value) || value.includes(text))) score += 8;
  }
  return score;
}

function scoreRow(row, queryTokens, query, mode) {
  let score = modeBoost(row, mode) + directMatchBoost(row, query);
  for (const token of queryTokens) {
    if (row._tokens.has(token)) score += 2;
  }
  if (row._kind === "style") score *= 0.75;
  if (row._kind === "storyline") score *= 0.9;
  return score;
}

function preferredDialogueRows(rows, mode) {
  const filters = {
    voice: (row) => row.minor_category === "传声筒" || row.minor_category === "短信",
    companion: (row) => row.minor_category === "陪伴",
    confide: (row) => row.minor_category === "短信",
    touch: (row) => row.minor_category === "点触互动" || row.minor_category === "轻松一下",
    lore: () => false,
  };
  const filter = filters[mode];
  if (!filter) return rows;
  const preferred = rows.filter(filter);
  return preferred.length ? preferred : rows;
}

function inferMode(message) {
  const text = normalize(message);
  const compact = text.replace(/\s+/g, "");
  if (/(游戏|主线|剧情|官方|文案|策划|排期|空降|新角色|玩家|抽卡|卡池|版本|更新|建模|pv|活动|周年|流水|运营|角色厨)/u.test(compact)) return "confide";
  if (/(ever|evol|远空|舰队|daa|深空|流浪体|天行|临空|猎人协会|世界观|执舰官|实验|卢教授)/i.test(text)) return "lore";
  if (/(陪我|一起工作|一起学习|一起运动|陪.*睡|工作一会|学习一会|运动一会|睡不着|加班)/u.test(compact)) return "companion";
  if (/(难过|开心|不开心|委屈|累|压力|心疼|可怜|恨死|为什么.*对你|气死|气人|烦死|无语|吐槽|做局|被气|分享|倾诉|想跟你说)/u.test(compact)) return "confide";
  if (/(摸|戳|捏|推|靠近|牵手|心跳|礼物|不许动|拉手|点触)/u.test(compact)) return "touch";
  if (/(宝贝|宝宝|哥哥|老公|男朋友|亲亲|晚安|想你|喜欢你|爱你|在干嘛|生日快乐|新年快乐|贴贴|抱抱|讨厌你|你好帅|你好可爱)/u.test(compact)) return "voice";
  return "chat";
}

function pickTop(rows, query, mode, limit) {
  const queryTokens = tokenize(query);
  return rows
    .map((row) => ({ row, score: scoreRow(row, queryTokens, query, mode) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => ({ ...item.row, _score: Number(item.score.toFixed(2)) }));
}

const VOICE_PROFILE_SECTIONS = [
  "与用户的关系",
  "核心性格",
  "重力系梦男倾向",
  "对外与对内的差异",
  "说话风格",
  "亲密与保护表达",
  "重要禁区",
  "生成原则",
  "输出风格补充",
  "互动执行规则补充",
  "玩家吐槽与游戏元语境",
  "主动短信语境",
];

const LORE_PROFILE_SECTIONS = [
  "背景经历",
  "能力与物品",
  "世界观关联简表",
  "远空舰队补充设定",
];

function extractProfileSections(profile, sectionNames) {
  if (!profile) return "";
  const wanted = new Set(sectionNames);
  const chunks = [];
  for (const part of profile.split(/^## /m)) {
    if (!part.trim()) continue;
    const newline = part.indexOf("\n");
    const title = (newline === -1 ? part : part.slice(0, newline)).trim();
    const body = (newline === -1 ? "" : part.slice(newline + 1)).trim();
    if (wanted.has(title)) chunks.push(`## ${title}\n${body}`);
  }
  return chunks.join("\n\n");
}

function profileForMode(profile, mode, scene = "chat") {
  const voiceProfile = extractProfileSections(profile, VOICE_PROFILE_SECTIONS);
  const interactionProfile =
    scene === "interaction" ? extractProfileSections(profile, ["家中互动语境"]) : "";
  if (mode === "lore") {
    return [voiceProfile, interactionProfile, extractProfileSections(profile, LORE_PROFILE_SECTIONS)]
      .filter(Boolean)
      .join("\n\n");
  }
  return [voiceProfile, interactionProfile].filter(Boolean).join("\n\n");
}

function retrieveLimits(mode) {
  if (mode === "lore") return { dialogues: 3, lore: 5, style: 2 };
  if (mode === "confide") return { dialogues: 4, lore: 0, style: 0 };
  if (mode === "interaction") return { dialogues: 5, lore: 0, style: 2 };
  return { dialogues: 5, lore: 0, style: 2 };
}

function retrieve(data, message, mode) {
  const query = message || "";
  const limits = retrieveLimits(mode);
  const dialogueRows = preferredDialogueRows(data.dialogues, mode);

  const dialogues = pickTop(dialogueRows, query, mode, limits.dialogues);
  const lore = limits.lore
    ? pickTop([...data.lore, ...data.storyline], query, mode, limits.lore)
    : [];
  const style = pickTop(data.style, query, mode, limits.style);

  return { dialogues, lore, style };
}

function compactDialogue(row) {
  const tag = row.minor_category || row.section || "";
  return tag ? `（${tag}）${row.text}` : row.text;
}

function compactLore(row) {
  const title = row.title || row.type || row.id;
  const content = row.content || row.text || "";
  return `${title}：${content}`;
}

function mentionsWithoutSource(reply, sourceText, pattern) {
  return pattern.test(reply) && !pattern.test(sourceText || "");
}

function polishReply(text, sourceText = "") {
  let reply = String(text || "").trim();
  reply = reply.replace(/^["「『]+|["」』]+$/g, "");
  reply = reply.replace(/^[（(][^）)]*[）)]\s*/u, "");
  reply = reply.replace(/\\+/g, "\n");
  reply = reply.replace(/^(?:听见了|知道了|我知道|我懂|嗯[？?。,.，、]?|在呢[。,.，、]?|怎么了[？?。,.，、]?)\s*/u, "");
  const inventedRestaurantFact = mentionsWithoutSource(
    reply,
    sourceText,
    /(那家我吃过|我吃过|排队|味道|辣度|正宗|位置|老板|菜单|店里|这家店|那家店|挺不错|不错|会挑)/u,
  );
  if (inventedRestaurantFact) {
    return "这顿先让你自己挑。下次吃哥哥做的。";
  }
  const inventedUserFact =
    mentionsWithoutSource(reply, sourceText, /(怕黑|怕打雷|冷饮|头疼|胃不好|不吃饭|睡不好|梦话|闯祸|偷偷笑|小习惯)/u) ||
    mentionsWithoutSource(reply, sourceText, /(小时候|第一次|上次|以前|之前|记得.*你说|枕头|番茄炒蛋|天下第一|只有我知道|记性太好|之前提过|念叨.*(?:好)?几回|一直想吃|常去那家|你(?:爱吃|喜欢吃|爱喝|喜欢喝))/u);
  if (inventedUserFact) {
    if (/外卖/u.test(sourceText || "")) {
      return "外卖偶尔吃一顿可以。下次吃哥哥做的。";
    }
    if (/(吃|饭|菜|餐|店|厨房)/u.test(sourceText || "")) {
      return "先吃点热的。下次吃哥哥做的。";
    }
    return "没把握的事我不乱说。你愿意告诉哥哥的，我都会记着。";
  }
  reply = reply.replace(/(?:别这么想。?\s*)?(?:你哥|哥哥)?(?:我)?(?:好着呢|不可怜|不是可怜人)[，,。]?(?:那些事早就不算什么了。?)?/u, "你这么心疼我，哥哥会舍不得。");
  reply = reply.replace(/挨骂也好，?背锅也好，?都是我自己选的。?/u, "别替哥哥难过太久。");
  reply = reply.replace(/再累也值了|有你这句话就值了/u, "你这句话，哥哥会记很久。");
  reply = reply.replace(/(?:等我|等哥哥|等你哥)?回去(?:以后|之后)?[,，。]?(?:这笔账|这账|账)?(?:慢慢算|再算|跟你算|找你算)[。！？!?]?/u, "回来给你做一顿。");
  reply = reply.replace(/(?:这笔账|这账|账|这顿)(?:先)?(?:给你)?记着[。！？!?]?/u, "这顿先让你自己挑。");
  reply = reply.replace(/下次(?:再)?收拾你[。！？!?]?/u, "下次再好好哄你。");
  return reply.trim();
}

function toneAnchorsForMode(retrieved, mode) {
  const dialogueLines = retrieved.dialogues.slice(0, mode === "confide" ? 4 : 3).map((row) => `· ${row.text}`);
  if (mode === "confide" || mode === "voice") {
    return dialogueLines.join("\n");
  }
  const styleLines = retrieved.style.slice(0, 1).map((row) => `· ${row.text}`);
  return [...dialogueLines, ...styleLines].join("\n");
}

function formatPromptTime(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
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

function formatInteractionUserInput(message) {
  const parsed = parseInteractionInput(message);
  const lines = [];
  if (parsed.actions.length) lines.push(`用户行动：${parsed.actions.join("；")}`);
  if (parsed.speech) lines.push(`用户说：${parsed.speech}`);
  if (!lines.length && parsed.raw) lines.push(`用户说：${parsed.raw}`);
  return lines.join("\n");
}

function formatHistoryItem(item, scene = "chat") {
  const who = item.role === "assistant" ? "夏以昼" : "用户";
  const time = item.createdAt ? formatPromptTime(item.createdAt) : "";
  if (scene === "interaction" && item.role === "user") {
    return `${time ? `[${time}] ` : ""}${formatInteractionUserInput(item.content)}`;
  }
  return `${time ? `[${time}] ` : ""}${who}：${item.content}`;
}

function sharedMemoryText(memory) {
  if (Array.isArray(memory)) {
    return memory
      .slice(-20)
      .map((item) => {
        if (typeof item === "string") return item;
        const time = item.createdAt ? formatPromptTime(item.createdAt) : "";
        const scene = item.scene === "interaction" ? "互动" : item.scene === "chat" ? "微信" : "";
        return [time ? `[${time}]` : "", scene ? `（${scene}）` : "", item.content || item.text || ""]
          .filter(Boolean)
          .join("");
      })
      .filter(Boolean)
      .join("\n");
  }
  return String(memory || "").trim();
}

function scenePromptConfig(scene) {
  if (scene === "interaction") {
    return {
      label: "家中互动",
      system: "你正在扮演夏以昼。当前不是微信聊天，而是夏以昼真实回到了游戏里的家，用户也以游戏角色的身份、但仍然是她本人，在这个家中暂住。你只输出夏以昼此刻会说出口的话。",
      rules: [
        "互动页和微信页是两条不同对话流：不要说“发消息”“微信里”“屏幕那边”等文字聊天语境。",
        "互动页用户输入中，中文或英文括号内的内容是用户行动；括号外文字才是用户说出口的话。要回应行动和话语，但不要把行动当作台词复述。",
        "默认地点是游戏里的家中，可以自然承接同处一室的生活对话，但不要替用户描写动作、表情或身体反应。",
        "用户仍然是用户本人，只是当前身份在游戏家中暂住；不要改写她的性格、职业、过往或现实身份。",
        "可以有更近的生活感和在家里的照顾感，但仍然克制、自然，不写长段场景描写。",
      ],
    };
  }
  return {
    label: "微信聊天",
    system: "你正在扮演夏以昼，使用中文微信聊天式回复用户。",
    rules: [
      "当前是微信/短信式聊天，不要描写夏以昼正在真实触碰用户或已经进入用户所在空间。",
    ],
  };
}

function buildPrompt({ data, message, mode, history, retrieved, scene = "chat", sharedMemory }) {
  const recentHistory = (history || [])
    .slice(-6)
    .map((item) => formatHistoryItem(item, scene))
    .join("\n");
  const memoryText = sharedMemoryText(sharedMemory);
  const userInput = scene === "interaction" ? formatInteractionUserInput(message) : `用户：${message}`;

  const toneAnchors = toneAnchorsForMode(retrieved, mode);
  const loreRefs = retrieved.lore.length
    ? ["【事实参考，不要主动科普】", ...retrieved.lore.map(compactLore)].join("\n")
    : "";

  const sceneConfig = scenePromptConfig(scene);
  const modeLine = {
    auto: "自动判断",
    chat: "普通微信聊天",
    voice: "传声筒触发语",
    companion: "陪伴",
    confide: "倾诉",
    touch: "点触/动作触发",
    lore: "世界观或剧情问答",
    interaction: "家中互动",
  }[mode] || mode || "自动判断";

  const system = [
    sceneConfig.system,
    "角色设定、对话节奏和禁区以角色卡为准。",
    "角色卡优先级高于台词和风格样本。样本只作为口吻参考，禁止整句照搬；不要解释你参考了哪些资料。",
    "不要编造用户没有提供过的偏好、体质、习惯、共同经历、可爱回忆或个人事实；不确定就不要说成记得。",
    "回复必须承接最近对话上下文；用户在回应上一条时，不要把最新消息当成孤立句子。",
    ...sceneConfig.rules,
    "共享记忆只用于延续用户明确说过的事；不能把共享记忆扩写成新的细节。",
    "只输出夏以昼会发出的消息正文。",
    "",
    toneAnchors ? ["", "【台词/风格参考】", toneAnchors].join("\n") : "",
    loreRefs,
    "",
    "【角色卡】",
    profileForMode(data.profile, mode, scene),
  ]
    .filter(Boolean)
    .join("\n");

  const user = [
    `当前现实时间：${formatPromptTime()}`,
    `当前页面：${sceneConfig.label}`,
    `场景：${modeLine}`,
    memoryText ? `共享记忆：\n${memoryText}` : "",
    recentHistory ? `最近对话：\n${recentHistory}` : "",
    userInput,
    "",
    "请以夏以昼的口吻回复。",
  ]
    .filter(Boolean)
    .join("\n");

  return { system, user, mode, originalMessage: message, sourceText: [message, recentHistory, memoryText].filter(Boolean).join("\n") };
}

function buildProactivePrompt({ data, history, sharedMemory }) {
  const recentHistory = (history || [])
    .slice(-8)
    .map(formatHistoryItem)
    .join("\n");
  const memoryText = sharedMemoryText(sharedMemory);

  const textAnchors = data.dialogues
    .filter((row) => row.minor_category === "短信")
    .slice(-10)
    .map((row) => `· ${row.text}`)
    .join("\n");

  const system = [
    "你正在扮演夏以昼，使用中文微信聊天式主动给用户发消息。",
    "角色设定、主动短信语境、对话节奏和禁区以角色卡为准。",
    "角色卡优先级高于短信样本。样本只作为口吻参考，禁止整句照搬。",
    "不要编造用户没有提供过的偏好、体质、习惯、共同经历、可爱回忆或个人事实；不确定就不要说成记得。",
    "共享记忆只用于延续用户明确说过的事；不能把共享记忆扩写成新的细节。",
    "只输出夏以昼会发出的消息正文。",
    "",
    textAnchors ? ["【短信样本参考】", textAnchors].join("\n") : "",
    "",
    "【角色卡】",
    profileForMode(data.profile, "chat"),
  ]
    .filter(Boolean)
    .join("\n");

  const user = [
    `当前现实时间：${formatPromptTime()}`,
    "场景：主动短信",
    memoryText ? `共享记忆：\n${memoryText}` : "",
    recentHistory ? `最近对话：\n${recentHistory}` : "最近对话：无",
    "",
    "请主动给用户发一条自然微信。不要等待用户提问，不要解释你为什么发消息。",
  ].join("\n");

  return { system, user, mode: "chat", originalMessage: "", sourceText: [recentHistory, memoryText].filter(Boolean).join("\n") };
}

async function callOpenAI(prompt, settings) {
  const { system, user, mode } = prompt;
  const limits = generationLimits(mode);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.openaiApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: settings.openaiModel,
      instructions: system,
      input: user,
      max_output_tokens: limits.maxTokens,
    }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = body?.error?.message || response.statusText;
    throw new Error(`OpenAI API ${response.status}: ${detail}`);
  }

  const outputText =
    body.output_text ||
    (Array.isArray(body.output)
      ? body.output
          .flatMap((item) => item.content || [])
          .map((part) => part.text || "")
          .join("")
      : "");

  const raw = outputText.trim() || "我在，但这次模型没有返回文字。再发我一次？";
  return {
    reply: polishReply(raw, prompt.sourceText || user),
    model: settings.openaiModel,
    usedModel: true,
  };
}

function generationLimits(mode) {
  if (mode === "lore") return { maxTokens: 520, temperature: 0.58 };
  if (mode === "confide") return { maxTokens: 280, temperature: 0.25 };
  if (mode === "interaction") return { maxTokens: 320, temperature: 0.48 };
  return { maxTokens: 280, temperature: 0.5 };
}

async function callDeepSeek(prompt, settings) {
  const { system, user, mode } = prompt;
  const limits = generationLimits(mode);
  const messages = Array.isArray(prompt.messages)
    ? prompt.messages
    : [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
  const response = await fetch(`${settings.deepseekBaseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.deepseekApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: settings.deepseekModel,
      messages,
      temperature: limits.temperature,
      top_p: 0.85,
      max_tokens: limits.maxTokens,
      stream: false,
    }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = body?.error?.message || response.statusText;
    throw new Error(`DeepSeek API ${response.status}: ${detail}`);
  }

  const outputText = body?.choices?.[0]?.message?.content || "";
  const raw = String(outputText).trim() || "我在，但这次 DeepSeek 没有返回文字。再发我一次？";
  const polished = polishReply(raw, prompt.sourceText || prompt.originalMessage || user);
  return {
    reply: polished,
    model: settings.deepseekModel,
    usedModel: true,
    provider: "deepseek",
  };
}

async function callOllama(prompt, settings) {
  const { system, user, mode } = prompt;
  if (!settings.ollamaModel) return null;
  const limits = generationLimits(mode);
  const response = await fetch(`${settings.ollamaBaseUrl.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: settings.ollamaModel,
      stream: false,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      options: {
        temperature: limits.temperature,
        top_p: 0.85,
        num_predict: limits.maxTokens,
      },
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Ollama ${response.status}: ${text || response.statusText}`);
  }
  const body = await response.json();
  const raw = String(body?.message?.content || "").trim() || "我在，但这次本地模型没有返回文字。再发我一次？";
  return {
    reply: polishReply(raw, prompt.sourceText || user),
    model: settings.ollamaModel,
    usedModel: true,
    provider: "ollama",
  };
}

async function generateReply(prompt) {
  const settings = getModelSettings();
  if (settings.provider === "deepseek") {
    if (!settings.deepseekApiKey) {
      throw new Error("MODEL_PROVIDER is deepseek, but DEEPSEEK_API_KEY/config.local.json deepseek.apiKey is missing.");
    }
    return callDeepSeek(prompt, settings);
  }
  if (settings.provider === "openai") {
    if (!settings.openaiApiKey) {
      throw new Error("MODEL_PROVIDER is openai, but OPENAI_API_KEY/config.local.json openai.apiKey is missing.");
    }
    const result = await callOpenAI(prompt, settings);
    return { ...result, provider: "openai" };
  }
  if (settings.provider === "ollama") {
    const ollamaResult = await callOllama(prompt, settings);
    if (!ollamaResult) throw new Error("MODEL_PROVIDER is ollama, but OLLAMA_MODEL/config.local.json ollama.model is missing.");
    return ollamaResult;
  }

  if (settings.deepseekApiKey) {
    return callDeepSeek(prompt, settings);
  }
  if (settings.openaiApiKey) {
    const result = await callOpenAI(prompt, settings);
    return { ...result, provider: "openai" };
  }
  const ollamaResult = await callOllama(prompt, settings);
  if (ollamaResult) return ollamaResult;
  return {
    reply: "我这边还没接上模型。先把检索结果给你看；接入 OpenAI API Key，或者启动 Ollama 这类本地模型服务后，就能按这些样本生成新的回复。",
    model: null,
    usedModel: false,
    provider: null,
  };
}

async function collectBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function publicPath(urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  if (clean === "/" || clean === "") return path.join(__dirname, "public", "index.html");
  const safe = path.normalize(clean).replace(/^(\.\.[/\\])+/, "");
  return path.join(__dirname, "public", safe);
}

async function serveStatic(req, res) {
  const filePath = publicPath(new URL(req.url, "http://localhost").pathname);
  const root = path.join(__dirname, "public");
  if (!filePath.startsWith(root)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new Error("not a file");
    const ext = path.extname(filePath);
    const content = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
    res.end(content);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/status") {
      const data = await loadData();
      const settings = getModelSettings();
      json(res, 200, {
        ok: true,
        dataDir: DATA_DIR,
        loadedAt: data.loadedAt,
        counts: data.counts,
        apiKeyPresent: Boolean(settings.openaiApiKey),
        openaiKeyPresent: Boolean(settings.openaiApiKey),
        deepseekKeyPresent: Boolean(settings.deepseekApiKey),
        deepseekModel: settings.deepseekModel,
        deepseekBaseUrl: settings.deepseekBaseUrl,
        ollamaModel: settings.ollamaModel || null,
        ollamaBaseUrl: settings.ollamaModel ? settings.ollamaBaseUrl : null,
        configuredProvider: settings.provider || null,
        model: settings.openaiModel,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/reload") {
      const data = await loadData({ force: true });
      json(res, 200, { ok: true, loadedAt: data.loadedAt, counts: data.counts });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await collectBody(req);
      const message = String(body.message || "").trim();
      const requestedMode = String(body.mode || "auto");
      const scene = body.scene === "interaction" ? "interaction" : "chat";
      const mode = scene === "interaction" ? "interaction" : requestedMode === "auto" ? inferMode(message) : requestedMode;
      if (!message) {
        json(res, 400, { ok: false, error: "message is required" });
        return;
      }
      const data = await loadData();
      const retrieved = retrieve(data, message, mode);
      const prompt = buildPrompt({
        data,
        message,
        mode,
        history: Array.isArray(body.history) ? body.history : [],
        retrieved,
        scene,
        sharedMemory: body.sharedMemory,
      });
      const completion = await generateReply(prompt);
      json(res, 200, {
        ok: true,
        reply: completion.reply,
        usedModel: completion.usedModel,
        model: completion.model,
        provider: completion.provider,
        inferredMode: mode,
        retrieved: {
          dialogues: retrieved.dialogues.map((row) => ({
            id: row.id,
            score: row._score,
            minor_category: row.minor_category,
            section: row.section,
            trigger_phrase: row.trigger_phrase,
            choice: row.choice,
            speaker: row.speaker,
            text: row.text,
          })),
          lore: retrieved.lore.map((row) => ({
            id: row.id,
            score: row._score,
            kind: row._kind,
            title: row.title,
            type: row.type,
            content: row.content,
          })),
          style: retrieved.style.map((row) => ({
            id: row.id,
            score: row._score,
            type: row.type,
            text: row.text,
          })),
        },
        promptPreview: {
          systemChars: prompt.system.length,
          user: prompt.user,
        },
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/proactive") {
      const body = await collectBody(req);
      const data = await loadData();
      const prompt = buildProactivePrompt({
        data,
        history: Array.isArray(body.history) ? body.history : [],
        sharedMemory: body.sharedMemory,
      });
      const completion = await generateReply(prompt);
      json(res, 200, {
        ok: true,
        reply: completion.reply,
        usedModel: completion.usedModel,
        model: completion.model,
        provider: completion.provider,
        inferredMode: "proactive",
        retrieved: { dialogues: [], lore: [], style: [] },
        promptPreview: {
          systemChars: prompt.system.length,
          user: prompt.user,
        },
      });
      return;
    }

    await serveStatic(req, res);
  } catch (err) {
    json(res, 500, {
      ok: false,
      error: err.message,
      dataError: dataError ? dataError.message : null,
    });
  }
});

server.listen(PORT, HOST, () => {
  const settings = getModelSettings();
  console.log(`Xia Chat running at http://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${PORT}`);
  if (HOST === "0.0.0.0") {
    console.log(`LAN access: http://<your-computer-ip>:${PORT}`);
  }
  console.log(`Data dir: ${DATA_DIR}`);
  console.log(`Provider: ${settings.provider || "auto"}`);
  console.log(`DeepSeek: ${settings.deepseekApiKey ? settings.deepseekModel : "missing key"}`);
  console.log(`OpenAI: ${settings.openaiApiKey ? settings.openaiModel : "missing key"}`);
  console.log(`Ollama: ${settings.ollamaModel || "disabled"}`);
});
