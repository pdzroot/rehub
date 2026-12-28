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
  return [...new Map(items.map((x) => [x.url, x])).values()].slice(0, 150);
}

async function searchSingleSource(source, query) {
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

async function extractPlayable(url) {
  const toSource = (u) => ({ url: u, type: u.includes(".m3u8") ? "hls" : "mp4", isM3U8: u.includes(".m3u8"), isPreview: false });
  if (/\.(mp4|m3u8)(\?|$)/i.test(url)) {
    return { url, title: "", playable: true, sources: [toSource(url)], embeds: [], embedUrl: "" };
  }
  const site = siteFor(url);
  if (site?.streams) {
    const embedUrl = site.embed?.(url) || "";
    // If the page can't be read, the site's official embed player still works.
    const html = await fetchHtml(url).catch(() => "");
    const sources = site.streams(html, url).map(toSource);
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

// Anything suggesting a minor is never searched for or listed.
const BLOCKED = /\b(school[ -]?girls?|school uniform|teen(s|age|ager|agers)?|child(ren)?|kids?|minors?|under[ -]?age[d]?|pre[ -]?teens?|loli(ta)?|jailbait|([1-9]|1[0-7])[ -]?(yo|yrs?|years?[ -]old))\b|स्कूल/i;
const isBlocked = (text) => BLOCKED.test(String(text).replace(/[-_+%]+/g, " "));

// One page from every source, taking turns so each site's newest come first.
// Sites without their own rule only have a first page.
async function searchSources(sources, query, page = 0) {
  if (isBlocked(query)) return [];
  const lists = await Promise.all(sources.map((s) => {
    const site = siteFor(s.baseUrl);
    if (site) return listSiteVideos(site, s, site.feed(s.baseUrl, query, page));
    if (page) return [];
    return query ? searchSingleSource(s, query) : browseSingleSource(s);
  }));
  const mixed = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length) mixed.push(l[i]);
  }
  const allowed = mixed.filter((x) => !isBlocked(x.title) && !isBlocked(x.url));
  return [...new Map(allowed.map((x) => [x.url, x])).values()];
}

const browseSources = (sources, page = 0) => searchSources(sources, "", page);

// MP4 files of a video, best quality first. Only known sites, so the server
// can't be used as an open proxy.
async function resolveFiles(url) {
  const site = siteFor(url);
  if (!site?.files) return [];
  return site.files(await fetchHtml(url), url);
}

async function resolveDownload(url) {
  return (await resolveFiles(url))[0] || "";
}

module.exports = { searchSources, browseSources, extractPlayable, resolveDownload, resolveFiles };
