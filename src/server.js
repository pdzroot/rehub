require("dotenv").config();
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { searchSources, browseSources, inspectPage, extractPlayable, testSource } = require("./source-engine");
const { startBot, getBotStatus } = require("./bot");

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(cors({ origin: process.env.CORS_ORIGINS || "*" }));
app.use(express.static(path.join(__dirname, "../public")));

const DATA_FILE = path.join(__dirname, "../data/sources.json");
const TXT_FILE = path.join(__dirname, "../data/sources.txt");

function parseSourceLine(line, idx = 0) {
  const clean = String(line || "").trim();
  if (!clean || clean.startsWith("#")) return null;
  let url;
  try { url = new URL(clean.includes("://") ? clean : "https://" + clean); }
  catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname.includes(".")) return null;
  const domain = url.hostname.toLowerCase();
  return {
    id: "src_" + domain.replace(/[^a-z0-9]/g, "_").slice(0, 40) + (idx ? "" : ""),
    domain,
    baseUrl: url.origin,
    enabled: true,
    addedAt: new Date().toISOString(),
  };
}

function readData() {
  const map = new Map();
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (Array.isArray(parsed?.sources)) {
      for (const s of parsed.sources) {
        if (s?.domain) map.set(s.domain.toLowerCase(), s);
      }
    }
  } catch {}
  try {
    const lines = fs.readFileSync(TXT_FILE, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      const s = parseSourceLine(line, i + 1);
      if (s && !map.has(s.domain)) map.set(s.domain, s);
    });
  } catch {}
  return { sources: [...map.values()] };
}

function saveData(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function validUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function normalizeLines(text) {
  return String(text || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
}

app.get("/", (_, res) => res.sendFile(path.join(__dirname, "../public/index.html")));
app.get("/api/health", (_, res) => res.json({ status: "ok", service: "Video Source Hub", authRequired: false, storage: "github-file", bot: getBotStatus() }));
app.get("/api/bot/status", (_, res) => res.json(getBotStatus()));

app.get("/api/sources", (_, res) => {
  const sources = readData().sources;
  res.json({
    storage: "github-file",
    count: sources.length,
    sources: sources.map((s) => ({
      id: s.id,
      domain: s.domain,
      baseUrl: s.baseUrl,
      enabled: s.enabled,
      addedAt: s.addedAt,
    })),
  });
});

function handleBulkAdd(req, res) {
  const lines = normalizeLines(req.body?.domains);
  if (!lines.length) return res.status(400).json({ error: "Paste one domain or URL per line." });
  const data = readData();
  const added = [];
  const skipped = [];
  for (const line of lines) {
    const s = parseSourceLine(line);
    if (!s) {
      skipped.push({ input: line, reason: "Invalid domain or URL" });
      continue;
    }
    if (data.sources.some((x) => x.domain === s.domain)) {
      skipped.push({ input: line, reason: "Already added" });
      continue;
    }
    data.sources.push(s);
    added.push({ domain: s.domain, baseUrl: s.baseUrl, id: s.id });
  }
  saveData(data);
  res.json({
    message: "Sources saved successfully",
    addedCount: added.length,
    skippedCount: skipped.length,
    added,
    skipped,
    totalSources: data.sources.length,
  });
}

app.post("/api/admin/sources/bulk", handleBulkAdd);
app.post("/api/sources/bulk", handleBulkAdd);

function handlePatch(req, res) {
  const data = readData();
  const source = data.sources.find((s) => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: "Source not found" });
  if (typeof req.body?.enabled === "boolean") source.enabled = req.body.enabled;
  saveData(data);
  res.json({ message: "Source updated", source });
}

app.patch("/api/admin/sources/:id", handlePatch);
app.patch("/api/sources/:id", handlePatch);

function handleDelete(req, res) {
  const data = readData();
  const old = data.sources.length;
  data.sources = data.sources.filter((s) => s.id !== req.params.id);
  saveData(data);
  res.json({ deleted: old !== data.sources.length });
}

app.delete("/api/admin/sources/:id", handleDelete);
app.delete("/api/sources/:id", handleDelete);

app.get("/api/videos", async (req, res) => {
  const country = String(req.query.country || "all").trim().toLowerCase();
  res.setHeader("Cache-Control", "no-store");
  try {
    const enabled = readData().sources.filter((s) => s.enabled);
    const result = await browseSources(enabled, country);
    // Keep top items fresh on reload by lightly shuffling items with posters
    const withPoster = result.filter((r) => r.poster);
    const withoutPoster = result.filter((r) => !r.poster);
    for (let i = withPoster.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [withPoster[i], withPoster[j]] = [withPoster[j], withPoster[i]];
    }
    const fresh = [...withPoster, ...withoutPoster];
    res.json({ country, count: fresh.length, results: fresh });
  } catch (e) {
    res.status(502).json({ error: "Failed to load videos", detail: e.message });
  }
});

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const country = String(req.query.country || "all").trim().toLowerCase();
  if (!q) return res.status(400).json({ error: "Use /api/search?q=keyword" });
  try {
    const enabled = readData().sources.filter((s) => s.enabled);
    const result = await searchSources(enabled, q, country);
    res.json({ query: q, country, count: result.length, results: result });
  } catch (e) {
    res.status(502).json({ error: "Search failed", detail: e.message });
  }
});

app.get("/api/play", async (req, res) => {
  const url = String(req.query.url || "").trim();
  if (!validUrl(url)) return res.status(400).json({ error: "Pass a valid ?url=https://..." });
  try {
    res.json(await extractPlayable(url));
  } catch (e) {
    res.status(502).json({ error: "Could not extract video", detail: e.message });
  }
});

app.get("/api/source/:id/test", async (req, res) => {
  const source = readData().sources.find((s) => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: "Source not found" });
  const q = String(req.query.q || "video").trim();
  try {
    res.json(await testSource(source, q));
  } catch (e) {
    res.status(502).json({ error: "Test failed", detail: e.message });
  }
});

app.get("/api/source/:id/inspect", async (req, res) => {
  const source = readData().sources.find((s) => s.id === req.params.id && s.enabled);
  if (!source) return res.status(404).json({ error: "Enabled source not found" });
  try {
    res.json(await inspectPage(source.baseUrl, source));
  } catch (e) {
    res.status(502).json({ error: "Could not inspect source", detail: e.message });
  }
});

// Fallback for any non-API route so Telegram Mini App never shows "Not Found"
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(__dirname, "../public/index.html"));
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Video Source Hub running on port ${port} (storage: github-file)`);
  startBot(() => readData().sources);
});
