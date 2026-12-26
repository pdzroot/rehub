// "Join our channel first": set CHANNEL_LINK and make the bot an admin of the channel.
// Without CHANNEL_LINK everything stays open.
const crypto = require("crypto");

const env = (name) => String(process.env[name] || "").trim();
const botToken = () => env("BOT_TOKEN");

// Accepts https://t.me/name, @name, name, or a private invite link (https://t.me/+abc).
function channelLink() {
  const raw = env("CHANNEL_LINK");
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^t\.me\//i.test(raw)) return "https://" + raw;
  return "https://t.me/" + raw.replace(/^@/, "");
}

// Public channels are found by name; an invite link doesn't say which chat it is,
// so private channels also need CHANNEL_ID (-100...).
function channelId() {
  if (env("CHANNEL_ID")) return env("CHANNEL_ID");
  const name = channelLink().match(/^https?:\/\/(?:t|telegram)\.me\/([A-Za-z][A-Za-z0-9_]{3,})\/?$/i)?.[1];
  return name ? "@" + name : "";
}

const gateOn = () => Boolean(channelLink() && botToken());

async function getChatMember(userId) {
  const res = await fetch(`https://api.telegram.org/bot${botToken()}/getChatMember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: channelId(), user_id: Number(userId) }),
    signal: AbortSignal.timeout(10000),
  });
  return res.json();
}

// Only "yes" is remembered, briefly, so joining works at once and leaving soon counts.
const joined = new Map();
const REMEMBER_MS = 60 * 1000;

async function isMember(userId) {
  if (!gateOn()) return true;
  if (!userId) return false;
  if (joined.get(String(userId)) > Date.now()) return true;
  if (!channelId()) {
    console.warn("[Channel] CHANNEL_LINK is a private invite link: also set CHANNEL_ID (-100...).");
    return false;
  }
  try {
    const data = await getChatMember(userId);
    if (!data?.ok) {
      console.warn("[Channel] Could not check membership (is the bot a channel admin?):", data?.description);
      return false;
    }
    const { status, is_member } = data.result;
    const yes = ["creator", "administrator", "member"].includes(status) || (status === "restricted" && is_member);
    if (yes) joined.set(String(userId), Date.now() + REMEMBER_MS);
    else joined.delete(String(userId));
    return yes;
  } catch (e) {
    console.warn("[Channel] Could not check membership:", e.message);
    return false;
  }
}

const hmac = (key, text) => crypto.createHmac("sha256", key).update(text).digest();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The mini app sends Telegram's signed initData, so a user id can't be faked.
function userFromInitData(initData) {
  const params = new URLSearchParams(String(initData || ""));
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const text = [...params].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  if (!same(hmac(hmac("WebAppData", botToken()), text).toString("hex"), hash)) return null;
  if (Date.now() / 1000 - Number(params.get("auth_date")) > 24 * 60 * 60) return null;
  try { return JSON.parse(params.get("user")).id; } catch { return null; }
}

// Downloads are opened as a plain link, which can't send headers.
function makeTicket(userId) {
  const body = `${userId}.${Date.now() + 10 * 60 * 1000}`;
  return `${body}.${hmac(botToken(), "ticket:" + body).toString("hex")}`;
}

function userFromTicket(ticket) {
  const [userId, expires, sign] = String(ticket || "").split(".");
  if (!sign || Number(expires) < Date.now()) return null;
  return same(hmac(botToken(), `ticket:${userId}.${expires}`).toString("hex"), sign) ? userId : null;
}

module.exports = { gateOn, isMember, channelLink, userFromInitData, userFromTicket, makeTicket };
