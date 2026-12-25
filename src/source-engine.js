const cheerio = require("cheerio");
const timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 12000);

async function fetchHtml(url) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent":"Mozilla/5.0 (compatible; VideoSourceHub/1.1)", "Accept":"text/html,application/xhtml+xml" }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!(response.headers.get("content-type") || "").includes("text/html")) throw new Error("Not an HTML page");
    return await response.text();
  } finally { clearTimeout(timer); }
}
function getLinks(html, pageUrl, source, query) {
  const $ = cheerio.load(html), out = [];
  $("a[href]").each((_, el) => {
    const title = ($(el).text() || $(el).attr("title") || "").replace(/\s+/g," ").trim();
    const href = $(el).attr("href");
    if (!title || !href) return;
    let url; try { url = new URL(href, pageUrl).href; } catch { return; }
    if (!/^https?:/.test(url)) return;
    if (query && !(title.toLowerCase().includes(query.toLowerCase()) || url.toLowerCase().includes(query.toLowerCase()))) return;
    out.push({ title, url, source:source.domain, sourceId:source.id });
  });
  return out;
}
async function searchSources(sources, query) {
  // Generic fallback scans each site's homepage links. It is not a site search API.
  const all = await Promise.all(sources.map(async s => {
    try { return getLinks(await fetchHtml(s.baseUrl), s.baseUrl, s, query).slice(0,20); }
    catch (e) { return [{ title:"Source fetch error: " + e.message, url:s.baseUrl, source:s.domain, sourceId:s.id, error:true }]; }
  }));
  return [...new Map(all.flat().map(x => [x.url,x])).values()];
}
async function inspectPage(url, source) {
  const html = await fetchHtml(url), $ = cheerio.load(html);
  return { source:source.domain, url, title:$("title").first().text().trim(), description:$('meta[name="description"]').attr("content") || "", links:getLinks(html,url,source).slice(0,100) };
}
module.exports = { searchSources, inspectPage };
