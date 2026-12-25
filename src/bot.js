const BOT_TOKEN = String(process.env.BOT_TOKEN || "").trim();
const WEB_APP_URL = String(process.env.WEB_APP_URL || "").trim().replace(/\/+$/, "");

async function tgCall(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return await res.json();
}

function buildOpenKeyboard(query = "") {
  const url = query && WEB_APP_URL
    ? `${WEB_APP_URL}/?q=${encodeURIComponent(query)}`
    : WEB_APP_URL;

  if (!url) return undefined;
  return {
    inline_keyboard: [
      [{ text: query ? `Open Results for "${query}"` : "Open ReHub", web_app: { url } }],
    ],
  };
}

async function handleUpdate(update) {
  const msg = update?.message;
  if (!msg || !msg.chat?.id) return;
  const chatId = msg.chat.id;
  const text = String(msg.text || "").trim();

  if (text.startsWith("/start") || text.startsWith("/open")) {
    await tgCall("sendMessage", {
      chat_id: chatId,
      text: "Welcome to ReHub! Tap the button below to open the app inside Telegram.",
      reply_markup: buildOpenKeyboard(),
    });
    return;
  }

  if (text && !text.startsWith("/")) {
    await tgCall("sendMessage", {
      chat_id: chatId,
      text: `Search results ready for: ${text}`,
      reply_markup: buildOpenKeyboard(text),
    });
  }
}

async function pollLoop(offset = 0) {
  while (true) {
    try {
      const data = await tgCall("getUpdates", { offset, timeout: 25 });
      if (data?.ok && Array.isArray(data.result)) {
        for (const u of data.result) {
          offset = u.update_id + 1;
          handleUpdate(u).catch(() => {});
        }
      } else {
        await new Promise((r) => setTimeout(r, 3000));
      }
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

function startBot() {
  if (!BOT_TOKEN) {
    console.log("[TG Bot] Skipped (set BOT_TOKEN in env to enable)");
    return;
  }
  console.log("[TG Bot] Started long-polling with Web App button");
  pollLoop(0);
}

module.exports = { startBot };
