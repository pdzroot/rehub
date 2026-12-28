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

// Seconds from a listing's "1 h 5 min", "15min" or "34 sec"; 0 when not shown.
function listedSeconds(text) {
  const part = (unit) => Number(text.match(new RegExp(`(\\d+)\\s*${unit}\\b`))?.[1] || 0);
  return part("h") * 3600 + part("min") * 60 + part("sec");
}

// Anything shorter is a clip or trailer, not the full video.
const MIN_SECONDS = 180;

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
    const block = $(el).closest(".thumb-block");
    const seconds = listedSeconds(block.find(".duration").first().text() || block.find(".metadata").first().text());
    if (seconds && seconds < MIN_SECONDS) item.short = true;
    const img = $(el).find("img").first();
    const src = img.attr("data-src") || img.attr("src") || "";
    if (!item.poster && /^https?:/.test(src) && !/lightbox|blank|\.gif/i.test(src)) item.poster = src;
    const title = ($(el).attr("title") || img.attr("alt") || $(el).text()).replace(/\s+/g, " ").trim();
    if (title.length > item.title.length) item.title = title.slice(0, 120);
    byUrl.set(url, item);
  });
  return [...byUrl.values()].filter((v) => v.title && v.poster && !v.short);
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

// feed(base, q, page): listing addresses, newest first. q is "" for the latest
// videos, page starts at 0.
const tube = ({ domain, pattern, feed, streams, files, embed }) => ({
  domain,
  feed: (base, q, page) => [base + feed(encodeURIComponent(q), page)],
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
    feed: (q, page) => (q ? `/?k=${q}&sort=uploaddate&p=${page}` : page ? `/new/${page}` : "/"),
    streams: html5playerStreams,
    files: html5playerFiles,
    embed: (id) => `https://www.xvideos.com/embedframe/${id}`,
  }),
  tube({
    domain: "xnxx.com",
    pattern: /^\/video-([a-z0-9]+)\//,
    feed: (q, page) => (q ? `/search/month/${q}` : "/todays-selection") + (page ? `/${page}` : ""),
    streams: html5playerStreams,
    files: html5playerFiles,
    embed: (id) => `https://www.xnxx.com/embedframe/${id}`,
  }),
  tube({
    domain: "xhamster.com",
    pattern: /^\/videos\/.*-(xh[A-Za-z0-9]+|\d+)$/,
    feed: (q, page) => (q ? `/search/${q}?sort=newest&page=${page + 1}` : `/newest/${page + 1}`),
    streams: xhamsterStreams,
    files: xhamsterFiles,
    embed: (id) => `https://xhamster.com/embed/${id}`,
  }),
  {
    domain: "shorts.xxx",
    // Only short clips, so it is not listed. Saved and shared ones still play.
    feed: () => [],
    parse: parseInlineVideos,
    streams: postStreams,
    files: postStreams,
  },
  // Text stories / JavaScript-only site: nothing here can be listed as a video.
  { domain: "desitales2.com", feed: () => [], parse: () => [] },
  { domain: "fikfap.com", feed: () => [], parse: () => [] },
];

const siteFor = (url) => SITES.find((s) => hostIs(url, s.domain));

module.exports = { siteFor };
