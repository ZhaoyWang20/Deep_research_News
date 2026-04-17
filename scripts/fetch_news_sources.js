#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

async function fetchText(url) {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 OpenClaw/NewsFetcher',
      'accept': 'text/html,application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

function decodeEntities(s) {
  return (s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function stripTags(s) {
  return decodeEntities(s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRss(xml, limit = 15) {
  const items = [];
  const entryRegex = /<(item|entry)\b[\s\S]*?<\/\1>/gi;
  const entries = xml.match(entryRegex) || [];
  for (const raw of entries) {
    const title = stripTags((raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [,''])[1]);
    let link = '';
    const atomHref = raw.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>(?:<\/link>)?/i);
    const textLink = raw.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const guid = raw.match(/<guid\b[^>]*>([\s\S]*?)<\/guid>/i);
    link = stripTags(atomHref ? atomHref[1] : (textLink ? textLink[1] : (guid ? guid[1] : '')));
    if (!title) continue;
    items.push({ title, link });
    if (items.length >= limit) break;
  }
  return items;
}

function parseHtml(html, limit = 15) {
  const text = stripTags(html);
  const lines = text.split(/(?<=[。！？.!?])\s+|\s{2,}/).map(s => s.trim()).filter(Boolean);
  const uniq = [];
  const seen = new Set();
  for (const line of lines) {
    if (line.length < 12 || line.length > 120) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    uniq.push({ title: line, link: '' });
    if (uniq.length >= limit) break;
  }
  return uniq;
}

function parseSinaRoll(jsonText, limit = 15) {
  const obj = JSON.parse(jsonText);
  const arr = (((obj || {}).result || {}).data || []).slice(0, limit);
  return arr.map(x => ({
    title: (x.title || '').trim(),
    link: x.url || '',
    intro: x.intro || '',
    ctime: x.ctime || ''
  })).filter(x => x.title);
}

function dynamicLimit(group, entry) {
  if (typeof entry.limit === 'number') return entry.limit;
  if (group === 'weibo') return 20;
  if (group === 'china_macro') return 20;
  return 15;
}

async function fetchViaMcp(url, limit = 15) {
  let server, browser;
  try {
    server = await chromium.launchServer({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
    browser = await chromium.connect(server.wsEndpoint());
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(3500);
    let items;
    if (/weibo\.com\/hot\/search/.test(url)) {
      items = await page.evaluate((maxItems) => {
        const out = [];
        const seen = new Set();
        const anchors = Array.from(document.querySelectorAll('a[href]'));
        for (const a of anchors) {
          const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const href = a.href || a.getAttribute('href') || '';
          if (!title || !href) continue;
          if (!/s\.weibo\.com\/weibo/.test(href)) continue;
          if (['热门推荐','热门榜单','我的','热搜','文娱','生活','社会'].includes(title)) continue;
          const key = title + '|' + href;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ title, link: href });
          if (out.length >= maxItems) break;
        }
        return out;
      }, limit);
    } else {
      items = await page.evaluate((maxItems) => {
        const norm = (u) => {
          if (!u) return '';
          if (u.startsWith('//')) return 'https:' + u;
          if (u.startsWith('/')) return location.origin + u;
          return u;
        };
        const anchors = Array.from(document.querySelectorAll('a[href]'));
        const out = [];
        const seen = new Set();
        for (const a of anchors) {
          const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const href = norm(a.getAttribute('href') || '');
          if (!title || title.length < 8 || title.length > 140) continue;
          if (!href || href.startsWith('javascript:')) continue;
          const key = title + '|' + href;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ title, link: href });
          if (out.length >= maxItems) break;
        }
        return out;
      }, limit);
    }
    await ctx.close();
    await browser.close();
    await server.kill();
    return items;
  } catch (e) {
    try { if (browser) await browser.close(); } catch {}
    try { if (server) await server.kill(); } catch {}
    throw e;
  }
}

function filterMfaItems(items) {
  return items.filter(x => /（20\d{2}-\d{2}-\d{2}）$/.test(x.title) && /mfa\.gov\.cn/.test(x.link)).slice(0, 15);
}

function filterStateItems(items) {
  return items.filter(x => /state\.gov/.test(x.link) && x.title.length >= 10).slice(0, 15);
}

function filterWeiboItems(items) {
  const blocked = new Set(['热门推荐','热门榜单','我的','热搜','文娱','生活','社会']);
  return items.filter(x => /s\.weibo\.com\/weibo/.test(x.link) && x.title.length >= 2 && !blocked.has(x.title)).slice(0, 20);
}

async function main() {
  const configPath = process.argv[2] || path.resolve(__dirname, '..', 'config', 'news_sources.json');
  const outPath = process.argv[3] || path.resolve(__dirname, '..', 'output', 'news_sources_snapshot.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const out = { fetchedAt: new Date().toISOString(), filters: config.filters || {}, sources: [] };
  for (const [group, entries] of Object.entries(config.sources || {})) {
    for (const entry of entries) {
      const rec = { group, ...entry, ok: false, items: [], error: null };
      try {
        const limit = dynamicLimit(group, entry);
        if (entry.kind === 'mcp-browser') {
          let items = await fetchViaMcp(entry.url, limit * 3);
          if (entry.id === 'mfa') items = filterMfaItems(items);
          if (entry.id === 'state') items = filterStateItems(items);
          if (entry.id === 'weibo_hot') items = filterWeiboItems(items);
          rec.items = items.slice(0, limit);
          rec.ok = rec.items.length > 0;
          if (!rec.ok) rec.error = 'MCP fetch returned no usable items';
        } else {
          const body = await fetchText(entry.url);
          if (/Sina Visitor System/i.test(body)) {
            throw new Error('Blocked by Weibo visitor wall (Sina Visitor System); anonymous fetch cannot read hot search page.');
          }
          rec.ok = true;
          if (entry.kind === 'json-api' || entry.type === 'json-api') {
            rec.items = parseSinaRoll(body, limit);
          } else {
            rec.items = entry.type === 'rss' ? parseRss(body, limit) : parseHtml(body, limit);
          }
          if (!rec.items.length) {
            rec.ok = false;
            rec.error = 'Parsed successfully but produced no usable items';
          }
        }
      } catch (e) {
        rec.error = String(e.message || e);
      }
      out.sources.push(rec);
    }
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({
    ok: true,
    out: outPath,
    sources: out.sources.length,
    okSources: out.sources.filter(s => s.ok).length,
    failedSources: out.sources.filter(s => !s.ok).map(s => ({ name: s.name, error: s.error }))
  }, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
