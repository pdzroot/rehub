const { searchSources, browseSources, extractPlayable } = require("./source-engine");

const BOT_TOKEN = String(process.env.BOT_TOKEN || "").trim();

function resolveWebAppUrl() {
  const candidates = [
    process.env.WEB_APP_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "",
    process.env.RAILWAY_STATIC_URL ? `https://${process.env.RAILWAY_STATIC_URL}` : "",
    "https://rehub.up.railway.app",
  ];
  for (const raw of candidates) {
    const clean = String(raw || "").trim().replace(/\/+$/, "");
    if (!clean) continue;
    try {
      const u = new URL(clean.includes("://") ? clean : `https://${clean}`);
      if (u.protocol === "https:") return u.origin;
    } catch {}
  }
  return "";
}

const WEB_APP_URL = resolveWebAppUrl();

// In-memory session pagination store: chatId -> { results, index, query }
const userSessions = new Map();

// Safe bot status (never leaks BOT_TOKEN)
const botStatus = {
  configured: Boolean(BOT_TOKEN),
  running: false,
  username: null,
  webAppUrl: WEB_APP_URL || null,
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

async function tgCall(method, body = {}) {
  if (!BOT_TOKEN) return { ok: false, description: "BOT_TOKEN not set" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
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

function buildMenuMarkup(query = "") {
  const keyboard = [];
  if (WEB_APP_URL) {
    const targetUrl = query ? `${WEB_APP_URL}/?q=${encodeURIComponent(query)}` : WEB_APP_URL;
    keyboard.push([{ text: "🎬 Open ReHub App", web_app: { url: targetUrl } }]);
  }
  keyboard.push([{ text: "📺 Browse Videos (/videos)", callback_data: "cmd_videos" }]);
  return { inline_keyboard: keyboard };
}

async function sendProtectedText(chatId, html, replyMarkup = undefined) {
  const body = {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    protect_content: true,
    disable_web_page_preview: true,
  };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return await tgCall("sendMessage", body);
}

async function sendVideoCard(chatId, messageId = null) {
  const session = userSessions.get(chatId);
  if (!session || !session.results?.length) {
    await sendProtectedText(chatId, "❌ Koi video nahi mila. <code>/videos</code> ya koi naam bhejo.");
    return;
  }

  const { results, index } = session;
  const item = results[index];
  const total = results.length;
  const currentNum = index + 1;

  let streamData = null;
  try {
    streamData = await extractPlayable(item.url);
  } catch {}

  const hasDirect = streamData?.sources?.length > 0;
  const directMp4 = (streamData?.sources || []).find(
    (s) => s?.url && !s.isM3U8 && !s.isPreview && /^https:\/\//i.test(s.url)
  );
  const embedUrl = streamData?.embedUrl || "";
  const streamBadge = directMp4
    ? "✅ Direct Video"
    : hasDirect
      ? "✅ Stream Ready"
      : embedUrl
        ? "🎬 Player Ready"
        : "🔗 Ready in App";

  const inline_keyboard = [];
  if (WEB_APP_URL) {
    const playUrl = `${WEB_APP_URL}/?play=${encodeURIComponent(item.url)}`;
    inline_keyboard.push([{ text: "▶️ Watch in App", web_app: { url: playUrl } }]);
  }

  const navRow = [];
  if (index > 0) navRow.push({ text: "⬅️ Prev", callback_data: "nav_prev" });
  navRow.push({ text: `${currentNum} / ${total}`, callback_data: "nav_noop" });
  if (index < total - 1) navRow.push({ text: "Next ➡️", callback_data: "nav_next" });
  inline_keyboard.push(navRow);

  const caption =
    `🎬 <b>${escapeHtml(item.title)}</b>\n\n` +
    `⚡ <b>Status:</b> ${streamBadge}\n` +
    `🔒 <i>Forward / Save disabled</i>`;

  const markup = { inline_keyboard };

  // Try sending direct MP4 video inside Telegram first (no external link needed!)
  if (directMp4?.url && !messageId) {
    const videoRes = await tgCall("sendVideo", {
      chat_id: chatId,
      video: directMp4.url,
      caption,
      parse_mode: "HTML",
      supports_streaming: true,
      protect_content: true,
      reply_markup: markup,
    });
    if (videoRes?.ok) return;
  }

  // Update existing message if navigating with Next/Prev
  if (messageId) {
    if (directMp4?.url) {
      const editVid = await tgCall("editMessageMedia", {
        chat_id: chatId,
        message_id: messageId,
        media: {
          type: "video",
          media: directMp4.url,
          caption,
          parse_mode: "HTML",
          supports_streaming: true,
        },
        reply_markup: markup,
      });
      if (editVid?.ok) return;
    }
    if (item.poster && /^https:\/\//i.test(item.poster)) {
      const editMedia = await tgCall("editMessageMedia", {
        chat_id: chatId,
        message_id: messageId,
        media: {
          type: "photo",
          media: item.poster,
          caption,
          parse_mode: "HTML",
        },
        reply_markup: markup,
      });
      if (editMedia?.ok) return;
    }
    const editText = await tgCall("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: caption,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: markup,
    });
    if (editText?.ok) return;
    const editCap = await tgCall("editMessageCaption", {
      chat_id: chatId,
      message_id: messageId,
      caption,
      parse_mode: "HTML",
      reply_markup: markup,
    });
    if (editCap?.ok) return;
  }

  // Send a fresh protected message (photo first, fallback to text if site blocks Telegram hotlink)
  if (item.poster && /^https:\/\//i.test(item.poster)) {
    const photoRes = await tgCall("sendPhoto", {
      chat_id: chatId,
      photo: item.poster,
      caption,
      parse_mode: "HTML",
      protect_content: true,
      reply_markup: markup,
    });
    if (photoRes?.ok) return;
  }

  await sendProtectedText(chatId, caption, markup);
}

async function handleBrowseVideos(chatId, getSourcesFn) {
  const sources = (typeof getSourcesFn === "function" ? getSourcesFn() : []).filter((s) => s.enabled);
  if (!sources.length) {
    await sendProtectedText(chatId, "⚠️ Abhi koi source link add nahi hai. GitHub ki <code>data/sources.txt</code> mein links add karo.");
    return;
  }

  await sendProtectedText(chatId, "📺 Videos load ho rahi hain, thoda wait karo...");

  let results = [];
  try {
    results = await browseSources(sources);
  } catch (e) {
    await sendProtectedText(chatId, `❌ Error loading videos: ${escapeHtml(e.message)}`);
    return;
  }

  if (!results.length) {
    await sendProtectedText(chatId, "❌ Abhi koi video link nahi mila. <code>/videos keyword</code> try karo.");
    return;
  }

  userSessions.set(chatId, { results: results.slice(0, 50), index: 0, query: "" });
  await sendVideoCard(chatId);
}

async function handleSearchAndSend(chatId, query, getSourcesFn) {
  const sources = (typeof getSourcesFn === "function" ? getSourcesFn() : []).filter((s) => s.enabled);
  if (!sources.length) {
    await sendProtectedText(chatId, "⚠️ Abhi koi source link add nahi hai. GitHub ki <code>data/sources.txt</code> mein links add karo.");
    return;
  }

  await sendProtectedText(chatId, `🔍 Search ho raha hai: <b>${escapeHtml(query)}</b>...`);

  let valid = [];
  try {
    const results = await searchSources(sources, query);
    valid = results.filter((r) => !r.error);
  } catch (e) {
    await sendProtectedText(chatId, `❌ Search error: ${escapeHtml(e.message)}`);
    return;
  }

  if (!valid.length) {
    await sendProtectedText(chatId, `❌ <b>${escapeHtml(query)}</b> ke liye kuch nahi mila. Koi aur naam try karo.`);
    return;
  }

  userSessions.set(chatId, { results: valid.slice(0, 50), index: 0, query });
  await sendVideoCard(chatId);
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

    if (data === "cmd_videos") {
      await handleBrowseVideos(chatId, getSourcesFn);
      return;
    }

    const session = userSessions.get(chatId);
    if (!session) {
      await sendProtectedText(chatId, "⚠️ Session expire ho gaya. <code>/videos</code> dobara bhejo.");
      return;
    }

    if (data === "nav_next" && session.index < session.results.length - 1) {
      session.index += 1;
      await sendVideoCard(chatId, messageId);
    } else if (data === "nav_prev" && session.index > 0) {
      session.index -= 1;
      await sendVideoCard(chatId, messageId);
    }
    return;
  }

  const msg = update?.message;
  if (!msg || !msg.chat?.id) return;
  const chatId = msg.chat.id;
  const rawText = String(msg.text || "").trim();
  // Strip @BotUsername from commands like /start@MyBot
  const cmd = rawText.split(/\s+/)[0].split("@")[0].toLowerCase();

  if (cmd === "/start" || cmd === "/help") {
    const webHint = WEB_APP_URL
      ? ""
      : "\n\n<i>Note: Mini App button dikhane ke liye hosting env mein <code>WEB_APP_URL</code> (https://...) set karo.</i>";
    const welcome =
      `👋 <b>Welcome to ReHub Bot!</b>\n\n` +
      `📌 <b>Commands:</b>\n` +
      `• <code>/videos</code> — Videos dekho (Next / Prev buttons ke saath)\n` +
      `• <code>/videos name</code> — Koi bhi video search karo\n` +
      `• <code>/open</code> — Telegram ke andar Web App kholo\n\n` +
      `Ya seedha koi bhi video naam likh kar bhej do!` +
      webHint;
    await sendProtectedText(chatId, welcome, buildMenuMarkup());
    return;
  }

  if (cmd === "/open") {
    if (!WEB_APP_URL) {
      await sendProtectedText(
        chatId,
        "⚠️ <code>WEB_APP_URL</code> set nahi hai. Hosting env variables mein apni HTTPS site URL add karo."
      );
      return;
    }
    await sendProtectedText(chatId, "👇 ReHub App open karne ke liye button dabao:", buildMenuMarkup());
    return;
  }

  if (cmd === "/videos") {
    const query = rawText.replace(/^\/videos(?:@\S+)?\s*/i, "").trim();
    if (!query) {
      await handleBrowseVideos(chatId, getSourcesFn);
    } else {
      await handleSearchAndSend(chatId, query, getSourcesFn);
    }
    return;
  }

  if (rawText && !rawText.startsWith("/")) {
    await handleSearchAndSend(chatId, rawText, getSourcesFn);
  }
}

async function pollLoop(getSourcesFn, offset = 0) {
  botStatus.running = true;
  console.log("[TG Bot] Polling loop running...");
  while (true) {
    try {
      const data = await tgCall("getUpdates", { offset, timeout: 25 });
      if (data?.ok && Array.isArray(data.result)) {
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
  console.log(`[TG Bot] Initializing (WEB_APP_URL=${WEB_APP_URL || "not set"})...`);

  const me = await tgCall("getMe", {});
  if (!me?.ok) {
    console.error("[TG Bot] Invalid BOT_TOKEN:", me?.description || me);
    return;
  }
  botStatus.username = me.result?.username || null;
  console.log(`[TG Bot] Connected as @${botStatus.username}`);

  // Remove any old webhook so long-polling receives every /start and /videos message
  await tgCall("deleteWebhook", { drop_pending_updates: false });

  // Register command list inside Telegram
  await tgCall("setMyCommands", {
    commands: [
      { command: "start", description: "Start ReHub Bot & Open App" },
      { command: "videos", description: "Browse or search videos with Next button" },
      { command: "open", description: "Open ReHub Mini App" },
    ],
  });

  // Add permanent "Open ReHub" menu button next to chat input bar (requires HTTPS WEB_APP_URL)
  if (WEB_APP_URL) {
    await tgCall("setChatMenuButton", {
      menu_button: {
        type: "web_app",
        text: "Open ReHub",
        web_app: { url: WEB_APP_URL },
      },
    });
  }

  pollLoop(getSourcesFn, 0);
}

module.exports = { startBot, getBotStatus };
