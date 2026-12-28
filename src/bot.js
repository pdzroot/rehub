const { searchSources, browseSources, resolveFiles, extractPlayable } = require("./source-engine");
const { hlsToMp4 } = require("./hls");
const channel = require("./channel");
const { siteFor } = require("./sites");

// Telegram needs a file, so sites that only offer an embed player are left out.
const sendable = (items) => items.filter((r) => !siteFor(r.url)?.embedOnly);

const BOT_TOKEN = String(process.env.BOT_TOKEN || "").trim();

// In-memory session pagination store: chatId -> { results, index, query }
const userSessions = new Map();

// Safe bot status (never leaks BOT_TOKEN)
const botStatus = {
  configured: Boolean(BOT_TOKEN),
  running: false,
  username: null,
  lastError: null,
};

function getBotStatus() {
  return { ...botStatus };
}

function escapeHtml(text) {
  return String(text || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

// A FormData body uploads a file; anything else is sent as JSON.
async function tgCall(method, body = {}) {
  if (!BOT_TOKEN) return { ok: false, description: "BOT_TOKEN not set" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      ...(body instanceof FormData
        ? { body }
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data = await res.json();
    if (!data?.ok) {
      botStatus.lastError = `${method}: ${data?.description || res.status}`;
      console.warn(`[TG Bot] ${method} failed:`, data?.description || data);
    }
    return data;
  } catch (err) {
    botStatus.lastError = `${method}: ${err.message}`;
    console.error(`[TG Bot] Error calling ${method}:`, err.message);
    return { ok: false, description: err.message };
  }
}

const MENU_MARKUP = { inline_keyboard: [[{ text: "📺 Videos dekho", callback_data: "cmd_videos" }]] };

async function sendText(chatId, html, replyMarkup = undefined) {
  const body = { chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return await tgCall("sendMessage", body);
}

// Telegram bots can upload at most 50 MB.
const MAX_UPLOAD_BYTES = 49 * 1024 * 1024;

// Telegram's id for videos already uploaded, so Prev/Next doesn't upload them again.
const fileIds = new Map();

// The best-quality file that fits, or null when every quality is too big.
async function downloadForTelegram(pageUrl) {
  for (const url of await resolveFiles(pageUrl)) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 120000);
    try {
      const res = await fetch(url, { signal: abort.signal, headers: { Referer: new URL(pageUrl).origin + "/" } });
      const length = Number(res.headers.get("content-length"));
      if (!res.ok || !length || length > MAX_UPLOAD_BYTES) continue;
      return new Blob([await res.arrayBuffer()], { type: "video/mp4" });
    } catch (e) {
      console.warn("[TG Bot] Video download failed:", e.message);
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
  // Every MP4 is too big: build a smaller one from the stream.
  const stream = (await extractPlayable(pageUrl)).sources.find((v) => v.isM3U8);
  return stream ? hlsToMp4(stream.url, new URL(pageUrl).origin + "/", MAX_UPLOAD_BYTES) : null;
}

// Sends the video as a new message, or swaps it into the message being paged.
async function deliverVideo(chatId, messageId, item, caption, markup) {
  const cached = fileIds.get(item.url);
  const file = cached ? null : await downloadForTelegram(item.url);
  if (!cached && !file) return false;

  const media = {
    type: "video",
    media: cached || "attach://clip",
    caption,
    parse_mode: "HTML",
    supports_streaming: true,
  };
  const fields = messageId
    ? { chat_id: chatId, message_id: messageId, media, reply_markup: markup }
    : { chat_id: chatId, video: media.media, caption, parse_mode: "HTML", supports_streaming: true, reply_markup: markup };

  let body = fields;
  if (file) {
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      body.append(name, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    body.set(messageId ? "clip" : "video", file, "video.mp4");
  }

  const res = await tgCall(messageId ? "editMessageMedia" : "sendVideo", body);
  const fileId = res?.result?.video?.file_id;
  if (fileId) fileIds.set(item.url, fileId);
  return Boolean(res?.ok);
}

// step is the paging direction: videos that can't be sent are skipped that way.
async function sendVideoCard(chatId, messageId = null, step = 1) {
  const session = userSessions.get(chatId);
  if (!session?.results?.length) {
    await sendText(chatId, "❌ Koi video nahi mila. <code>/videos</code> ya koi naam bhejo.");
    return;
  }

  const { results } = session;
  const total = results.length;

  for (let index = session.index, tries = 0; index >= 0 && index < total && tries < 15; index += step, tries++) {
    const item = results[index];
    const navRow = [];
    if (index > 0) navRow.push({ text: "⬅️ Prev", callback_data: "nav_prev" });
    navRow.push({ text: `${index + 1} / ${total}`, callback_data: "nav_noop" });
    if (index < total - 1) navRow.push({ text: "Next ➡️", callback_data: "nav_next" });

    await tgCall("sendChatAction", { chat_id: chatId, action: "upload_video" });
    let sent = false;
    try {
      sent = await deliverVideo(chatId, messageId, item, `🎬 <b>${escapeHtml(item.title)}</b>`, { inline_keyboard: [navRow] });
    } catch (e) {
      console.warn("[TG Bot] Could not send video:", e.message);
    }
    if (sent) {
      session.index = index;
      return;
    }
  }

  await sendText(chatId, "⚠️ Yeh videos abhi bheji nahi ja saki. <code>/videos</code> dobara bhejo.");
}

// One upload per chat at a time, so repeated taps don't pile up.
const busyChats = new Set();

async function onlyOnce(chatId, task) {
  if (busyChats.has(chatId)) {
    await sendText(chatId, "⏳ Pichli video abhi aa rahi hai, thoda ruko.");
    return;
  }
  busyChats.add(chatId);
  try {
    await task();
  } finally {
    busyChats.delete(chatId);
  }
}

async function handleBrowseVideos(chatId, getSourcesFn) {
  const sources = (typeof getSourcesFn === "function" ? getSourcesFn() : []).filter((s) => s.enabled);
  if (!sources.length) {
    await sendText(chatId, "⚠️ Abhi koi source link add nahi hai. GitHub ki <code>data/sources.txt</code> mein links add karo.");
    return;
  }

  await sendText(chatId, "📺 Videos load ho rahi hain, thoda wait karo...");

  let results = [];
  try {
    results = sendable(await browseSources(sources));
  } catch (e) {
    await sendText(chatId, `❌ Error loading videos: ${escapeHtml(e.message)}`);
    return;
  }

  if (!results.length) {
    await sendText(chatId, "❌ Abhi koi video link nahi mila. <code>/videos keyword</code> try karo.");
    return;
  }

  userSessions.set(chatId, { results: results.slice(0, 50), index: 0, query: "" });
  await sendVideoCard(chatId);
}

async function handleSearchAndSend(chatId, query, getSourcesFn) {
  const sources = (typeof getSourcesFn === "function" ? getSourcesFn() : []).filter((s) => s.enabled);
  if (!sources.length) {
    await sendText(chatId, "⚠️ Abhi koi source link add nahi hai. GitHub ki <code>data/sources.txt</code> mein links add karo.");
    return;
  }

  await sendText(chatId, `🔍 Search ho raha hai: <b>${escapeHtml(query)}</b>...`);

  let valid = [];
  try {
    const results = await searchSources(sources, query);
    valid = sendable(results).filter((r) => !r.error);
  } catch (e) {
    await sendText(chatId, `❌ Search error: ${escapeHtml(e.message)}`);
    return;
  }

  if (!valid.length) {
    await sendText(chatId, `❌ <b>${escapeHtml(query)}</b> ke liye kuch nahi mila. Koi aur naam try karo.`);
    return;
  }

  userSessions.set(chatId, { results: valid.slice(0, 50), index: 0, query });
  await sendVideoCard(chatId);
}

const COMMANDS = [
  { command: "start", description: "Start ReHub Bot" },
  { command: "videos", description: "Browse or search videos with Next button" },
];

// The mini app the menu button opens until another one is set in BotFather.
const APP_URL = String(process.env.APP_URL || "https://husantub.up.railway.app").trim();

// A menu button saved for one chat beats BotFather's setting, and older versions
// saved one for every chat, so put each chat back on the default.
const menuResetFor = new Set();

async function followDefaultMenu(chatId) {
  if (menuResetFor.has(chatId)) return;
  menuResetFor.add(chatId);
  await tgCall("setChatMenuButton", { chat_id: chatId, menu_button: { type: "default" } });
}

async function setupMenu() {
  await tgCall("setMyCommands", { commands: COMMANDS });
  await tgCall("setMyCommands", { commands: COMMANDS, scope: { type: "all_private_chats" } });

  // A mini app button already set (in BotFather or here) is never overwritten.
  let button = await tgCall("getChatMenuButton", {});
  if (button?.ok && button.result.type !== "web_app") {
    await tgCall("setChatMenuButton", { menu_button: { type: "web_app", text: "Open", web_app: { url: APP_URL } } });
    button = await tgCall("getChatMenuButton", {});
  }
  botStatus.menuButton = button?.result?.type || null;
  console.log(`[TG Bot] Menu button: ${botStatus.menuButton}`);
}

// True when the user may use the bot; otherwise asks them to join the channel.
async function requireJoin(chatId, userId) {
  if (await channel.isMember(userId)) return true;
  await sendText(chatId, "🔒 <b>Pehle hamara channel join karo.</b>\nJoin karne ke baad neeche <b>Maine join kar liya</b> dabao.", {
    inline_keyboard: [
      [{ text: "📢 Channel join karo", url: channel.channelLink() }],
      [{ text: "✅ Maine join kar liya", callback_data: "check_join" }],
    ],
  });
  return false;
}

async function handleUpdate(update, getSourcesFn) {
  if (update?.callback_query) {
    const cb = update.callback_query;
    const chatId = cb.message?.chat?.id;
    const messageId = cb.message?.message_id;
    const data = String(cb.data || "");

    await tgCall("answerCallbackQuery", { callback_query_id: cb.id });
    if (!chatId) return;

    if (data === "nav_noop") return;
    if (!(await requireJoin(chatId, cb.from?.id))) return;

    if (data === "check_join") {
      await sendText(chatId, "✅ Shukriya! Ab <code>/videos</code> bhejo ya koi naam likho.", MENU_MARKUP);
      return;
    }

    if (data === "cmd_videos") {
      await onlyOnce(chatId, () => handleBrowseVideos(chatId, getSourcesFn));
      return;
    }

    const session = userSessions.get(chatId);
    if (!session) {
      await sendText(chatId, "⚠️ Session expire ho gaya. <code>/videos</code> dobara bhejo.");
      return;
    }

    const step = data === "nav_next" ? 1 : data === "nav_prev" ? -1 : 0;
    const target = session.index + step;
    if (!step || target < 0 || target >= session.results.length) return;
    await onlyOnce(chatId, async () => {
      session.index = target;
      await sendVideoCard(chatId, messageId, step);
    });
    return;
  }

  const msg = update?.message;
  if (!msg || !msg.chat?.id) return;
  const chatId = msg.chat.id;
  if (msg.chat.type === "private") await followDefaultMenu(chatId);
  const rawText = String(msg.text || "").trim();
  // Strip @BotUsername from commands like /start@MyBot
  const cmd = rawText.split(/\s+/)[0].split("@")[0].toLowerCase();

  if (rawText && !(await requireJoin(chatId, msg.from?.id))) return;

  if (cmd === "/start" || cmd === "/help" || cmd === "/open") {
    const welcome =
      `👋 <b>Welcome to ReHub Bot!</b>\n\n` +
      `📌 <b>Commands:</b>\n` +
      `• <code>/videos</code> — Videos yahin chat mein dekho (Next / Prev)\n` +
      `• <code>/videos name</code> — Koi bhi video search karo\n\n` +
      `Ya seedha koi bhi video naam likh kar bhej do!`;
    await sendText(chatId, welcome, MENU_MARKUP);
    return;
  }

  if (cmd === "/videos") {
    const query = rawText.replace(/^\/videos(?:@\S+)?\s*/i, "").trim();
    await onlyOnce(chatId, () =>
      query ? handleSearchAndSend(chatId, query, getSourcesFn) : handleBrowseVideos(chatId, getSourcesFn)
    );
    return;
  }

  if (rawText && !rawText.startsWith("/")) {
    await onlyOnce(chatId, () => handleSearchAndSend(chatId, rawText, getSourcesFn));
  }
}

async function pollLoop(getSourcesFn, offset = 0) {
  botStatus.running = true;
  console.log("[TG Bot] Polling loop running...");
  while (true) {
    try {
      const data = await tgCall("getUpdates", { offset, timeout: 25 });
      if (data?.ok && Array.isArray(data.result)) {
        botStatus.lastError = null;
        for (const u of data.result) {
          offset = u.update_id + 1;
          handleUpdate(u, getSourcesFn).catch((e) => {
            botStatus.lastError = e.message;
            console.error("[TG Bot] handleUpdate err:", e.message);
          });
        }
      } else {
        await new Promise((r) => setTimeout(r, 4000));
      }
    } catch (err) {
      botStatus.lastError = err.message;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function startBot(getSourcesFn) {
  if (!BOT_TOKEN) {
    console.log("[TG Bot] Skipped: BOT_TOKEN is empty. Set BOT_TOKEN in hosting env variables.");
    return;
  }
  console.log("[TG Bot] Initializing...");

  const me = await tgCall("getMe", {});
  if (!me?.ok) {
    console.error("[TG Bot] Invalid BOT_TOKEN:", me?.description || me);
    return;
  }
  botStatus.username = me.result?.username || null;
  console.log(`[TG Bot] Connected as @${botStatus.username}`);

  // Remove any old webhook so long-polling receives every /start and /videos message
  await tgCall("deleteWebhook", { drop_pending_updates: false });

  await setupMenu();

  pollLoop(getSourcesFn, 0);
}

module.exports = { startBot, getBotStatus };
