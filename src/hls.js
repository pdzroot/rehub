// Turns a stream into an MP4 small enough for Telegram, using a lower resolution
// variant. Segments are copied, not re-encoded, so it is quick and light.
// Node downloads the segments; ffmpeg (installed by railpack.json) only repackages them.
const { execFile } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const PARALLEL = 6;

async function get(url, referer, signal) {
  const res = await fetch(url, { headers: { Referer: referer }, signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function getPlaylist(url, referer, signal) {
  return (await (await get(url, referer, signal)).text()).split(/\r?\n/);
}

// The segment URLs of the best variant whose whole length should fit, or null.
async function pickSegments(masterUrl, referer, maxBytes, signal) {
  const master = await getPlaylist(masterUrl, referer, signal);
  const variants = [];
  master.forEach((line, i) => {
    const bandwidth = Number(line.match(/^#EXT-X-STREAM-INF:.*?[:,]BANDWIDTH=(\d+)/)?.[1]);
    if (bandwidth && master[i + 1]) variants.push({ bandwidth, url: new URL(master[i + 1], masterUrl).href });
  });
  if (!variants.length) variants.push({ bandwidth: 0, url: masterUrl });
  variants.sort((a, b) => b.bandwidth - a.bandwidth);

  const lowest = variants[variants.length - 1];
  const lines = await getPlaylist(lowest.url, referer, signal);
  const seconds = lines.reduce((sum, l) => sum + Number(l.match(/^#EXTINF:([\d.]+)/)?.[1] || 0), 0);
  // BANDWIDTH is a peak figure, so allow some slack; the download enforces the real limit.
  const variant = variants.find((v) => (v.bandwidth / 8) * seconds <= maxBytes * 1.2);
  if (!seconds || !variant) return null;

  const media = variant === lowest ? lines : await getPlaylist(variant.url, referer, signal);
  // Encrypted and byte-range streams can't be joined as they are.
  if (media.some((l) => /^#EXT-X-(KEY:(?!METHOD=NONE)|BYTERANGE)/.test(l))) return null;
  const init = media.map((l) => l.match(/^#EXT-X-MAP:URI="([^"]+)"/)?.[1]).find(Boolean);
  const names = [...(init ? [init] : []), ...media.filter((l) => l && !l.startsWith("#"))];
  return names.map((name) => new URL(name, variant.url).href);
}

async function hlsToMp4(masterUrl, referer, maxBytes) {
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(150000)]);
  const segments = await pickSegments(masterUrl, referer, maxBytes, signal);
  if (!segments?.length) return null;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clip-"));
  const input = path.join(dir, "stream");
  const out = path.join(dir, "video.mp4");
  try {
    let total = 0;
    for (let i = 0; i < segments.length; i += PARALLEL) {
      const parts = await Promise.all(
        segments.slice(i, i + PARALLEL).map(async (url) => Buffer.from(await (await get(url, referer, signal)).arrayBuffer()))
      );
      total += parts.reduce((sum, p) => sum + p.length, 0);
      // MPEG-TS is a little larger than the MP4 made from it.
      if (total > maxBytes * 1.1) return null;
      await fs.appendFile(input, Buffer.concat(parts));
    }
    await new Promise((resolve, reject) => {
      execFile(
        "ffmpeg",
        ["-loglevel", "error", "-i", input, "-c", "copy", "-movflags", "+faststart", out],
        { timeout: 60000 },
        (err) => (err ? reject(new Error("ffmpeg failed")) : resolve())
      );
    });
    if ((await fs.stat(out)).size > maxBytes) return null;
    return new Blob([await fs.readFile(out)], { type: "video/mp4" });
  } finally {
    abort.abort();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { hlsToMp4 };
