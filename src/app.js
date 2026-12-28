require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const { Readable } = require("stream");
const secrets = require("./secrets");
const channel = require("./channel");
const { siteFor } = require("./sites");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { searchSources, browseSources, extractPlayable, resolveDownload } = require("./source-engine");

// The web app. src/server.js runs it with the bot; the serverless entries import it.
const app = express();
// server.js replaces this; serverless hosts can't keep the bot running.
app.locals.botStatus = () => ({ configured: false, running: false });
app.use(express.json({ limit: "2mb" }));
app.use(cors({ origin: process.env.CORS_ORIGINS || "*" }));
// Cloudflare Workers have no project folder: static files are served by the
// platform and cloudflare/worker.js hands over the data files as text.
const ROOT = path.join(typeof __dirname === "string" ? __dirname : "/src", "..");
app.use(express.static(path.join(ROOT, "public")));

function readDataFile(name) {
  return globalThis.DATA_FILES?.[name] ?? fs.readFileSync(path.join(ROOT, "data", name), "utf8");
}

function parseSourceLine(line) {
  let clean = String(line || "").trim();
  if (!clean || clean.startsWith("#")) return null;
  if (clean.startsWith(secrets.PREFIX)) {
    clean = secrets.open(clean);
    if (!clean) {
      console.warn("[sources] A secret line could not be read: check SOURCES_KEY.");
      return null;
    }
  }
  let url;
  try { url = new URL(clean.includes("://") ? clean : "https://" + clean); }
  catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname.includes(".")) return null;
  const domain = url.hostname.toLowerCase();
  return {
    id: "src_" + crypto.createHash("sha256").update(domain).digest("hex").slice(0, 12),
    domain,
    baseUrl: url.origin,
    enabled: true,
    addedAt: new Date().toISOString(),
  };
}

function readData() {
  const map = new Map();
  try {
    const parsed = JSON.parse(readDataFile("sources.json"));
    if (Array.isArray(parsed?.sources)) {
      for (const s of parsed.sources) {
        if (s?.domain) map.set(s.domain.toLowerCase(), s);
      }
    }
  } catch {}
  try {
    const lines = readDataFile("sources.txt").split(/\r?\n/);
    lines.forEach((line) => {
      const s = parseSourceLine(line);
      if (s && !map.has(s.domain)) map.set(s.domain, s);
    });
  } catch {}
  return { sources: [...map.values()] };
}

function validUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

// Source names and page addresses stay on the server.
const hideSource = ({ source, sourceId, url, ...item }) => ({ ...item, url: secrets.hide(url) });
const pageNumber = (value) => Math.min(Math.max(parseInt(value, 10) || 0, 0), 500);

app.get("/", (_, res) => res.sendFile(path.join(ROOT, "public/index.html")));
app.get("/api/health", (_, res) => res.json({ status: "ok", service: "Video Source Hub", authRequired: false, storage: "github-file", bot: app.locals.botStatus() }));
app.get("/api/bot/status", (_, res) => res.json(app.locals.botStatus()));

app.get("/api/sources", (_, res) => {
  res.json({ storage: "github-file", count: readData().sources.length });
});

// With CHANNEL_LINK set, videos are only for channel members using the bot's mini app.
async function membersOnly(req, res, next) {
  if (!channel.gateOn()) return next();
  const userId = channel.userFromInitData(req.get("X-Telegram-Init-Data")) || channel.userFromTicket(req.query.t);
  if (userId && (await channel.isMember(userId))) {
    req.userId = userId;
    return next();
  }
  const bot = app.locals.botStatus().username;
  res.status(403).json({
    error: "Join our channel to watch.",
    join: channel.channelLink(),
    inTelegram: Boolean(userId),
    bot: bot ? `https://t.me/${bot}` : "",
  });
}
app.use(["/api/videos", "/api/search", "/api/play", "/api/download", "/api/share", "/api/open", "/api/ticket"], membersOnly);
app.get("/api/ticket", (req, res) => res.json({ ticket: req.userId ? channel.makeTicket(req.userId) : "" }));

// Encrypt only: there is deliberately no endpoint that lists or decrypts sources.txt.
app.post("/api/encrypt", (req, res) => {
  const link = String(req.body?.link || "").trim();
  if (!parseSourceLine(link)) return res.status(400).json({ error: "Enter a valid link, like https://example.com" });
  const code = secrets.seal(link);
  if (!code) return res.status(503).json({ error: "SOURCES_KEY is not set on the server." });
  res.json({ code });
});

// Share links carry a code instead of the source address.
app.post("/api/share", (req, res) => {
  const url = secrets.reveal(req.body?.url || "");
  if (!validUrl(url)) return res.status(400).json({ error: "Invalid video" });
  res.json({ code: secrets.hide(url) });
});

app.get("/api/open", (req, res) => {
  const code = String(req.query.v || "");
  if (!validUrl(secrets.open(code))) return res.status(404).json({ error: "This link is not valid any more." });
  res.json({ url: code });
});

app.get("/api/download", async (req, res) => {
  const url = secrets.reveal(req.query.url || "");
  if (!validUrl(url)) return res.status(400).json({ error: "Invalid video" });
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const file = await resolveDownload(url);
    if (!file) return res.status(404).json({ error: "Download is not available for this video." });
    // Serverless hosts limit response size and time, so send the browser to the file.
    if (process.env.DOWNLOAD_REDIRECT) return res.redirect(file);
    const upstream = await fetch(file, { signal: abort.signal, headers: { Referer: new URL(url).origin + "/" } });
    if (!upstream.ok || !upstream.body) throw new Error(`HTTP ${upstream.status}`);
    const name = String(req.query.name || "video").replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 80) || "video";
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="video.mp4"; filename*=UTF-8''${encodeURIComponent(name)}.mp4`);
    const length = upstream.headers.get("content-length");
    if (length) res.setHeader("Content-Length", length);
    Readable.fromWeb(upstream.body).on("error", () => res.destroy()).pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).json({ error: "Download failed", detail: e.message });
  }
});

// A different order every time the first page is asked for, so tapping a
// category or refreshing changes what is on top.
function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

app.get("/api/videos", async (req, res) => {
  const page = pageNumber(req.query.page);
  res.setHeader("Cache-Control", "no-store");
  try {
    const enabled = readData().sources.filter((s) => s.enabled);
    const results = (await browseSources(enabled, page)).map(hideSource);
    if (page === 0) shuffle(results);
    res.json({ page, count: results.length, results });
  } catch (e) {
    res.status(502).json({ error: "Failed to load videos", detail: e.message });
  }
});

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const page = pageNumber(req.query.page);
  if (!q) return res.status(400).json({ error: "Use /api/search?q=keyword" });
  try {
    const enabled = readData().sources.filter((s) => s.enabled);
    const result = await searchSources(enabled, q, page);
    const results = result.filter((r) => !r.error).map(hideSource);
    if (page === 0) shuffle(results);
    res.json({ query: q, page, count: results.length, results });
  } catch (e) {
    res.status(502).json({ error: "Search failed", detail: e.message });
  }
});

// The server only fetches pages of the sites it serves, never any address it is handed.
function isAllowedPage(url) {
  if (/\.(mp4|m3u8)(\?|$)/i.test(url) || siteFor(url)) return true; // media URLs aren't fetched
  const host = new URL(url).hostname;
  return readData().sources.some((s) => s.domain === host);
}

app.get("/api/play", async (req, res) => {
  const url = secrets.reveal(String(req.query.url || "").trim());
  if (!validUrl(url) || !isAllowedPage(url)) return res.status(400).json({ error: "Pass a valid ?url=https://..." });
  try {
    const { url: _page, ...playable } = await extractPlayable(url);
    res.json(playable);
  } catch (e) {
    res.status(502).json({ error: "Could not extract video", detail: e.message });
  }
});

app.get("/encrypt", (_, res) => res.sendFile(path.join(ROOT, "public/encrypt.html")));

// Fallback for any non-API route so Telegram Mini App never shows "Not Found"
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(ROOT, "public/index.html"));
});

app.locals.sources = () => readData().sources;

module.exports = app;
