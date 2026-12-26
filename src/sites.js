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
  $("video[poster]").each((_, el) => {
    const src = $(el).find("source[src]").attr("src") || $(el).attr("src");
    if (!src) return;
    const user = ($(el).nextAll(".inbox").first().find("a[href^='/user/']").attr("href") || "").split("/")[2];
    out.push({
      url: new URL(src, pageUrl).href,
      title: user ? `@${user}` : "Short video",
      poster: new URL($(el).attr("poster"), pageUrl).href,
    });
  });
  return out;
}

// xvideos and xnxx share the same player script.
function html5playerStreams(html) {
  return ["HLS", "UrlHigh", "UrlLow"]
    .map((k) => html.match(new RegExp(`html5player\\.setVideo${k}\\('([^']+)'\\)`))?.[1])
    .filter(Boolean);
}

const xhamsterStreams = (html) =>
  [...html.replace(/\\\//g, "/").matchAll(/https:\/\/[^"'\s<>]+?\.m3u8[^"'\s<>]*/g)].map((m) => m[0]).slice(0, 1);

const tube = ({ domain, pattern, pages, search, streams, embed }) => ({
  domain,
  list: (base) => pages.map((p) => base + p),
  search: (base, q) => [base + search(encodeURIComponent(q))],
  parse: (html, pageUrl) => parseVideoAnchors(html, pageUrl, pattern),
  streams,
  embed: (url) => {
    const id = new URL(url).pathname.match(pattern)?.[1];
    return id ? embed(id) : "";
  },
});

const SITES = [
  tube({
    domain: "xvideos.com",
    pattern: /^\/video\.?([a-z0-9]+)\//,
    pages: ["/", "/new/1", "/new/2"],
    search: (q) => `/?k=${q}`,
    streams: html5playerStreams,
    embed: (id) => `https://www.xvideos.com/embedframe/${id}`,
  }),
  tube({
    domain: "xnxx.com",
    pattern: /^\/video-([a-z0-9]+)\//,
    pages: ["/best", "/hits", "/todays-selection"],
    search: (q) => `/search/${q}`,
    streams: html5playerStreams,
    embed: (id) => `https://www.xnxx.com/embedframe/${id}`,
  }),
  tube({
    domain: "xhamster.com",
    pattern: /^\/videos\/.*-(xh[A-Za-z0-9]+|\d+)$/,
    pages: ["/", "/newest", "/newest/2", "/newest/3", "/best", "/best/weekly", "/best/monthly"],
    search: (q) => `/search/${q}`,
    streams: xhamsterStreams,
    embed: (id) => `https://xhamster.com/embed/${id}`,
  }),
  {
    domain: "shorts.xxx",
    list: (base) => [base + "/", base + "/newest/", base + "/popular/"],
    search: (base, q) => [base + `/?search=${encodeURIComponent(q)}`],
    parse: parseInlineVideos,
  },
  // Text stories / JavaScript-only site: nothing here can be listed as a video.
  { domain: "desitales2.com", list: () => [], search: () => [], parse: () => [] },
  { domain: "fikfap.com", list: () => [], search: () => [], parse: () => [] },
];

const siteFor = (url) => SITES.find((s) => hostIs(url, s.domain));

module.exports = { siteFor };
