const cheerio = require("cheerio");
const { siteFor } = require("./sites");
const timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 12000);

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/122.0.0.0 Mobile Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ct = response.headers.get("content-type") || "";
    if (!ct.includes("text/html") && !ct.includes("application/xhtml")) {
      throw new Error(`Not HTML (${ct.split(";")[0] || "unknown"})`);
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

function getLinks(html, pageUrl, source, query) {
  const $ = cheerio.load(html);
  const out = [];
  const q = String(query || "").toLowerCase();
  $("a[href]").each((_, el) => {
    const title = ($(el).text() || $(el).attr("title") || $(el).find("img").attr("alt") || "")
      .replace(/\s+/g, " ")
      .trim();
    const href = $(el).attr("href");
    if (!title || !href) return;
    let url;
    try { url = new URL(href, pageUrl).href; } catch { return; }
    if (!/^https?:/.test(url)) return;
    if (q && !(title.toLowerCase().includes(q) || url.toLowerCase().includes(q))) return;
    const img = $(el).find("img").first();
    let rawImg = img.attr("data-src") || img.attr("data-original") || img.attr("data-lazy-src")
      || img.attr("data-thumb") || img.attr("data-poster") || img.attr("src") || "";
    if (!rawImg || /^data:image/i.test(rawImg)) {
      const srcset = img.attr("srcset") || img.attr("data-srcset") || "";
      if (srcset) rawImg = srcset.split(",")[0].trim().split(/\s+/)[0] || "";
    }
    if (!rawImg) {
      const bg = $(el).attr("style") || $(el).find("[style*='background']").attr("style") || "";
      const bgMatch = bg.match(/url\(['"]?([^'")]+)['"]?\)/i);
      if (bgMatch) rawImg = bgMatch[1];
    }
    let poster = "";
    if (rawImg && !/^data:image/i.test(rawImg)) {
      try { poster = new URL(rawImg, pageUrl).href; } catch {}
    }
    out.push({ title: title.slice(0, 120), url, poster, source: source.domain, sourceId: source.id });
  });
  return out;
}

function isShortPreviewUrl(url) {
  return /(?:preview|trailer|teaser|sample|thumb|thumbnail|intro[-_]?loop|banner|promo|ad[_-]|doubleclick|googlesyndication|logo\.mp4|bg\.mp4)/i.test(url);
}

function scoreVideoCandidate(v) {
  let score = 0;
  const u = String(v.url || "").toLowerCase();
  if (v.isM3U8 || u.includes(".m3u8")) score += 50; // HLS is almost always the full stream
  if (/1080|720|master|index\.m3u8|playlist\.m3u8/i.test(u)) score += 25;
  if (/mp4/i.test(u)) score += 15;
  if (isShortPreviewUrl(u)) score -= 80;
  return score;
}

function extractMediaFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const videos = [];
  const embeds = [];
  const seen = new Set();

  const addVideo = (raw, type) => {
    if (!raw) return;
    const cleaned = String(raw).replace(/\\\//g, "/").replace(/&amp;/g, "&").trim();
    let url;
    try { url = new URL(cleaned, pageUrl).href; } catch { return; }
    if (!/^https?:/.test(url) || seen.has(url)) return;
    seen.add(url);
    videos.push({
      url,
      type: type || (url.includes(".m3u8") ? "hls" : "mp4"),
      isM3U8: url.includes(".m3u8"),
      isPreview: isShortPreviewUrl(url),
    });
  };

  const addEmbed = (raw) => {
    if (!raw) return;
    const cleaned = String(raw).replace(/\\\//g, "/").replace(/&amp;/g, "&").trim();
    let url;
    try { url = new URL(cleaned, pageUrl).href; } catch { return; }
    if (!/^https?:/.test(url) || seen.has(url)) return;
    if (/googlesyndication|doubleclick|googletagmanager|facebook\.com\/plugins|twitter\.com\/widgets/i.test(url)) return;
    seen.add(url);
    embeds.push({ url });
  };

  // Standard HTML video / iframe tags & lazy-load attributes
  $("video source[src], video[src], video[data-src]").each((_, el) => {
    addVideo($(el).attr("src") || $(el).attr("data-src"));
  });
  $("meta[property='og:video'], meta[property='og:video:url'], meta[property='og:video:secure_url']").each((_, el) => {
    const c = $(el).attr("content");
    if (/\.(m3u8|mp4)/i.test(c || "")) addVideo(c);
    else addEmbed(c);
  });
  $("iframe[src], iframe[data-src], iframe[data-lazy-src], [data-embed], [data-video], [data-iframe], [data-url]").each((_, el) => {
    const val = $(el).attr("src") || $(el).attr("data-src") || $(el).attr("data-lazy-src")
      || $(el).attr("data-embed") || $(el).attr("data-video") || $(el).attr("data-iframe") || $(el).attr("data-url");
    if (!val) return;
    if (/\.(m3u8|mp4)(\?|$)/i.test(val)) addVideo(val);
    else if (/embed|player|watch|stream|play|vid/i.test(val)) addEmbed(val);
  });

  // Scan scripts/HTML for escaped or plain .m3u8 / .mp4 URLs
  const unescapedHtml = html.replace(/\\\//g, "/");
  const directRegex = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
  let m;
  while ((m = directRegex.exec(unescapedHtml)) !== null) {
    addVideo(m[0]);
    if (videos.length >= 25) break;
  }

  // Sort so full HLS/HD videos are always first and short preview clips are last
  videos.sort((a, b) => scoreVideoCandidate(b) - scoreVideoCandidate(a));

  return {
    title: $("title").first().text().trim(),
    videos,
    embeds,
    playable: videos.length > 0 || embeds.length > 0,
  };
}

// Collect videos from a known site's listing pages.
async function listSiteVideos(site, source, pages) {
  const results = await Promise.allSettled(
    pages.map(async (pageUrl) => site.parse(await fetchHtml(pageUrl), pageUrl))
  );
  const items = results
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .map((v) => ({ ...v, source: source.domain, sourceId: source.id }));
  return [...new Map(items.map((x) => [x.url, x])).values()].slice(0, 80);
}

async function searchSingleSource(source, query) {
  const site = siteFor(source.baseUrl);
  if (site) return listSiteVideos(site, source, site.search(source.baseUrl, query));
  const candidates = [
    `${source.baseUrl}/?s=${encodeURIComponent(query)}`,
    `${source.baseUrl}/search?q=${encodeURIComponent(query)}`,
    source.baseUrl,
  ];
  let lastErr = null;
  for (const url of candidates) {
    try {
      const html = await fetchHtml(url);
      const links = getLinks(html, url, source, query).slice(0, 20);
      if (links.length > 0) return links;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) {
    return [{ title: `Fetch error: ${lastErr.message}`, url: source.baseUrl, source: source.domain, sourceId: source.id, error: true }];
  }
  return [];
}

function scoreResult(item, query, country) {
  if (item.error) return -100;
  let score = 0;
  const title = String(item.title || "").toLowerCase();
  const url = String(item.url || "").toLowerCase();
  const domain = String(item.source || "").toLowerCase();
  const q = String(query || "").toLowerCase().trim();
  const words = q.split(/\s+/).filter(Boolean);

  if (q && title === q) score += 60;
  else if (q && title.startsWith(q)) score += 45;
  else if (q && title.includes(q)) score += 35;

  for (const w of words) {
    if (title.includes(w)) score += 10;
    if (url.includes(w)) score += 5;
  }

  if (item.poster) score += 12;
  if (/episode|ep[-_\s]?\d|watch|movie|video|hd|1080|720|hindi|dub/i.test(title + " " + url)) score += 15;
  if (/\.m3u8|\.mp4/i.test(url)) score += 25;

  const c = String(country || "all").toLowerCase();
  if (c !== "all") {
    const hints = {
      in: [".in", "hindi", "india", "desi", "bolly", "tamil", "telugu"],
      jp: [".jp", "anime", "sub", "raw", "tokyo", "jp"],
      us: [".com", ".us", "english", "usa"],
      uk: [".uk", ".co.uk", "british"],
    };
    const keys = hints[c] || [c];
    if (keys.some((k) => domain.includes(k) || title.includes(k) || url.includes(k))) score += 20;
  }

  return score;
}

async function searchSources(sources, query, country = "all") {
  const all = await Promise.all(sources.map((s) => searchSingleSource(s, query)));
  const unique = [...new Map(all.flat().map((x) => [x.url, x])).values()];
  return unique
    .map((item) => ({ ...item, score: scoreResult(item, query, country) }))
    .sort((a, b) => b.score - a.score);
}

async function inspectPage(url, source) {
  const html = await fetchHtml(url);
  const $ = cheerio.load(html);
  const media = extractMediaFromHtml(html, url);
  return {
    source: source?.domain || "",
    url,
    title: $("title").first().text().trim(),
    description: $('meta[name="description"]').attr("content") || "",
    playable: media.playable,
    videos: media.videos,
    embeds: media.embeds,
    links: getLinks(html, url, source || { domain: new URL(url).hostname, id: "" }).slice(0, 60),
  };
}

async function extractPlayable(url) {
  const toSource = (u) => ({ url: u, type: u.includes(".m3u8") ? "hls" : "mp4", isM3U8: u.includes(".m3u8"), isPreview: false });
  if (/\.(mp4|m3u8)(\?|$)/i.test(url)) {
    return { url, title: "", playable: true, sources: [toSource(url)], embeds: [], embedUrl: "" };
  }
  const site = siteFor(url);
  if (site?.streams) {
    const embedUrl = site.embed(url);
    // If the page can't be read, the site's official embed player still works.
    const html = await fetchHtml(url).catch(() => "");
    const sources = site.streams(html).map(toSource);
    return { url, title: "", playable: Boolean(sources.length || embedUrl), sources, embeds: [], embedUrl };
  }
  const html = await fetchHtml(url);
  const media = extractMediaFromHtml(html, url);
  return {
    url,
    title: media.title,
    playable: media.playable,
    sources: media.videos,
    embeds: media.embeds,
    embedUrl: media.embeds[0]?.url || "",
  };
}

async function browseSingleSource(source) {
  const site = siteFor(source.baseUrl);
  if (site) return listSiteVideos(site, source, site.list(source.baseUrl));
  const candidates = [
    source.baseUrl,
    `${source.baseUrl}/?orderby=date`,
    `${source.baseUrl}/latest`,
    `${source.baseUrl}/page/2/`,
  ];
  const collected = [];
  await Promise.all(
    candidates.map(async (pageUrl) => {
      try {
        const html = await fetchHtml(pageUrl);
        const links = getLinks(html, pageUrl, source, "");
        for (const l of links) {
          const u = l.url.toLowerCase();
          const t = l.title.toLowerCase();
          if (t.length < 3) continue;
          if (/\/(login|signin|signup|register|privacy|terms|contact|about|dmca|faq|cookie|tag\/|category\/|author\/)/i.test(u)) continue;
          if (u === source.baseUrl || u === source.baseUrl + "/") continue;
          collected.push(l);
        }
      } catch {}
    })
  );
  return [...new Map(collected.map((x) => [x.url, x])).values()].slice(0, 80);
}

async function browseSources(sources, country = "all") {
  const all = await Promise.all(sources.map((s) => browseSingleSource(s)));
  const unique = [...new Map(all.flat().map((x) => [x.url, x])).values()];
  return unique
    .map((item) => ({ ...item, score: scoreResult(item, "", country) }))
    .sort((a, b) => b.score - a.score);
}

async function testSource(source, query = "video") {
  const start = Date.now();
  const result = {
    id: source.id,
    domain: source.domain,
    baseUrl: source.baseUrl,
    online: false,
    searchWorking: false,
    playWorking: false,
    matchCount: 0,
    videoCount: 0,
    embedCount: 0,
    latencyMs: 0,
    sampleResults: [],
    sampleMedia: null,
    error: null,
  };
  try {
    const homeHtml = await fetchHtml(source.baseUrl);
    result.online = true;
    const homeMedia = extractMediaFromHtml(homeHtml, source.baseUrl);
    result.videoCount = homeMedia.videos.length;
    result.embedCount = homeMedia.embeds.length;
    result.playWorking = homeMedia.playable;

    const matches = await searchSingleSource(source, query);
    const validMatches = matches.filter((m) => !m.error);
    result.matchCount = validMatches.length;
    result.searchWorking = validMatches.length > 0;
    result.sampleResults = validMatches.slice(0, 5);

    if (!result.playWorking && validMatches[0]?.url) {
      try {
        const play = await extractPlayable(validMatches[0].url);
        result.videoCount = play.sources.length;
        result.embedCount = play.embeds.length;
        result.playWorking = play.playable;
        result.sampleMedia = play;
      } catch {}
    } else if (homeMedia.playable) {
      result.sampleMedia = { url: source.baseUrl, sources: homeMedia.videos, embeds: homeMedia.embeds, embedUrl: homeMedia.embeds[0]?.url || "" };
    }
  } catch (e) {
    result.error = e.message;
  }
  result.latencyMs = Date.now() - start;
  return result;
}

module.exports = { searchSources, browseSources, inspectPage, extractPlayable, testSource };
