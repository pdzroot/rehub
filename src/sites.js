// Per-site rules: list only real video pages, and resolve each to a full stream.
const cheerio = require("cheerio");

const hostIs = (url, domain) => {
  try {
    const h = new URL(url).hostname;
    return h === domain || h.endsWith("." + domain);
  } catch {
    return false;
  }
};

// Different listing pages on every load, so the feed keeps changing.
function randomPages(prefix, from, to, count) {
  const picked = new Set();
  while (picked.size < count) picked.add(from + Math.floor(Math.random() * (to - from + 1)));
  return [...picked].map((n) => prefix + n);
}

// Anchors pointing at video pages; several anchors (thumb, title) share one video.
function parseVideoAnchors(html, pageUrl, pathPattern) {
  const $ = cheerio.load(html);
  const byUrl = new Map();
  $("a[href]").each((_, el) => {
    let u;
    try { u = new URL($(el).attr("href").replace("/THUMBNUM/", "/"), pageUrl); } catch { return; }
    if (u.hostname !== new URL(pageUrl).hostname || !pathPattern.test(u.pathname)) return;
    const url = u.origin + u.pathname;
    const item = byUrl.get(url) || { url, title: "", poster: "" };
    const img = $(el).find("img").first();
    const src = img.attr("data-src") || img.attr("src") || "";
    if (!item.poster && /^https?:/.test(src) && !/lightbox|blank|\.gif/i.test(src)) item.poster = src;
    const title = ($(el).attr("title") || img.attr("alt") || $(el).text()).replace(/\s+/g, " ").trim();
    if (title.length > item.title.length) item.title = title.slice(0, 120);
    byUrl.set(url, item);
  });
  return [...byUrl.values()].filter((v) => v.title && v.poster);
}

// shorts.xxx has no video pages: each <video> on a listing is the video itself.
function parseInlineVideos(html, pageUrl) {
  const $ = cheerio.load(html);
  const out = [];
  $("video[poster][id^='vbox']").each((_, el) => {
    const id = $(el).attr("id").slice(4);
    const user = ($(el).nextAll(".inbox").first().find("a[href^='/user/']").attr("href") || "").split("/")[2];
    out.push({
      // The post page stays valid; the MP4 address on it expires.
      url: new URL(`/post/${id}`, pageUrl).href,
      title: user ? `@${user}` : "Short video",
      poster: new URL($(el).attr("poster"), pageUrl).href,
    });
  });
  return out;
}

function postStreams(html, pageUrl) {
  const id = new URL(pageUrl).pathname.match(/^\/post\/(\d+)/)?.[1];
  if (!id) return [];
  const src = cheerio.load(html)(`video#vbox${id} source[src]`).attr("src");
  return src ? [new URL(src, pageUrl).href] : [];
}

// Pornhub keeps the video id in the query, and only its official embed player is used.
function parsePornhub(html, pageUrl) {
  const $ = cheerio.load(html);
  const byUrl = new Map();
  $("li[data-video-vkey]").each((_, el) => {
    const key = $(el).attr("data-video-vkey");
    const img = $(el).find("img").first();
    const title = (img.attr("alt") || "").replace(/\s+/g, " ").trim();
    const poster = img.attr("data-src") || img.attr("src") || "";
    if (!/^[a-z0-9]+$/i.test(key) || !title || !/^https?:/.test(poster)) return;
    const url = new URL(`/view_video.php?viewkey=${key}`, pageUrl).href;
    byUrl.set(url, { url, title: title.slice(0, 120), poster });
  });
  return [...byUrl.values()];
}

// xvideos and xnxx share the same player script.
function html5playerStreams(html) {
  return ["HLS", "UrlHigh", "UrlLow"]
    .map((k) => html.match(new RegExp(`html5player\\.setVideo${k}\\('([^']+)'\\)`))?.[1])
    .filter(Boolean);
}

const html5playerFiles = (html) =>
  ["UrlHigh", "UrlLow"]
    .map((k) => html.match(new RegExp(`html5player\\.setVideo${k}\\('([^']+)'\\)`))?.[1])
    .filter(Boolean);

// Highest resolution first.
const xhamsterFiles = (html) =>
  [...html.replace(/\\\//g, "/").matchAll(/https:\/\/[^"'\s<>]+?\/(\d+)p\.h264\.mp4(?![^"'\s<>]*m3u8)/g)]
    .filter((m) => !m[0].includes("thumb"))
    .sort((a, b) => b[1] - a[1])
    .map((m) => m[0]);

const xhamsterStreams = (html) =>
  [...html.replace(/\\\//g, "/").matchAll(/https:\/\/[^"'\s<>]+?\.m3u8[^"'\s<>]*/g)].map((m) => m[0]).slice(0, 1);

const tube = ({ domain, pattern, pages, search, streams, files, embed }) => ({
  domain,
  list: (base) => pages().map((p) => base + p),
  search: (base, q) => [base + search(encodeURIComponent(q))],
  parse: (html, pageUrl) => parseVideoAnchors(html, pageUrl, pattern),
  streams,
  files,
  embed: (url) => {
    const id = new URL(url).pathname.match(pattern)?.[1];
    return id ? embed(id) : "";
  },
});

const SITES = [
  tube({
    domain: "xvideos.com",
    pattern: /^\/video\.?([a-z0-9]+)\//,
    pages: () => ["/", ...randomPages("/new/", 1, 30, 2)],
    search: (q) => `/?k=${q}`,
    streams: html5playerStreams,
    files: html5playerFiles,
    embed: (id) => `https://www.xvideos.com/embedframe/${id}`,
  }),
  tube({
    domain: "xnxx.com",
    pattern: /^\/video-([a-z0-9]+)\//,
    pages: () => ["/best", ...randomPages("/hits/", 1, 20, 2)],
    search: (q) => `/search/${q}`,
    streams: html5playerStreams,
    files: html5playerFiles,
    embed: (id) => `https://www.xnxx.com/embedframe/${id}`,
  }),
  tube({
    domain: "xhamster.com",
    pattern: /^\/videos\/.*-(xh[A-Za-z0-9]+|\d+)$/,
    pages: () => ["/", "/newest", ...randomPages("/newest/", 2, 40, 5)],
    search: (q) => `/search/${q}`,
    streams: xhamsterStreams,
    files: xhamsterFiles,
    embed: (id) => `https://xhamster.com/embed/${id}`,
  }),
  {
    domain: "pornhub.com",
    // No file links: it plays in the app only, with no download or bot upload.
    embedOnly: true,
    list: (base) => ["/video?o=cm", ...randomPages("/video?page=", 2, 30, 2)].map((p) => base + p),
    search: (base, q) => [`${base}/video/search?search=${q}`],
    parse: parsePornhub,
    embed: (url) => {
      const key = new URL(url).searchParams.get("viewkey") || "";
      return /^[a-z0-9]+$/i.test(key) ? `https://www.pornhub.com/embed/${key}` : "";
    },
  },
  {
    domain: "shorts.xxx",
    // Its page numbers are ignored and /random/ is cached, so rotate categories.
    list: (base) => {
      const tags = ["amateur", "asian", "ass", "babe", "blonde", "brunette", "dance", "latina", "lingerie", "solo"];
      const picked = tags.sort(() => Math.random() - 0.5).slice(0, 2);
      return ["/newest/", ...picked.map((t) => `/?search=${t}`), "/random/"].map((p) => base + p);
    },
    search: (base, q) => [base + `/?search=${encodeURIComponent(q)}`],
    parse: parseInlineVideos,
    streams: postStreams,
    files: postStreams,
  },
  // Text stories / JavaScript-only site: nothing here can be listed as a video.
  { domain: "desitales2.com", list: () => [], search: () => [], parse: () => [] },
  { domain: "fikfap.com", list: () => [], search: () => [], parse: () => [] },
];

const siteFor = (url) => SITES.find((s) => hostIs(url, s.domain));

module.exports = { siteFor };
