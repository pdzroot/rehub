require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const db = require("./db");
const { searchSources, inspectPage, extractPlayable, testSource } = require("./source-engine");

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(cors({ origin: process.env.CORS_ORIGINS || "*" }));
app.use(express.static(path.join(__dirname, "../public")));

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
app.get("/api/health", (_, res) => res.json({
  status: "ok",
  service: "Video Source Hub",
  authRequired: false,
  storage: db.getStorageMode(),
}));

app.get("/api/sources", async (_, res) => {
  try {
    const sources = await db.getAllSources();
    res.json({
      storage: db.getStorageMode(),
      count: sources.length,
      sources: sources.map((s) => ({
        id: s.id,
        domain: s.domain,
        baseUrl: s.baseUrl,
        enabled: s.enabled,
        addedAt: s.addedAt,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: "Failed to load sources", detail: e.message });
  }
});

async function handleBulkAdd(req, res) {
  const lines = normalizeLines(req.body?.domains);
  if (!lines.length) return res.status(400).json({ error: "Paste one domain or URL per line." });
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
    const source = {
      id: "src_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7),
      domain: url.hostname.toLowerCase(),
      baseUrl: url.origin,
      enabled: true,
      addedAt: new Date().toISOString(),
    };
    const inserted = await db.addSource(source);
    if (inserted) added.push({ domain: inserted.domain, baseUrl: inserted.baseUrl, id: inserted.id });
    else skipped.push({ input: line, reason: "Already added" });
  }
  const all = await db.getAllSources();
  res.json({
    message: "Sources saved successfully",
    storage: db.getStorageMode(),
    addedCount: added.length,
    skippedCount: skipped.length,
    added,
    skipped,
    totalSources: all.length,
  });
}

app.post("/api/admin/sources/bulk", handleBulkAdd);
app.post("/api/sources/bulk", handleBulkAdd);

async function handlePatch(req, res) {
  const source = await db.updateSourceEnabled(req.params.id, req.body?.enabled);
  if (!source) return res.status(404).json({ error: "Source not found" });
  res.json({ message: "Source updated", source });
}

app.patch("/api/admin/sources/:id", handlePatch);
app.patch("/api/sources/:id", handlePatch);

async function handleDelete(req, res) {
  const deleted = await db.deleteSource(req.params.id);
  res.json({ deleted });
}

app.delete("/api/admin/sources/:id", handleDelete);
app.delete("/api/sources/:id", handleDelete);

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const country = String(req.query.country || "all").trim().toLowerCase();
  if (!q) return res.status(400).json({ error: "Use /api/search?q=keyword" });
  try {
    const all = await db.getAllSources();
    const enabled = all.filter((s) => s.enabled);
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
  const source = await db.getSourceById(req.params.id);
  if (!source) return res.status(404).json({ error: "Source not found" });
  const q = String(req.query.q || "video").trim();
  try {
    res.json(await testSource(source, q));
  } catch (e) {
    res.status(502).json({ error: "Test failed", detail: e.message });
  }
});

app.get("/api/source/:id/inspect", async (req, res) => {
  const source = await db.getSourceById(req.params.id);
  if (!source || !source.enabled) return res.status(404).json({ error: "Enabled source not found" });
  try {
    res.json(await inspectPage(source.baseUrl, source));
  } catch (e) {
    res.status(502).json({ error: "Could not inspect source", detail: e.message });
  }
});

const port = Number(process.env.PORT || 3000);
db.initDb().then(() => {
  app.listen(port, () => console.log(`Video Source Hub running on port ${port} (storage: ${db.getStorageMode()})`));
});
