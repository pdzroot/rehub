const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, "../data/sources.json");

const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
let pool = null;
let mode = "file";

function readFileData() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return Array.isArray(parsed?.sources) ? parsed.sources : [];
  } catch {
    return [];
  }
}

function writeFileData(sources) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify({ sources }, null, 2));
}

async function initDb() {
  if (!DATABASE_URL) {
    mode = "file";
    console.log("[DB] Using JSON file storage:", DATA_FILE);
    return;
  }
  try {
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes("localhost") || DATABASE_URL.includes("127.0.0.1")
        ? false
        : { rejectUnauthorized: false },
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        domain TEXT UNIQUE NOT NULL,
        base_url TEXT NOT NULL,
        enabled BOOLEAN DEFAULT TRUE,
        added_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Seed from data/sources.json once if table is empty
    const { rows } = await pool.query("SELECT COUNT(*)::int AS cnt FROM sources");
    if (rows[0].cnt === 0) {
      const seed = readFileData();
      for (const s of seed) {
        if (!s?.domain || !s?.baseUrl) continue;
        await pool.query(
          `INSERT INTO sources (id, domain, base_url, enabled, added_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (domain) DO NOTHING`,
          [s.id, s.domain, s.baseUrl, s.enabled !== false, s.addedAt || new Date().toISOString()]
        );
      }
    }
    mode = "postgres";
    console.log("[DB] Connected to PostgreSQL database");
  } catch (e) {
    console.error("[DB] Postgres failed, falling back to file:", e.message);
    pool = null;
    mode = "file";
  }
}

function getStorageMode() {
  return mode;
}

async function getAllSources() {
  if (mode === "postgres" && pool) {
    const { rows } = await pool.query(
      "SELECT id, domain, base_url AS \"baseUrl\", enabled, added_at AS \"addedAt\" FROM sources ORDER BY added_at DESC"
    );
    return rows;
  }
  return readFileData();
}

async function getSourceById(id) {
  if (mode === "postgres" && pool) {
    const { rows } = await pool.query(
      "SELECT id, domain, base_url AS \"baseUrl\", enabled, added_at AS \"addedAt\" FROM sources WHERE id = $1 LIMIT 1",
      [id]
    );
    return rows[0] || null;
  }
  return readFileData().find((s) => s.id === id) || null;
}

async function addSource(source) {
  if (mode === "postgres" && pool) {
    const res = await pool.query(
      `INSERT INTO sources (id, domain, base_url, enabled, added_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (domain) DO NOTHING
       RETURNING id, domain, base_url AS "baseUrl", enabled, added_at AS "addedAt"`,
      [source.id, source.domain, source.baseUrl, source.enabled !== false, source.addedAt]
    );
    return res.rows[0] || null;
  }
  const list = readFileData();
  if (list.some((s) => s.domain === source.domain)) return null;
  list.push(source);
  writeFileData(list);
  return source;
}

async function updateSourceEnabled(id, enabled) {
  if (mode === "postgres" && pool) {
    const res = await pool.query(
      `UPDATE sources SET enabled = $2 WHERE id = $1
       RETURNING id, domain, base_url AS "baseUrl", enabled, added_at AS "addedAt"`,
      [id, Boolean(enabled)]
    );
    return res.rows[0] || null;
  }
  const list = readFileData();
  const s = list.find((x) => x.id === id);
  if (!s) return null;
  s.enabled = Boolean(enabled);
  writeFileData(list);
  return s;
}

async function deleteSource(id) {
  if (mode === "postgres" && pool) {
    const res = await pool.query("DELETE FROM sources WHERE id = $1", [id]);
    return (res.rowCount || 0) > 0;
  }
  const list = readFileData();
  const next = list.filter((x) => x.id !== id);
  writeFileData(next);
  return next.length !== list.length;
}

module.exports = {
  initDb,
  getStorageMode,
  getAllSources,
  getSourceById,
  addSource,
  updateSourceEnabled,
  deleteSource,
};
