require("dotenv").config();
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { searchSources, inspectPage, extractPlayable, testSource } = require("./source-engine");

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(cors({ origin: process.env.CORS_ORIGINS || "*" }));
app.use(express.static(path.join(__dirname, "../public")));

const DATA_FILE = path.join(__dirname, "../data/sources.json");

function readData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); }
  catch { return { sources: [] }; }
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
app.get("/api/health", (_, res) => res.json({ status: "ok", service: "Video Source Hub", authRequired: false }));

app.get("/api/sources", (_, res) => {
  const sources = readData().sources;
  res.json({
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
    let url;
    try { url = new URL(line.includes("://") ? line : "https://" + line); }
    catch { skipped.push({ input: line, reason: "Invalid domain or URL" }); continue; }
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname.includes(".")) {
      skipped.push({ input: line, reason: "Only valid http/https domains are accepted" });
      continue;
    }
    const baseUrl = url.origin;
    const domain = url.hostname.toLowerCase();
    if (data.sources.some((s) => s.domain === domain)) {
      skipped.push({ input: line, reason: "Already added" });
      continue;
    }
    const source = {
      id: "src_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7),
      domain,
      baseUrl,
      enabled: true,
      addedAt: new Date().toISOString(),
    };
    data.sources.push(source);
    added.push({ domain, baseUrl, id: source.id });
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

// Open endpoints — no admin key required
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

// Public API for apps/websites: search across all enabled saved sources
// Supports optional ?country=all|in|jp|us|uk to boost/rank best matches on top
app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const country = String(req.query.country || "all").trim().toLowerCase();
  if (!q) return res.status(400).json({ error: "Use /api/search?q=anime-title" });
  try {
    const enabled = readData().sources.filter((s) => s.enabled);
    const result = await searchSources(enabled, q, country);
    res.json({ query: q, country, count: result.length, results: result });
  } catch (e) {
    res.status(502).json({ error: "Search failed", detail: e.message });
  }
});

// Public API for apps/websites: extract direct video/embed URLs from a page
app.get("/api/play", async (req, res) => {
  const url = String(req.query.url || "").trim();
  if (!validUrl(url)) return res.status(400).json({ error: "Pass a valid ?url=https://..." });
  try {
    res.json(await extractPlayable(url));
  } catch (e) {
    res.status(502).json({ error: "Could not extract video", detail: e.message });
  }
});

// Test whether a saved source works for search & play
app.get("/api/source/:id/test", async (req, res) => {
  const source = readData().sources.find((s) => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: "Source not found" });
  const q = String(req.query.q || "naruto").trim();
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

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Video Source Hub running on port ${port} (no admin key required)`));
