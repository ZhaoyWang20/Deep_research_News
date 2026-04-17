#!/usr/bin/env node
/**
 * 林影研报 · 新闻获取脚本 v5
 * 平台：B站/百度/知乎(Playwright) + Google/Bing News Search(中英补充) + 多家媒体RSS + 社媒RSS
 * v5: 修CDATA解析 + 增加公共搜索新闻源 + 保留原有可用源 + 输出手动登录清单
 */
const { chromium } = require('playwright');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const path = require('path');

function cleanSummaryText(s, maxLen) {
  s = String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(这篇报道|本文|这则新闻|该报道)(主要)?(讲述|围绕|关于)[:：]?/, '');
  s = s.replace(/^主要(讲述|围绕|关于)[:：]?/, '');
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen - 1) + '…';
  return s;
}

function htmlDecodeBasic(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

function compactQueryText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isBadSummary(summary, title) {
  const s = cleanSummaryText(summary || '', 200);
  const t = cleanSummaryText(title || '', 200);
  if (!s || s.length < 12) return true;
  if (/^(这篇报道|本文|这则新闻|该报道|主要)(讲述|围绕|关于)/.test(s)) return true;
  if (/^(该时间窗内的台词主要围绕|主要围绕)/.test(s)) return true;
  if (/^["“”'‘’\-–—,:：;；.!?？]+$/.test(s)) return true;
  if (t && (s === t || s.includes(t.slice(0, Math.min(18, t.length))))) return true;
  return false;
}
const http = require('http');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '../../..');

function getHongKongDate(input) {
  const base = input ? new Date(input) : new Date();
  if (!base || Number.isNaN(base.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(base);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function loadOpenClawBrowserConfig() {
  const openClawConfigPath = process.env.LINYING_BROWSER_CONFIG_PATH || path.join(os.homedir(), '.openclaw', 'openclaw.json');
  const fallback = {
    executablePath: process.env.LINYING_BROWSER_EXECUTABLE_PATH || '/opt/google/chrome/chrome',
    cdpPort: parseInt(process.env.LINYING_BROWSER_CDP_PORT || '18800', 10) || 18800,
    userDataDir: process.env.LINYING_BROWSER_USER_DATA_DIR || path.join(os.homedir(), '.openclaw', 'browser', 'openclaw', 'user-data'),
    profileDirectory: process.env.LINYING_BROWSER_PROFILE_DIR || 'Default'
  };
  try {
    const cfg = JSON.parse(fs.readFileSync(openClawConfigPath, 'utf8'));
    const browser = cfg.browser || {};
    const profileName = browser.defaultProfile || 'openclaw';
    const profile = ((browser.profiles || {})[profileName]) || ((browser.profiles || {}).openclaw) || {};
    return {
      executablePath: browser.executablePath || fallback.executablePath,
      cdpPort: profile.cdpPort || fallback.cdpPort,
      userDataDir: profile.userDataDir || fallback.userDataDir,
      profileDirectory: profile.profileDirectory || fallback.profileDirectory
    };
  } catch {
    return fallback;
  }
}

const OUT = process.argv[2] || path.join(ROOT, 'data', 'hotspot_news', 'latest.json');
const MIN_SCORE = 0.24;  // 降低阈值，英文关键词命中率偏低
const MAX_DEEP = Math.max(20, parseInt(process.env.LINYING_NEWS_MAX_DEEP || '20', 10) || 20);
const SUMMARY_BACKFILL_LIMIT = Math.max(0, parseInt(process.env.LINYING_NEWS_SUMMARY_BACKFILL_LIMIT || '0', 10) || 0);
const SEARCH_LOOKBACK_DAYS = Math.max(1, parseInt(process.env.LINYING_NEWS_SEARCH_LOOKBACK_DAYS || '3', 10) || 3);
const SUM_KEY = process.env.MINIMAX_API_KEY || process.env.LINYING_SUMMARY_API_KEY || '';
const SUM_MODEL = process.env.LINYING_SUMMARY_MODEL || 'MiniMax-M2.7';
const SUMMARY_BASE_URL = new URL(process.env.LINYING_SUMMARY_BASE_URL || 'https://api.minimaxi.com/anthropic/v1/messages');
const SUM_HOST = SUMMARY_BASE_URL.hostname;
const SUM_PORT = Number(SUMMARY_BASE_URL.port || (SUMMARY_BASE_URL.protocol === 'https:' ? 443 : 80));
const SUM_PATH = `${SUMMARY_BASE_URL.pathname}${SUMMARY_BASE_URL.search || ''}`;
const SUMMARY_TRANSPORT = SUMMARY_BASE_URL.protocol === 'https:' ? https : http;
const TRANSLATE_CACHE = new Map();
const OPENCLAW_BROWSER = loadOpenClawBrowserConfig();
const OPENCLAW_CDP_PORT = OPENCLAW_BROWSER.cdpPort;
const OPENCLAW_CHROME_PATH = OPENCLAW_BROWSER.executablePath;
const OPENCLAW_USER_DATA_DIR = OPENCLAW_BROWSER.userDataDir;
const OPENCLAW_PROFILE_DIR = OPENCLAW_BROWSER.profileDirectory;
const DEVTOOLS_ACTIVE_PORT_FILE = path.join(OPENCLAW_USER_DATA_DIR, 'DevToolsActivePort');
const PREFER_HEADLESS_BROWSER = !/^(0|false|no|off)$/i.test(String(process.env.LINYING_HEADLESS || '1'));
const OPTIONAL_RSS_HOSTS = new Set(['nitter.net']);
const EXCLUDED_NEWS_PUBLISHER_PATTERNS = [/\bbloomberg\b/i];
const RETRYABLE_DEEP_HOSTS = new Set([
  'bilibili.com', 'www.bilibili.com', 'b23.tv',
  'cnn.com', 'www.cnn.com', 'edition.cnn.com',
  'npr.org', 'www.npr.org'
]);
const ENGLISH_SEARCH_QUERIES = [
  'world politics',
  'global conflict',
  'US politics',
  'South Korea',
  'Japan politics economy',
  'AI technology'
];
const CHINESE_SEARCH_QUERIES = [
  '国际局势',
  '中国 社会 热点',
  '韩国 热点',
  '日本 经济',
  'AI 科技'
];
const ENGLISH_SEARCH_ENGINES = ['google', 'bing'];
const PUBLIC_SEARCH_LOCALES = {
  en: { lang: 'en', locale: 'en-US', google: { hl: 'en-US', gl: 'US', ceid: 'US:en' } },
  zh: { lang: 'zh', locale: 'zh-CN', google: { hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans' } }
};
const EASY_ENGLISH_RSS_FEEDS = [
  ['AlJazeera', 'https://www.aljazeera.com/xml/rss/all.xml'],
  ['NHK World', 'https://www3.nhk.or.jp/rss/news/cat0.xml'],
  ['Yonhap', 'https://en.yna.co.kr/RSS/news.xml']
];
const LEGACY_ENGLISH_RSS_FEEDS = [
  ['BBC', 'https://feeds.bbci.co.uk/news/world/rss.xml'],
  ['NPR', 'https://feeds.npr.org/1001/rss.xml'],
  ['Guardian', 'https://www.theguardian.com/world/rss?outputType=amp'],
  ['CNN', 'http://rss.cnn.com/rss/edition_world.rss']
];
const OPTIONAL_SOCIAL_RSS_FEEDS = [
  ['Trump (X)', 'https://nitter.net/realDonaldTrump/rss'],
  ['WhiteHouse (X)', 'https://nitter.net/POTUS/rss'],
  ['FoxNews (X)', 'https://nitter.net/FoxNews/rss'],
  ['SecDef (X)', 'https://nitter.net/SecDef/rss']
];

function hostnameFromUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function safeDecodeUrl(rawUrl) {
  try {
    return decodeURIComponent(String(rawUrl || ''));
  } catch {
    return String(rawUrl || '');
  }
}

function titlePublisherHint(title) {
  const cleanTitle = compactQueryText(title || '');
  if (!cleanTitle.includes(' - ')) return '';
  return compactQueryText(cleanTitle.split(' - ').slice(-1)[0]);
}

function isExcludedPublisherText(text) {
  const raw = compactQueryText(text || '');
  if (!raw) return false;
  return EXCLUDED_NEWS_PUBLISHER_PATTERNS.some(pattern => pattern.test(raw));
}

function isExcludedNewsItem(item) {
  const rawUrl = String(item && (item.url || item.link) || '');
  const decodedUrl = safeDecodeUrl(rawUrl).toLowerCase();
  const host = hostnameFromUrl(rawUrl);
  const platform = compactQueryText(item && item.platform || '').toLowerCase();
  const publisher = compactQueryText((item && item.publisher) || (item && item.source) || '');
  const publisherHint = titlePublisherHint(item && item.title || '');
  return host.includes('bloomberg')
    || decodedUrl.includes('bloomberg.com')
    || platform === 'bloomberg'
    || isExcludedPublisherText(publisher)
    || isExcludedPublisherText(publisherHint);
}

function isOptionalRssUrl(rawUrl) {
  return OPTIONAL_RSS_HOSTS.has(hostnameFromUrl(rawUrl));
}

function isRetryableDeepUrl(rawUrl) {
  return RETRYABLE_DEEP_HOSTS.has(hostnameFromUrl(rawUrl));
}

function blockedReasonLabel(reason) {
  if (reason === 'connection_closed') return '连接异常页';
  if (reason === 'anti_bot') return '反爬验证页';
  if (reason === 'captcha') return '验证码页';
  if (reason === 'login_wall') return '登录/订阅墙';
  if (reason === 'empty_page') return '空白页';
  return reason || '阻断页';
}

function detectBlockedPageState(meta) {
  const title = cleanSummaryText(meta && meta.title || '', 200);
  const text = cleanSummaryText(meta && meta.text || '', 800);
  const html = String(meta && meta.html || '').slice(0, 5000);
  const hay = [title, text, html].join(' ').toLowerCase();

  if (!title && !text && !html.trim()) return 'empty_page';
  if (/this site can.?t be reached|err_connection_closed|unexpectedly closed the connection|check your internet connection|allow chrome to access the network|unknown error/i.test(hay)) {
    return 'connection_closed';
  }
  if (/are you a robot|unusual activity from your computer network|not a robot|attention required|perimeterx|px-captcha|cf-challenge|challenge-platform/i.test(hay)) {
    return 'anti_bot';
  }
  if (/验证码_哔哩哔哩|risk-captcha|安全验证|请完成验证|点击按钮进行验证|行为验证/i.test(hay)) {
    return 'captcha';
  }
  if (/sign in to continue|log in to continue|subscribe now to continue|create a free account to continue|already a subscriber|continue reading|subscribe to read/i.test(hay)) {
    return 'login_wall';
  }
  if (!title && !text.trim()) return 'empty_page';
  return '';
}

function hasChineseText(s) {
  return /[\u4e00-\u9fa5]/.test(String(s || ''));
}

function looksLikeModelMeta(s) {
  const t = cleanSummaryText(s || '', 200);
  if (!t) return true;
  if (/^(好的|当然|以下|下面|让我|我会|我需要|总结如下|摘要如下|JSON|抱歉|对不起)/i.test(t)) return true;
  if (/^(title|summary|people|numbers)\s*[:：]/i.test(t)) return true;
  return /(请提供|没有提供|不要输出|只输出|思考过程|推理过程|summary|people|numbers)/i.test(t);
}

function isUsableChineseSummary(summary, title) {
  const s = cleanSummaryText(summary || '', 120);
  if (!hasChineseText(s)) return false;
  if (isBadSummary(s, title)) return false;
  if (looksLikeModelMeta(s)) return false;
  return true;
}

function isFallbackSummary(summary) {
  return /^该新闻聚焦[“"]/.test(cleanSummaryText(summary || '', 120));
}

function normalizeTitleKey(title) {
  return cleanSummaryText(title || '', 80).toLowerCase();
}

function parseJsonBody(raw) {
  try {
    return JSON.parse(String(raw || ''));
  } catch {
    return null;
  }
}

function buildChineseFallback(item, rawText) {
  const title = cleanSummaryText(item.title || '', 60) || '该新闻';
  const zhDesc = cleanSummaryText(item.desc || '', 60);
  if (hasChineseText(zhDesc) && !isBadSummary(zhDesc, item.title)) {
    return cleanSummaryText(zhDesc, 80);
  }
  const numbers = [...new Set((String(rawText || item.desc || '').match(/\b(?:US\$|\$)?\d[\d,.:/-]*(?:\.\d+)?(?:%|万|亿|million|billion|trillion|people|votes|years|days|hours)?\b/gi) || []))].slice(0, 2);
  const numberPart = numbers.length ? `，涉及${numbers.join('、')}` : '';
  return cleanSummaryText(`该新闻聚焦“${title}”${numberPart}，更具体细节请查看原文链接。`, 90);
}

function parseJsonFromRaw(raw) {
  const text = String(raw || '')
    .replace(/^\s*```json\s*/i, '')
    .replace(/^\s*```\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const arrMatch = text.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try { return JSON.parse(arrMatch[0]); } catch {}
  }
  const objMatch = text.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try { return JSON.parse(objMatch[0]); } catch {}
  }
  return null;
}

function extractContentCandidates(payload) {
  const out = [];
  if (typeof payload === 'string') out.push(payload.trim());
  if (payload && typeof payload.raw === 'string') out.push(payload.raw.trim());
  if (!payload || !Array.isArray(payload.content)) return out;
  for (const block of payload.content) {
    if (block && block.type === 'text' && block.text) out.push(String(block.text).trim());
  }
  for (const block of payload.content) {
    if (block && block.type === 'thinking' && block.thinking) out.push(String(block.thinking).trim());
  }
  return out.filter(Boolean);
}

function extractThinkingSummary(raw, title) {
  const lines = String(raw || '').split(/\n+/).map(x => x.trim()).filter(Boolean);
  let subject = '';
  let action = '';
  let object = '';
  let detail = '';
  let number = '';
  for (const line of lines) {
    const cleaned = line.replace(/^[-*•]\s*/, '');
    let m = cleaned.match(/^主体[:：]\s*(.+)$/);
    if (m) { subject = cleanSummaryText(m[1], 40); continue; }
    m = cleaned.match(/^动作[:：]\s*(.+)$/);
    if (m) { action = cleanSummaryText(m[1], 30); continue; }
    m = cleaned.match(/^对象[:：]\s*(.+)$/);
    if (m) { object = cleanSummaryText(m[1], 30); continue; }
    m = cleaned.match(/^(关键信息|结果|影响)[:：]\s*(.+)$/);
    if (m && !detail) { detail = cleanSummaryText(m[2], 50); continue; }
    m = cleaned.match(/^(原因\/背景|原因|背景)[:：]\s*(.+)$/);
    if (m && !detail) { detail = '因' + cleanSummaryText(m[2], 40).replace(/^因/, ''); continue; }
    m = cleaned.match(/^数字[:：]\s*(.+)$/);
    if (m) { number = cleanSummaryText(m[1], 20); continue; }
  }
  const parts = [];
  if (subject && action) parts.push(subject + action + (object || ''));
  else if (subject) parts.push(subject);
  if (detail) parts.push(detail);
  if (number) parts.push('涉及' + number);
  const summary = cleanSummaryText(parts.join('，'), 100);
  return isUsableChineseSummary(summary, title) ? summary : '';
}

function extractSummaryFromRaw(raw, title) {
  const parsed = parseJsonFromRaw(raw);
  if (parsed && !Array.isArray(parsed)) {
    const summary = cleanSummaryText(parsed.summary || parsed.text || '', 100);
    if (isUsableChineseSummary(summary, title)) {
      return {
        summary,
        people: Array.isArray(parsed.people) ? parsed.people.slice(0, 5) : [],
        numbers: Array.isArray(parsed.numbers) ? parsed.numbers.slice(0, 5) : []
      };
    }
  }
  const summaryMatch = String(raw || '').match(/"summary"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
  if (summaryMatch) {
    const summary = cleanSummaryText(summaryMatch[1].replace(/\\"/g, '"').replace(/\\n/g, ' '), 100);
    if (isUsableChineseSummary(summary, title)) return { summary, people: [], numbers: [] };
  }
  const firstLine = cleanSummaryText(
    (String(raw || '').split(/\n+/).map(x => x.trim()).find(Boolean) || '').replace(/^(摘要|总结|summary)\s*[:：-]?\s*/i, ''),
    100
  );
  if (isUsableChineseSummary(firstLine, title)) return { summary: firstLine, people: [], numbers: [] };
  const thinkingSummary = extractThinkingSummary(raw, title);
  if (thinkingSummary) return { summary: thinkingSummary, people: [], numbers: [] };
  return null;
}

function extractSummaryFromPayload(payload, title) {
  const candidates = extractContentCandidates(payload);
  for (const raw of candidates) {
    const parsed = extractSummaryFromRaw(raw, title);
    if (parsed) return parsed;
  }
  return null;
}

function extractBatchSummariesFromPayload(payload, items) {
  const itemByIndex = new Map(items.map((item, idx) => [idx + 1, item]));
  for (const raw of extractContentCandidates(payload)) {
    const parsed = parseJsonFromRaw(raw);
    if (!Array.isArray(parsed)) continue;
    const out = [];
    for (const entry of parsed) {
      const idx = Number(entry && entry.index);
      const item = itemByIndex.get(idx);
      const summary = cleanSummaryText(entry && entry.summary || '', 60);
      if (!item || !isUsableChineseSummary(summary, item.title)) continue;
      out.push({
        index: idx,
        title: item.title || '',
        summary
      });
    }
    if (out.length) return out;
  }
  return [];
}

function requestSummaryPayload(messages, maxTokens, timeoutMs) {
  const body = JSON.stringify({
    model: SUM_MODEL,
    messages,
    max_tokens: maxTokens,
    temperature: 0.2,
    betas: ['no_thinking']
  });
  return new Promise(resolve => {
    let settled = false;
    const done = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { req.destroy(); } catch {}
      done({});
    }, timeoutMs || 30000);
    const req = SUMMARY_TRANSPORT.request({
      hostname: SUM_HOST,
      port: SUM_PORT,
      path: SUM_PATH,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + SUM_KEY,
        'Content-Length': Buffer.byteLength(body)
      }
    }, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => {
        if (!d.trim()) return done({});
        try { done(JSON.parse(d)); }
        catch { done({ raw: d }); }
      });
    });
    req.on('error', () => done({}));
    req.write(body);
    req.end();
  });
}

function translateBriefToChinese(item, sourceText) {
  const seed = cleanSummaryText([
    item.title || '',
    item.desc || '',
    String(sourceText || '').slice(0, 180)
  ].filter(Boolean).join(' '), 260);
  if (!seed) return Promise.resolve('');
  const cacheKey = normalizeTitleKey(seed);
  if (TRANSLATE_CACHE.has(cacheKey)) return Promise.resolve(TRANSLATE_CACHE.get(cacheKey));
  return new Promise(resolve => {
    const done = value => {
      const finalValue = cleanSummaryText(value || '', 100);
      TRANSLATE_CACHE.set(cacheKey, finalValue);
      resolve(finalValue);
    };
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=' + encodeURIComponent(seed);
    const req = https.get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(d);
          const translated = ((parsed[0] || []).map(x => x && x[0] || '').join('') || '').trim();
          done(translated);
        } catch {
          done('');
        }
      });
    });
    req.setTimeout(15000, () => {
      req.destroy();
      done('');
    });
    req.on('error', () => done(''));
  });
}

async function summarizeItemToChinese(item, sourceText) {
  const title = cleanSummaryText(item.title || '', 100);
  const desc = cleanSummaryText(item.desc || '', 220);
  const body = cleanSummaryText(sourceText || item.desc || item.title || '', 1400);
  const attempts = [
    {
      maxTokens: 500,
      messages: [
        {
          role: 'system',
          content: '你是一个新闻事实压缩器，不是摘录器。你必须先识别新闻的主体、动作、对象和结果，再压成一句中文总结。严禁照抄标题，严禁空话，严禁写成“这篇报道讲述了”。你必须且只能输出一个JSON对象，不要输出任何其他文字。JSON格式：{"summary":"中文摘要（35-60字，必须包含主体+动作+关键信息）","people":["人物名"],"numbers":["含单位数字"]}。'
        },
        {
          role: 'user',
          content: `标题：${title}\n简介：${desc}\n正文：${body.slice(0, 1200)}`
        }
      ]
    },
    {
      maxTokens: 320,
      messages: [
        {
          role: 'system',
          content: '你是一个新闻事实压缩器，不是摘录器。你必须先识别新闻的主体、动作、对象和结果，再压成一句中文总结。严禁照抄标题，严禁空话，严禁写成“这篇报道讲述了”。你必须且只能输出一个JSON对象，不要输出任何其他文字。JSON格式：{"summary":"中文摘要（25-45字，必须包含主体+动作+关键信息）","people":["人物名"],"numbers":["含单位数字"]}。'
        },
        {
          role: 'user',
          content: `标题：${title}\n简介：${desc || title}`
        }
      ]
    },
    {
      maxTokens: 260,
      messages: [
        {
          role: 'system',
          content: '请把用户给出的新闻压成一句通顺中文摘要，只输出摘要本身，不要解释，不要JSON，不要英文思维过程。摘要必须包含主体、动作和结果。'
        },
        {
          role: 'user',
          content: `标题：${title}\n简介：${desc}\n正文：${body.slice(0, 900)}`
        }
      ]
    },
    {
      maxTokens: 220,
      messages: [
        {
          role: 'system',
          content: '请把下面的英文新闻标题和简介翻成一句自然中文摘要，只输出一句话，不超过40字。'
        },
        {
          role: 'user',
          content: `标题：${title}\n简介：${desc || title}`
        }
      ]
    }
  ];
  for (const attempt of attempts) {
    const payload = await requestSummaryPayload(attempt.messages, attempt.maxTokens, 30000);
    const parsed = extractSummaryFromPayload(payload, title);
    if (parsed && parsed.summary) return parsed;
  }
  const translated = await translateBriefToChinese(item, body);
  if (isUsableChineseSummary(translated, title)) {
    return {
      summary: translated,
      people: [],
      numbers: []
    };
  }
  return {
    summary: buildChineseFallback(item, body),
    people: [],
    numbers: []
  };
}

// ─── HTTP ──────────────────────────────────────────
function get(url, hdrs) {
  return new Promise((res, rej) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, {
      headers: Object.assign({ 'User-Agent': 'Mozilla/5.0', 'Accept': '*/*' }, hdrs || {}),
      timeout: 12000
    }, r => {
      if ([301,302,303,307,308].includes(r.statusCode) && r.headers.location) {
        res(get(r.headers.location, hdrs));
        return;
      }
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => res({ s: r.statusCode, d }));
    });
    req.on('timeout', () => { req.destroy(); rej(new Error('timeout')); });
    req.on('error', rej);
  });
}

function mapRssItems(items, plat, meta) {
  const opts = meta || {};
  return (items || []).map((x, i) => Object.assign({
    platform: plat,
    lang: opts.lang || 'en',
    rank: i + 1,
    title: x.title,
    url: x.link || null,
    desc: x.desc,
    pub: x.pub,
    src: opts.src || 'rss',
    publisher: cleanSummaryText(x.source || '', 120)
  }, opts.extraFields || {})).map(item => Object.assign({}, item, {
    title: cleanSummaryText(item.title || '', 200),
    desc: cleanSummaryText(item.desc || '', 300),
    source_engine: opts.engine || '',
    source_query: opts.query || '',
    source_locale: opts.locale || ''
  })).filter(item => item.title && !isExcludedNewsItem(item));
}

function flattenBaiduHotEntries(node, out) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenBaiduHotEntries(item, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  if (typeof node.word === 'string' && node.word.trim()) out.push(node);
  if (node.cards) flattenBaiduHotEntries(node.cards, out);
  if (node.content) flattenBaiduHotEntries(node.content, out);
  if (node.data) flattenBaiduHotEntries(node.data, out);
  if (node.list) flattenBaiduHotEntries(node.list, out);
  return out;
}

async function weiboAPI() {
  try {
    const { s, d } = await get('https://weibo.com/ajax/side/hotSearch', {
      'Referer': 'https://weibo.com/',
      'Accept': 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest'
    });
    if (s !== 200) return [];
    const payload = parseJsonBody(d);
    const list = Array.isArray(payload && payload.data && payload.data.realtime) ? payload.data.realtime : [];
    return list
      .filter(item => item && !item.is_ad)
      .slice(0, 20)
      .map((item, index) => {
        const title = cleanSummaryText(item.note || item.word || item.topic || '', 80);
        const topicUrl = String(item.topic_url || '').trim();
        const wordScheme = String(item.word_scheme || '').trim();
        const url = topicUrl
          ? (topicUrl.startsWith('http') ? topicUrl : ('https://s.weibo.com' + topicUrl))
          : ('https://s.weibo.com/weibo?q=' + encodeURIComponent(wordScheme || title));
        return {
          title,
          url,
          desc: cleanSummaryText(item.label_name || item.icon_desc || item.category || title, 120),
          rank: Number(item.rank || index + 1) || 0,
          heat: Number(item.raw_hot || item.num || 0) || 0
        };
      })
      .filter(item => item.title);
  } catch (e) {
    console.log('  微博API失败:', e.message.slice(0, 80));
    return [];
  }
}

async function bilibiliAPI() {
  try {
    const { s, d } = await get('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all', {
      'Referer': 'https://www.bilibili.com/',
      'Origin': 'https://www.bilibili.com',
      'Accept': 'application/json, text/plain, */*'
    });
    if (s !== 200) return [];
    const payload = parseJsonBody(d);
    const list = Array.isArray(payload && payload.data && payload.data.list) ? payload.data.list : [];
    return list.slice(0, 20).map((item, index) => ({
      title: cleanSummaryText(item && item.title || '', 100),
      url: item && (item.short_link_v2 || item.short_link) || (item && item.bvid ? ('https://www.bilibili.com/video/' + item.bvid) : ''),
      desc: cleanSummaryText(item && item.desc || '', 180),
      rank: index + 1,
      heat: Number(item && item.stat && (item.stat.view || item.stat.like || item.stat.danmaku) || 0) || 0
    })).filter(item => item.title);
  } catch (e) {
    console.log('  B站API失败:', e.message.slice(0, 80));
    return [];
  }
}

async function baiduAPI() {
  try {
    const { s, d } = await get('https://top.baidu.com/api/board?platform=wise&tab=realtime', {
      'Referer': 'https://top.baidu.com/board?tab=realtime',
      'Accept': 'application/json, text/plain, */*'
    });
    if (s !== 200) return [];
    const payload = parseJsonBody(d);
    const rawList = flattenBaiduHotEntries(payload && payload.data, []);
    const seen = new Set();
    const list = [];
    for (const item of rawList) {
      const title = cleanSummaryText(item && item.word || '', 80);
      const titleKey = normalizeTitleKey(title);
      if (!title || seen.has(titleKey)) continue;
      seen.add(titleKey);
      const url = item && item.url ? String(item.url) : ('https://www.baidu.com/s?wd=' + encodeURIComponent(title));
      const hotText = cleanSummaryText(
        item && (item.hotTag || item.query || item.desc || item.hotScore || item.hot_value || '') || '',
        120
      );
      list.push({
        title,
        url,
        desc: hotText,
        rank: Number(item && item.index || list.length + 1) || 0,
        heat: Number(item && (item.hotScore || item.hot_value || item.score) || 0) || 0
      });
      if (list.length >= 20) break;
    }
    return list;
  } catch (e) {
    console.log('  百度API失败:', e.message.slice(0, 80));
    return [];
  }
}

// ─── RSS解析（处理CDATA）──────────────────────────
function parseRSS(xml) {
  // 移除CDATA wrapper，保留纯文本内容
  const clean = xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const m = clean.match(/<item[\s\S]*?<\/item>/gi) || [];
  return m.slice(0, 10).map(raw => {
    const g = tag => {
      // 处理普通<tag>content</tag>和<tag>content
      const re = new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i');
      const match = raw.match(re);
      if (!match) return '';
      return htmlDecodeBasic(match[1].replace(/<[^>]+>/g, '').trim());
    };
    // link: 优先取href属性，再试<link>纯文本
    const linkAttr = raw.match(/<link[^>]*href=["']([^"']+)["']/i);
    const linkText = raw.match(/<link>([^<]*)<\/link>/i);
    const link = htmlDecodeBasic((linkAttr ? linkAttr[1] : (linkText ? linkText[1] : '')).trim());
    return {
      title: g('title').slice(0, 200),
      desc: g('description').slice(0, 300),
      pub: g('pubDate') || '',
      source: g('source').slice(0, 120),
      link
    };
  });
}

function buildGoogleNewsSearchUrl(query, googleLocale) {
  const scopedQuery = compactQueryText(String(query || '') + ' when:' + SEARCH_LOOKBACK_DAYS + 'd');
  return 'https://news.google.com/rss/search?q=' + encodeURIComponent(scopedQuery)
    + '&hl=' + encodeURIComponent((googleLocale && googleLocale.hl) || 'en-US')
    + '&gl=' + encodeURIComponent((googleLocale && googleLocale.gl) || 'US')
    + '&ceid=' + encodeURIComponent((googleLocale && googleLocale.ceid) || 'US:en');
}

function buildBingNewsSearchUrl(query) {
  return 'https://www.bing.com/news/search?q=' + encodeURIComponent(compactQueryText(query || '')) + '&format=rss';
}

async function searchNewsRss(engine, query, localeKey) {
  const locale = PUBLIC_SEARCH_LOCALES[localeKey] || PUBLIC_SEARCH_LOCALES.en;
  const cleanQuery = compactQueryText(query);
  if (!cleanQuery) return [];
  if (engine === 'google') {
    return rss(buildGoogleNewsSearchUrl(cleanQuery, locale.google), locale.lang === 'zh' ? 'GoogleNewsCN' : 'GoogleNews', {
      src: 'news_search_google',
      engine: 'google',
      query: cleanQuery,
      locale: locale.locale,
      lang: locale.lang
    });
  }
  if (engine === 'bing') {
    return rss(buildBingNewsSearchUrl(cleanQuery), locale.lang === 'zh' ? 'BingNewsCN' : 'BingNews', {
      src: 'news_search_bing',
      engine: 'bing',
      query: cleanQuery,
      locale: locale.locale,
      lang: locale.lang
    });
  }
  return [];
}


// ─── 微博（MCP已登录 openclaw Chrome）────────────────────────────
// Weibo MCP：复用已有 page，DOM规则来自 fetch_news_sources.js 验证版
async function weiboMCP(page) {
  try {
    await page.goto('https://weibo.com/hot/search', {
      waitUntil: 'domcontentloaded', timeout: 15000
    });
    await page.waitForTimeout(4000);  // 延长等待，确保动态内容加载
    return await page.evaluate(() => {
      const out = [];
      const seen = new Set();
      const blocked = new Set(['热门推荐','热门榜单','我的','热搜','文娱','生活','社会']);
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      for (const a of anchors) {
        const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
        const href = a.getAttribute('href') || '';
        if (!title || !href) continue;
        if (!/s\.weibo\.com\/weibo/.test(href)) continue;
        if (title.length < 4 || blocked.has(title)) continue;
        const key = title + '|' + href;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ title, url: 'https:' + href, rank: 0, heat: 0, tag: '', desc: title });
        if (out.length >= 20) break;
      }
      return out;
    });
  } catch (e) {
    console.log('[weiboMCP] failed:', e.message.slice(0, 80));
    return [];
  }
}

// ─── Playwright：B站 ──────────────────────────────
async function bilibiliPW(page) {
  try {
    await page.goto('https://www.bilibili.com/v/popular/rank/all', {
      waitUntil: 'domcontentloaded', timeout: 12000
    });
    await page.waitForTimeout(3000);
    return await page.evaluate(() => {
      const out = [];
      Array.from(document.querySelectorAll('.rank-item')).slice(0, 15).forEach(el => {
        const titleEl = el.querySelector('.title');
        const linkEl = el.querySelector('a');
        const rawTitle = (titleEl ? (titleEl.textContent || '') : (el.textContent || '')).trim();
        const desc = (el.querySelector('.desc') ? (el.querySelector('.desc').textContent || '') : '').trim();
        const url = linkEl ? 'https:' + (linkEl.getAttribute('href') || '') : '';
        if (rawTitle && rawTitle.length > 3) out.push({ title: rawTitle, url, desc });
      });
      return out;
    });
  } catch (e) {
    console.log('  B站失败:', e.message.slice(0, 60));
    return [];
  }
}

// ─── Playwright：百度 ──────────────────────────────
async function baiduPW(page) {
  try {
    await page.goto('https://top.baidu.com/board?tab=realtime', {
      waitUntil: 'domcontentloaded', timeout: 12000
    });
    await page.waitForTimeout(3000);
    return await page.evaluate(() => {
      const out = [];
      Array.from(document.querySelectorAll('.c-single-text-ellipsis,.topic-title,.hot-item-title')).slice(0, 15).forEach(el => {
        const text = (el.textContent || '').trim().replace(/\s+/g, ' ').substring(0, 60);
        const linkEl = el.closest('a') || el.querySelector('a');
        const url = linkEl ? (linkEl.getAttribute('href') || '') : '';
        if (text.length > 4) out.push({ title: text, url, desc: '' });
      });
      return out;
    });
  } catch (e) {
    console.log('  百度失败:', e.message.slice(0, 60));
    return [];
  }
}

// ─── Playwright：知乎 ──────────────────────────────
async function zhihu(page) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await page.goto('https://www.zhihu.com/hot', {
        waitUntil: 'domcontentloaded', timeout: 12000
      });
      await page.waitForTimeout(attempt === 1 ? 3000 : 4500);
      return await page.evaluate(() => {
        const out = [];
        Array.from(document.querySelectorAll('.HotItem')).slice(0, 15).forEach(el => {
          const titleEl = el.querySelector('.HotItem-title') || el.querySelector('h2') || el;
          const title = (titleEl ? (titleEl.textContent || titleEl.innerText || '') : '').trim().slice(0, 100);
          const desc = el.querySelector('.HotItem-metrics') ? (el.querySelector('.HotItem-metrics').textContent || '') : '';
          if (title) out.push({ title, desc: desc.trim() });
        });
        // fallback: data-za-id
        if (!out.length) {
          Array.from(document.querySelectorAll('[data-za-id]')).slice(0, 15).forEach(el => {
            const title = (el.textContent || '').trim().slice(0, 100);
            if (title.length > 5) out.push({ title, desc: '' });
          });
        }
        return out;
      });
    } catch (e) {
      const message = e.message.slice(0, 80);
      if (attempt < 2 && /Execution context was destroyed|Cannot find context/i.test(message)) {
        console.log('  知乎补抓重试:', message);
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        continue;
      }
      console.log('  知乎失败:', message.slice(0, 60));
      return [];
    }
  }
  return [];
}

// ─── RSS ─────────────────────────────────────────
// ── Playwright 浏览器单例（用于 RSS 绕过 DNS 劫持）──
let _pwBrowserSession = null;
let _pwQueue = [];
let _pwLaunching = false;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function debuggerPathFromWs(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.startsWith('/')) return value;
  try {
    const parsed = new URL(value);
    return (parsed.pathname || '') + (parsed.search || '');
  } catch {
    return '';
  }
}

function writeDevToolsActivePort(port, wsOrPath) {
  const wsPath = debuggerPathFromWs(wsOrPath);
  if (!port || !wsPath) return false;
  fs.mkdirSync(OPENCLAW_USER_DATA_DIR, { recursive: true });
  fs.writeFileSync(DEVTOOLS_ACTIVE_PORT_FILE, String(port) + '\n' + wsPath, 'utf8');
  return true;
}

function normalizeExistingDevToolsActivePort() {
  try {
    if (!fs.existsSync(DEVTOOLS_ACTIVE_PORT_FILE)) return;
    const lines = fs.readFileSync(DEVTOOLS_ACTIVE_PORT_FILE, 'utf8').split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return;
    const port = lines[0].trim();
    const wsPath = debuggerPathFromWs(lines[1]);
    if (wsPath && wsPath !== lines[1].trim()) {
      writeDevToolsActivePort(port, wsPath);
    }
  } catch {}
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve(JSON.parse(d)); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy(new Error('timeout'));
    });
  });
}

async function refreshDevToolsActivePort() {
  try {
    const version = await fetchJson('http://127.0.0.1:' + OPENCLAW_CDP_PORT + '/json/version');
    if (version && version.webSocketDebuggerUrl) {
      writeDevToolsActivePort(OPENCLAW_CDP_PORT, version.webSocketDebuggerUrl);
    }
  } catch {}
}

function cleanupOpenClawProfileLocks() {
  const stale = ['SingletonCookie', 'SingletonLock', 'SingletonSocket', 'DevToolsActivePort'];
  for (const name of stale) {
    try { fs.rmSync(path.join(OPENCLAW_USER_DATA_DIR, name), { force: true }); } catch {}
  }
}

async function connectOpenClawBrowser() {
  normalizeExistingDevToolsActivePort();
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + OPENCLAW_CDP_PORT);
  await refreshDevToolsActivePort();
  return browser;
}

async function launchOpenClawBrowser(label) {
  fs.mkdirSync(OPENCLAW_USER_DATA_DIR, { recursive: true });
  cleanupOpenClawProfileLocks();
  const startRes = spawnSync('openclaw', ['browser', 'start'], { encoding: 'utf8' });
  if (startRes.status === 0) {
    for (let i = 0; i < 40; i += 1) {
      await sleep(500);
      try {
        const browser = await connectOpenClawBrowser();
        await refreshDevToolsActivePort();
        return { browser, shouldClose: false, source: 'openclaw' };
      } catch {}
    }
    console.log('[' + label + '] openclaw browser start 已执行，但 CDP 仍未就绪，继续手工拉起 Chrome');
  } else {
    const msg = (startRes.stderr || startRes.stdout || '').trim();
    if (msg) console.log('[' + label + '] openclaw browser start 失败，回退手工拉起：' + msg.slice(0, 160));
  }
  const executablePath = fs.existsSync(OPENCLAW_CHROME_PATH) ? OPENCLAW_CHROME_PATH : '/usr/bin/google-chrome';
  const args = [
    '--remote-debugging-port=' + OPENCLAW_CDP_PORT,
    '--user-data-dir=' + OPENCLAW_USER_DATA_DIR,
    '--profile-directory=' + OPENCLAW_PROFILE_DIR,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage'
  ];
  if (!process.env.DISPLAY) args.push('--headless=new', '--disable-gpu');
  const child = spawn(executablePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 40; i += 1) {
    await sleep(500);
    try {
      const browser = await connectOpenClawBrowser();
      await refreshDevToolsActivePort();
      return { browser, shouldClose: false, source: 'manual' };
    } catch {}
  }
  throw new Error('openclaw profile Chrome 启动后仍无法连接 CDP');
}

async function launchHeadlessBrowser(label) {
  const executablePath = fs.existsSync(OPENCLAW_CHROME_PATH) ? OPENCLAW_CHROME_PATH : undefined;
  console.log('[' + label + '] 使用独立无头浏览器');
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--disable-dev-shm-usage', '--no-sandbox']
  });
  return { browser, shouldClose: true, source: 'headless' };
}

async function openBrowserSession(label) {
  if (PREFER_HEADLESS_BROWSER) {
    return launchHeadlessBrowser(label);
  }
  try {
    return { browser: await connectOpenClawBrowser(), shouldClose: false, source: 'existing' };
  } catch (e) {
    console.log('[' + label + '] OpenClaw Chrome 未连接，尝试拉起 openclaw profile：' + e.message.slice(0, 80));
  }
  return launchOpenClawBrowser(label);
}

async function closeBrowserSession(session) {
  if (!session || !session.browser) return;
  await session.browser.close().catch(() => {});
}

async function getSessionContext(session) {
  if (!session || !session.browser) throw new Error('browser session unavailable');
  const ctx = session.browser.contexts()[0] || await session.browser.newContext();
  try {
    if (!ctx.pages().length) {
      const keepAlive = await ctx.newPage();
      await keepAlive.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
    }
  } catch {}
  return ctx;
}

async function getRSSBrowser() {
  if (_pwBrowserSession) return _pwBrowserSession;
  if (_pwLaunching) {
    return new Promise((res) => _pwQueue.push(res));
  }
  _pwLaunching = true;
  try {
    _pwBrowserSession = await openBrowserSession('rss');
    _pwQueue.forEach(r => r(_pwBrowserSession));
    _pwQueue = [];
  } finally {
    _pwLaunching = false;
  }
  return _pwBrowserSession;
}

async function rss(url, plat, meta) {
  const opts = meta || {};
  try {
    // 先试 Node.js get（正常情况走这个）
    const { s, d } = await get(url).catch(() => ({ s: 0, d: '' }));
    if (s === 200 && d && d.length > 100) {
      const items = parseRSS(d);
      return mapRssItems(items, plat, opts);
    }
    if (isOptionalRssUrl(url) && (!d || d.length < 100)) {
      console.log('[rss] optional feed skipped:', plat, 'empty or unavailable');
      return [];
    }
    // 回退：走 Playwright（绕过 DNS 劫持）
    const browserSession = await getRSSBrowser();
    const ctx = await getSessionContext(browserSession);
    const page = await ctx.newPage();
    try {
      await page.goto(url, { timeout: 15000, waitUntil: 'domcontentloaded' });
      const xml = await page.content();
      if (isOptionalRssUrl(url) && (!xml || xml.length < 100)) {
        console.log('[rss] optional feed skipped:', plat, 'browser returned empty content');
        return [];
      }
      const items = parseRSS(xml);
      return mapRssItems(items, plat, opts);
    } finally {
      await page.close().catch(() => {});
    }
  } catch (e) {
    return [];
  }
}

// ─── Agent筛选 ───────────────────────────────────
function score(item) {
  const t = ((item.title || '') + ' ' + (item.desc || '')).toLowerCase();
  let sc = 0;
  const kw = [];

  const words = [
    'marriage', 'divorce', '婚', '离婚', 'layoff', '裁员', '失业',
    'education', '教育', 'exam', 'housing', '房价', '房贷', 'celebrity', '网红', '塌房',
    'fraud', 'scam', '诈骗', 'war', 'politics', 'economy', '金融',
    'touching', '催泪', 'shocking', '震惊', 'irony', '讽刺',
    'movie', 'film', 'director', 'AI', 'tech', 'future',
    'aging', '老龄', '养老', 'birth', '生育', 'crime', 'law',
    'immigrant', '难民', 'homeless', '流浪', 'poverty', '贫困',
    'climate', '气候', 'inflation', '通胀', 'protest', '抗议', 'immigration',
    'refugee', 'crisis', 'homeless', 'shelter',
    'japan', 'japanese', 'tokyo', 'osaka', 'ishiba', 'diet', 'boj', 'yen', 'anime', 'manga',
    'korea', 'south korea', 'korean', 'seoul', 'busan', 'yonhap', 'k-pop', 'hallyu', 'chaebol', 'impeachment'
  ];

  for (const w of words) {
    if (t.includes(w)) { sc += 0.12; kw.push(w); }
  }
  if (/[?!？！]/.test(item.title)) sc += 0.08;
  if (/\d+%|\d+万|\d+亿/.test(item.title)) sc += 0.08;
  if (['微博', 'B站', '知乎', '百度'].includes(item.platform)) sc += 0.05;
  if (item.rank && item.rank <= 5) sc += 0.08;

  return {
    sc: Math.min(sc, 1.0),
    kw: [...new Set(kw)].slice(0, 5),
    reason: kw.length ? '匹配:' + [...new Set(kw)].slice(0, 4).join(',') : '综合评分'
  };
}

// ─── 打标签 ───────────────────────────────────────
function tag(item) {
  const t = ((item.title || '') + ' ' + (item.desc || '')).toLowerCase();
  const r = { cat: [], emo: [], con: [], sym: [] };
  const m = [
    [/marriage|divorce|婚|离婚/, '情感冲突', 'con'],
    [/layoff|裁员|失业/, '职场危机', 'con'],
    [/education|教育|考试|孩子/, '教育焦虑', 'con'],
    [/housing|房价|房贷/, '房产议题', 'con'],
    [/celebrity|网红|塌房/, '公众人物', 'con'],
    [/fraud|scam|诈骗/, '罪与法', 'con'],
    [/immigrant|难民|流浪|homeless|refugee/, '弱势群体', 'con'],
    [/protest|抗议|march/, '群体行动', 'con'],
    [/touching|tears|催泪|感人/, '感动', 'emo'],
    [/shocking|震惊|反转/, '震惊', 'emo'],
    [/irony|讽刺/, '讽刺', 'emo'],
    [/war|conflict|冲突/, '战争冲突', 'con'],
    [/japan|japanese|tokyo|osaka|ishiba|diet|boj|yen|anime|manga/, '日本', 'cat'],
    [/korea|south korea|korean|seoul|busan|yonhap|k-pop|hallyu|chaebol|impeachment/, '韩国', 'cat'],
    [/international|world|国际/, '国际', 'cat'],
    [/politics|political|政治/, '政治', 'cat'],
    [/economy|金融|股市|通胀|inflation/, '财经', 'cat'],
    [/tech|AI|technology/, '科技', 'cat'],
    [/climate|气候|环境/, '环境', 'cat'],
    [/crime|law|法治/, '法治', 'cat'],
    [/aging|老龄|养老/, '老龄化', 'con'],
    [/birth|生育|出生率/, '生育危机', 'con'],
  ];
  for (const [re, l, t2] of m) {
    if (re.test(t) && !r[t2].includes(l)) r[t2].push(l);
  }
  if (!r.cat.length) r.cat.push('其他');
  return r;
}

// ─── 深度读取 ─────────────────────────────────────
async function deep(page, item) {
  if (!item.url || !item.url.startsWith('http')) {
    return Object.assign({}, item, { deep: null, err: '无有效URL' });
  }
  // Content quality gate: skip deep read if description already looks like a RT/redirect stub
  const desc = (item.desc || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (desc.length < 30 || /^(read more|click here|watch live|rt @|r to @)/i.test(desc)) {
    console.log('[deep] skip — description too short or RT stub:', desc.slice(0, 60));
    return Object.assign({}, item, { deep: null, err: 'description过短或转发帖' });
  }
  const selectors = [
    'article',
    'main',
    '[role=main]',
    '.article-body',
    '.story-body',
    '#article-body',
    '.content',
    '#article-content',
    '.content-body',
    'h1',
    '#viewbox_report',
    '.video-info-title-inner'
  ].join(',');
  const attempts = isRetryableDeepUrl(item.url) ? 2 : 1;
  let lastErr = '';

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let workPage = page;
    if (attempt > 1) {
      workPage = await page.context().newPage();
      await workPage.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
    }
    try {
      if (attempt > 1) {
        const host = hostnameFromUrl(item.url);
        console.log('[deep] retry with browser state:', host, item.title || item.url || item.platform);
        if (host.includes('bilibili') || host === 'b23.tv') {
          await workPage.goto('https://www.bilibili.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await workPage.waitForTimeout(1500);
        } else if (host.includes('cnn.com')) {
          await workPage.goto('https://edition.cnn.com/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await workPage.waitForTimeout(1200);
        } else if (host.includes('npr.org')) {
          await workPage.goto('https://www.npr.org/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await workPage.waitForTimeout(1200);
        }
      }

      await workPage.goto(item.url, { waitUntil: 'load', timeout: 15000 }).catch(() => {});
      await workPage.waitForFunction((sel) => {
        const body = document.body ? document.body.innerText.trim() : '';
        return body.length >= 300 || !!document.querySelector(sel);
      }, selectors, { timeout: 12000 }).catch(() => {});
      await workPage.waitForTimeout(attempt > 1 ? 2500 : 1500);

      const title = await workPage.title().catch(() => '');
      const html = await workPage.content().catch(() => '');
      const txt = await workPage.evaluate(() => {
        document.querySelectorAll('script,style,nav,footer,aside,header,[role="navigation"],[aria-hidden="true"],.ad').forEach(e => e.remove());
        const bodyText = document.body ? document.body.innerText.trim() : '';
        if (bodyText.length >= 200) return bodyText;
        const bodySelectors = ['article', 'main', '[role=main]', '.article-body', '.story-body', '#article-body', '.content', '#article-content', '.content-body', '#viewbox_report', '.video-info-title-inner'];
        for (const sel of bodySelectors) {
          const el = document.querySelector(sel);
          if (el && el.innerText.trim().length >= 100) return el.innerText;
        }
        return bodyText;
      }).catch(() => '');

      const cleaned = txt
        .replace(/Accessibility links[\s\S]*?PlayLIST/gi, ' ')
        .replace(/Skip to (main content|navigation|content)[\s\S]*?Navigation/gi, ' ')
        .replace(/Keyboard shortcuts[\s\S]*?player/gi, ' ')
        .replace(/Print subscriptions[\s\S]*?jobs/gi, ' ')
        .replace(/Sign in[\s\S]*?LIVE/gi, ' ')
        .replace(/^(NPR programming|NPR journalists|Follow NPR|Subscribe to our|Listen to our)[\s\S]*?(?=[A-Z])/gim, '')
        .replace(/\s+/g, ' ')
        .trim();

      const blocked = detectBlockedPageState({ title, text: cleaned, html });
      if (blocked) {
        lastErr = blockedReasonLabel(blocked);
        console.log('[deep] blocked page:', blocked, item.title || item.url || item.platform);
        if (attempt < attempts) continue;
        return Object.assign({}, item, { deep: null, err: lastErr, blocked_reason: blocked });
      }

      if (cleaned.length < 50) {
        lastErr = '页面内容过短';
        console.log('[deep] skip — page text too short:', cleaned.slice(0, 60));
        if (attempt < attempts) continue;
        return Object.assign({}, item, { deep: null, err: lastErr });
      }

      const rawPeople = (cleaned.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b/g) || []).filter(x => !/^(The|A|An|South Korea|North Korea|United States|White House|April|March|Reuters|Yonhap|BBC|NPR|Guardian|CNN)$/.test(x));
      const rawNumbers = (cleaned.match(/\b(?:US\$|\$)?\d[\d,.:/-]*(?:\.\d+)?(?:%|万|亿|million|billion|trillion|people|votes|years|days|hours)?\b/gi) || []);
      let deep_per = [...new Set(rawPeople)].slice(0, 5);
      let deep_num = [...new Set(rawNumbers)].slice(0, 5);
      console.log('[deep] calling translation API for:', item.title || item.url || item.platform);
      const summarized = await summarizeItemToChinese(item, cleaned);
      const chinese_sum = summarized.summary;
      if (Array.isArray(summarized.people) && summarized.people.length) deep_per = summarized.people.slice(0, 5);
      if (Array.isArray(summarized.numbers) && summarized.numbers.length) deep_num = summarized.numbers.slice(0, 5);
      console.log('[deep] OK:', chinese_sum.slice(0, 80));
      return Object.assign({}, item, {
        deep: {
          sum: isUsableChineseSummary(chinese_sum, item.title) ? chinese_sum : buildChineseFallback(item, cleaned),
          raw: cleaned.slice(0, 500),
          per: deep_per,
          num: deep_num
        },
        err: null
      });
    } catch (e) {
      lastErr = e.message.slice(0, 80);
      if (attempt >= attempts) {
        return Object.assign({}, item, { deep: null, err: lastErr });
      }
    } finally {
      if (workPage !== page) await workPage.close().catch(() => {});
    }
  }

  return Object.assign({}, item, { deep: null, err: lastErr || '页面抓取失败' });
}

function chunkArray(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function buildNewsRecord(item, deepMap, batchSummaryMap, fetchTime) {
  const titleKey = normalizeTitleKey(item.title || '');
  const deepSource = deepMap.get(titleKey);
  const deepInfo = deepSource && deepSource.deep ? deepSource.deep : (item.deep || null);
  const t = item.tags || tag(item);
  const rawText = String((deepInfo && deepInfo.raw) || item.desc || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const fallbackSummary = buildChineseFallback(item, rawText || item.title || '');
  const titleSummary = cleanSummaryText(item.title || '', 80);
  const preferredDeepSummary = deepInfo && deepInfo.sum && !isFallbackSummary(deepInfo.sum) ? deepInfo.sum : '';
  const summary = cleanSummaryText(
    preferredDeepSummary || batchSummaryMap.get(titleKey) || item.summary_zh || fallbackSummary,
    100
  );
  const finalSummary = isUsableChineseSummary(summary, item.title)
    ? summary
    : (hasChineseText(titleSummary) && titleSummary.length >= 8 ? titleSummary : fallbackSummary);
  const scoreValue = item.sc || item.score || 0;
  const keywords = item.kw || item.matchedKws || [];
  const reason = item.reason || item.today_reason || '';
  return Object.assign({}, item, {
    id: item.id || Buffer.from((item.title || '').slice(0, 15)).toString('base64').replace(/[/+=]/g, '').slice(0, 10),
    lang: item.lang || 'zh',
    rank: item.rank || 0,
    url: item.url || null,
    desc: (item.desc || '').slice(0, 200),
    pub: item.pub || '',
    sc: scoreValue,
    score: scoreValue,
    kw: keywords,
    matchedKws: keywords,
    reason,
    today_reason: reason,
    mechanism_tags: t.con,
    tags: t,
    summary_zh: finalSummary,
    deep: {
      sum: finalSummary,
      raw: rawText,
      per: deepInfo && Array.isArray(deepInfo.per) ? deepInfo.per.slice(0, 5) : [],
      num: deepInfo && Array.isArray(deepInfo.num) ? deepInfo.num.slice(0, 5) : []
    },
    fetch_time: fetchTime
  });
}

function buildOutputPayload(sc, pass, deepMap, batchSummaryMap, fetchTime, uniq, zhCount, enCount, deepItems, batchSummaries) {
  const deepAttempted = Array.isArray(deepItems) ? deepItems.length : 0;
  const deepSuccess = (deepItems || []).filter(x => !x.err).length;
  const news = pass.map(x => buildNewsRecord(x, deepMap, batchSummaryMap, fetchTime));
  const allNews = sc.map(x => buildNewsRecord(x, deepMap, batchSummaryMap, fetchTime));
  return {
    date: getHongKongDate(fetchTime) || fetchTime.slice(0, 10),
    fetch_time: fetchTime,
    source_strategy: {
      english_search_engines: ENGLISH_SEARCH_ENGINES.slice(),
      english_search_queries: ENGLISH_SEARCH_QUERIES.slice(),
      chinese_search_queries: CHINESE_SEARCH_QUERIES.slice(),
      english_direct_feeds: EASY_ENGLISH_RSS_FEEDS.map(entry => entry[0]),
      english_legacy_direct_feeds: LEGACY_ENGLISH_RSS_FEEDS.map(entry => entry[0]),
      english_optional_social_feeds: OPTIONAL_SOCIAL_RSS_FEEDS.map(entry => entry[0])
    },
    stats: {
      total: uniq.length,
      zh: zhCount,
      en: enCount,
      pass: pass.length,
      deep_read: deepAttempted,
      deep_attempted: deepAttempted,
      deep_success: deepSuccess
    },
    all_news: allNews,
    news,
    merged_news: allNews,
    batch_summaries: batchSummaries
  };
}

function outputVariantPath(suffix) {
  if (/\.json$/i.test(OUT)) return OUT.replace(/\.json$/i, suffix);
  return OUT + suffix;
}

function normalizeLoginHost(rawUrl) {
  const host = hostnameFromUrl(rawUrl || '');
  return host.replace(/^www\./, '');
}

function inferHostFromPublisher(item) {
  const publisher = compactQueryText((item && item.publisher) || '').toLowerCase();
  const title = compactQueryText(item && item.title || '');
  const suffix = title.includes(' - ') ? compactQueryText(title.split(' - ').slice(-1)[0]).toLowerCase() : '';
  const hint = publisher || suffix;
  if (!hint) return '';
  const mappings = [
    [/reuters/, 'reuters.com'],
    [/\bbbc\b/, 'bbc.com'],
    [/\bcnn\b/, 'cnn.com'],
    [/\bnpr\b/, 'npr.org'],
    [/guardian/, 'theguardian.com'],
    [/wall street journal|\bwsj\b/, 'wsj.com'],
    [/financial times|\bft\b/, 'ft.com'],
    [/new york times|nytimes/, 'nytimes.com'],
    [/economist/, 'economist.com'],
    [/weibo|微博/, 'weibo.com'],
    [/bilibili|b站/, 'bilibili.com']
  ];
  for (const [pattern, host] of mappings) {
    if (pattern.test(hint)) return host;
  }
  return '';
}

function resolveChecklistHost(item) {
  const rawHost = normalizeLoginHost(item && item.url);
  if (/^(news\.google\.com|bing\.com|www\.bing\.com)$/.test(rawHost)) {
    return inferHostFromPublisher(item) || rawHost;
  }
  return rawHost;
}

function buildLoginUrlForHost(host, sampleUrl) {
  if (/weibo\.com$/.test(host) || /s\.weibo\.com$/.test(host)) return 'https://weibo.com/login.php';
  if (/bilibili\.com$/.test(host) || host === 'b23.tv') return 'https://www.bilibili.com/';
  if (/cnn\.com$/.test(host)) return 'https://edition.cnn.com/';
  if (/npr\.org$/.test(host)) return 'https://www.npr.org/';
  if (/nytimes\.com$/.test(host)) return 'https://www.nytimes.com/';
  if (/ft\.com$/.test(host)) return 'https://www.ft.com/';
  if (/wsj\.com$/.test(host)) return 'https://www.wsj.com/';
  try {
    const u = new URL(String(sampleUrl || ''));
    return u.origin + '/';
  } catch {
    return host ? ('https://' + host + '/') : '';
  }
}

function buildManualLoginChecklist(deepItems) {
  const grouped = new Map();
  for (const item of deepItems || []) {
    const blockedReason = String(item && item.blocked_reason || '').trim();
    if (!blockedReason || !['login_wall', 'captcha', 'anti_bot'].includes(blockedReason)) continue;
    const host = resolveChecklistHost(item);
    if (!host) continue;
    const existing = grouped.get(host) || {
      host,
      login_url: buildLoginUrlForHost(host, item && item.url),
      reason_labels: [],
      blocked_count: 0,
      sample_titles: [],
      sample_urls: [],
      manual_action: blockedReason === 'captcha' ? '打开站点并完成人机验证/登录' : '打开站点并补齐登录态'
    };
    existing.blocked_count += 1;
    existing.reason_labels = Array.from(new Set(existing.reason_labels.concat(blockedReasonLabel(blockedReason))));
    if (item && item.title && existing.sample_titles.length < 5) existing.sample_titles.push(cleanSummaryText(item.title, 120));
    if (item && item.url && existing.sample_urls.length < 5) existing.sample_urls.push(item.url);
    grouped.set(host, existing);
  }
  return {
    generated_at: new Date().toISOString(),
    out_path: OUT,
    total_sites: grouped.size,
    sites: Array.from(grouped.values()).sort((a, b) => b.blocked_count - a.blocked_count || a.host.localeCompare(b.host))
  };
}

function writeManualLoginChecklist(checklist) {
  const jsonPath = outputVariantPath('_login_checklist.json');
  const mdPath = outputVariantPath('_login_checklist.md');
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(checklist, null, 2), 'utf-8');
  let md = `# 手动登录清单\n\n生成时间：${checklist.generated_at}\n\n`;
  md += `需要补登录态的网站：${checklist.total_sites} 个\n\n`;
  if (!checklist.sites.length) {
    md += '当前这轮抓取没有识别到登录墙/验证码站点。\n';
  } else {
    checklist.sites.forEach((site, idx) => {
      md += `## ${idx + 1}. ${site.host}\n\n`;
      md += `- 登录入口：${site.login_url || '—'}\n`;
      md += `- 阻断类型：${(site.reason_labels || []).join(' / ') || '—'}\n`;
      md += `- 命中次数：${site.blocked_count}\n`;
      md += `- 操作建议：${site.manual_action}\n`;
      if (site.sample_titles && site.sample_titles.length) md += `- 示例标题：${site.sample_titles.join(' | ')}\n`;
      if (site.sample_urls && site.sample_urls.length) md += `- 示例链接：${site.sample_urls.join(' | ')}\n`;
      md += '\n';
    });
  }
  fs.writeFileSync(mdPath, md, 'utf-8');
  return { jsonPath, mdPath };
}

function persistOutputPayload(out) {
  fs.mkdirSync(require('path').dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf-8');
}

async function backfillRemainingSummaries(items, deepMap, batchSummaryMap, fetchTime, options) {
  const limit = Math.max(0, Number(options && options.limit) || 0);
  const targets = [];
  for (const item of items || []) {
    const preview = buildNewsRecord(item, deepMap, batchSummaryMap, fetchTime);
    if (isFallbackSummary(preview.summary_zh)) targets.push(item);
  }
  if (!targets.length || limit === 0) {
    return { filled: 0, targeted: 0, pending: targets.length };
  }
  const selectedTargets = targets.slice(0, limit);
  let filled = 0;
  for (const item of selectedTargets) {
    const titleKey = normalizeTitleKey(item.title || '');
    const deepInfo = deepMap.get(titleKey);
    const sourceText = ((deepInfo && deepInfo.deep && deepInfo.deep.raw) || item.desc || item.title || '');
    const summarized = await summarizeItemToChinese(item, sourceText);
    if (!isUsableChineseSummary(summarized.summary, item.title)) continue;
    item.summary_zh = summarized.summary;
    if (deepInfo && deepInfo.deep) {
      deepInfo.deep.sum = summarized.summary;
    } else {
      item.deep = Object.assign({}, item.deep || {}, { sum: summarized.summary });
    }
    filled += 1;
  }
  return { filled, targeted: selectedTargets.length, pending: targets.length };
}

// ─── 主函数 ──────────────────────────────────────
async function main() {
  console.log('📰 林影研报 v5（多语言聚合）');
  console.log('='.repeat(50));

  let browserSession;
  const items = [];
  let previousOut = null;
  if (fs.existsSync(OUT)) {
    try { previousOut = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {}
  }

  // ── 公共新闻搜索：Google/Bing News 作为公开补充层（中英双语） ─────────
  console.log('\n📡 公共新闻搜索(中英)...');
  const searchSpecs = [];
  ENGLISH_SEARCH_QUERIES.forEach(query => {
    ENGLISH_SEARCH_ENGINES.forEach(engine => {
      searchSpecs.push({ engine, query, localeKey: 'en' });
    });
  });
  CHINESE_SEARCH_QUERIES.forEach(query => {
    ENGLISH_SEARCH_ENGINES.forEach(engine => {
      searchSpecs.push({ engine, query, localeKey: 'zh' });
    });
  });
  const searchRs = await Promise.allSettled(searchSpecs.map(spec => searchNewsRss(spec.engine, spec.query, spec.localeKey)));
  searchRs.forEach((result, idx) => {
    const spec = searchSpecs[idx];
    if (result.status === 'fulfilled' && result.value.length) {
      items.push(...result.value);
      const langLabel = spec.localeKey === 'zh' ? 'zh' : 'en';
      console.log('  ' + langLabel + ' ' + spec.engine + ' "' + spec.query + '" ' + result.value.length);
    }
  });

  console.log('\n📡 易获取英文RSS...');
  const directRssRs = await Promise.allSettled(EASY_ENGLISH_RSS_FEEDS.map(([n, u]) => rss(u, n)));
  for (const r of directRssRs) {
    if (r.status === 'fulfilled' && r.value.length) {
      items.push(...r.value);
      console.log('  ' + r.value[0].platform + ' ' + r.value.length);
    }
  }

  console.log('\n📡 原有英文媒体RSS...');
  const legacyRssRs = await Promise.allSettled(LEGACY_ENGLISH_RSS_FEEDS.map(([n, u]) => rss(u, n)));
  for (const r of legacyRssRs) {
    if (r.status === 'fulfilled' && r.value.length) {
      items.push(...r.value);
      console.log('  ' + r.value[0].platform + ' ' + r.value.length);
    }
  }

  console.log('\n📡 可选社媒RSS...');
  const socialRssRs = await Promise.allSettled(OPTIONAL_SOCIAL_RSS_FEEDS.map(([n, u]) => rss(u, n)));
  for (const r of socialRssRs) {
    if (r.status === 'fulfilled' && r.value.length) {
      items.push(...r.value);
      console.log('  ' + r.value[0].platform + ' ' + r.value.length);
    }
  }

  // ── 中文热榜：优先 API，Playwright 只做补抓/知乎 ─────────────
  console.log('\n📡 中文热榜(API)...');
  const [wbApi, bbApi, bdApi] = await Promise.all([
    weiboAPI(),
    bilibiliAPI(),
    baiduAPI()
  ]);
  if (wbApi.length) { items.push(...wbApi.map(x => Object.assign({}, x, { platform: '微博', lang: 'zh', src: 'weibo-api' }))); console.log('  微博 ' + wbApi.length); }
  if (bbApi.length) { items.push(...bbApi.map(x => Object.assign({}, x, { platform: 'B站', lang: 'zh', src: 'bilibili-api' }))); console.log('  B站 ' + bbApi.length); }
  if (bdApi.length) { items.push(...bdApi.map(x => Object.assign({}, x, { platform: '百度', lang: 'zh', src: 'baidu-api' }))); console.log('  百度 ' + bdApi.length); }

  // ── Playwright：知乎 + API 失败平台补抓（串行，避免 goto 冲突）──
  try {
    console.log('\n📡 Playwright补抓...');
    browserSession = await openBrowserSession('playwright');
    const ctx = await getSessionContext(browserSession);
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});

    if (!wbApi.length) {
      const wb = await weiboMCP(page);
      if (wb.length) { items.push(...wb.map(x => Object.assign({}, x, { platform: '微博', lang: 'zh', src: 'weibo-mcp' }))); console.log('  微博补抓 ' + wb.length); }
    }

    if (!bbApi.length) {
      const bb = await bilibiliPW(page);
      if (bb.length) { items.push(...bb.map(x => Object.assign({}, x, { platform: 'B站', lang: 'zh', rank: 0, src: 'bilibili-pw' }))); console.log('  B站补抓 ' + bb.length); }
    }

    if (!bdApi.length) {
      const bd = await baiduPW(page);
      if (bd.length) { items.push(...bd.map(x => Object.assign({}, x, { platform: '百度', lang: 'zh', rank: 0, src: 'baidu-pw' }))); console.log('  百度补抓 ' + bd.length); }
    }

    const zh = await zhihu(page);
    if (zh.length) { items.push(...zh.map(x => Object.assign({}, x, { platform: '知乎', lang: 'zh', rank: 0, src: 'zhihu-pw' }))); console.log('  知乎 ' + zh.length); }

    await page.close().catch(() => {});
    await closeBrowserSession(browserSession);
  } catch (e) {
    await closeBrowserSession(browserSession);
    console.log('  Playwright失败:', e.message.slice(0, 80));
  }

  // ── 去重 ─────────────────────────────────────
  const seen = new Set();
  const uniq = items.filter(x => {
    if (isExcludedNewsItem(x)) return false;
    const k = (x.title || '').slice(0, 20);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const zhCount = uniq.filter(x => x.lang === 'zh').length;
  const enCount = uniq.filter(x => x.lang === 'en').length;
  console.log('\n总计:' + uniq.length + '（中文' + zhCount + '/英文' + enCount + '）');

  // ── 筛选 ─────────────────────────────────────
  const sc = uniq.map(x => {
    const s = score(x);
    return Object.assign({}, x, { sc: s.sc, kw: s.kw, reason: s.reason });
  }).sort((a, b) => b.sc - a.sc);

  const pass = sc.filter(x => x.sc >= MIN_SCORE);
  const todo = pass.slice(0, MAX_DEEP);
  console.log('达标(' + MIN_SCORE + '):' + pass.length + ' 深度:' + todo.length);
  todo.slice(0, 5).forEach((x, i) => {
    console.log(' ' + (i + 1) + '.[' + x.platform + '] ' + x.title.slice(0, 35) + ' (' + (x.sc * 100).toFixed(0) + '%)');
  });

  // ── 深度读取 ─────────────────────────────────
  let deepItems = [];
  let deepBrowserSession;
  try {
    deepBrowserSession = await openBrowserSession('deep');
    const ctx = await getSessionContext(deepBrowserSession);
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});

    console.log('\n📖 深度读取...');
    for (const x of todo) {
      const r = await deep(page, x);
      deepItems.push(r);
      console.log(' ' + (r.err ? '⚠️' : '✅') + ' ' + x.platform + ': ' + x.title.slice(0, 25));
      await page.waitForTimeout(500);
    }

    await page.close().catch(() => {});
    if (deepBrowserSession && deepBrowserSession.shouldClose) await ctx.close().catch(() => {});
    await closeBrowserSession(deepBrowserSession);
  } catch (e) {
    await closeBrowserSession(deepBrowserSession);
    deepItems = todo.map(x => Object.assign({}, x, { deep: null, err: e.message.slice(0, 80) }));
  }

  // ── Batch summarizer：其余达标项分批总结，并对失败项逐条兜底 ──────────────
  const deepTitles = new Set(deepItems.filter(x => x.deep != null && !isFallbackSummary(x.deep.sum || '')).map(x => normalizeTitleKey(x.title)));
  const remaining = pass.filter(x => !deepTitles.has(normalizeTitleKey(x.title)));
  let batchSummaries = [];
  if (remaining.length > 0) {
    console.log('\n📋 Batch summarizer: ' + remaining.length + ' 条剩余达标新闻...');
    const chunks = chunkArray(remaining, 5);
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const batchText = chunk.map((x, idx) =>
        `[${idx + 1}] 标题：${(x.title || '').slice(0, 100)}\n简介：${((x.desc || '').replace(/<[^>]+>/g, '')).slice(0, 240)}`
      ).join('\n\n');
      const batchPayload = await requestSummaryPayload([
        {
          role: 'system',
          content: '你是一个新闻批量压缩器，不是摘录器。用户会发送多条新闻标题和简介，你要先提炼每条新闻的主体、动作和结果，再压成一句中文总结。严禁照抄标题，严禁写成“主要讲述/围绕/关于”，严禁只摘原句片段。你必须且只能输出一个JSON数组，不要输出任何其他文字。JSON格式：[{"index":1,"summary":"一句话中文摘要（25-40字，必须有主体+动作+关键信息，不得复制原标题）"}]。index 必须对应输入编号。'
        },
        {
          role: 'user',
          content: batchText.slice(0, 3600)
        }
      ], 700, 30000);
      const chunkSummaries = extractBatchSummariesFromPayload(batchPayload, chunk);
      const chunkSummaryMap = new Map(chunkSummaries.map(x => [normalizeTitleKey(x.title), x.summary]));
      for (const item of chunk) {
        const titleKey = normalizeTitleKey(item.title || '');
        let summary = chunkSummaryMap.get(titleKey) || '';
        if (!isUsableChineseSummary(summary, item.title)) {
          const single = await summarizeItemToChinese(item, item.desc || item.title || '');
          summary = single.summary;
        }
        batchSummaries.push({
          title: item.title || '',
          summary: isUsableChineseSummary(summary, item.title) ? summary : buildChineseFallback(item, item.desc || item.title || '')
        });
      }
      console.log('[batch] chunk ' + (i + 1) + '/' + chunks.length + ' 完成：' + chunk.length + ' 条');
    }
  }

  // ── 输出 ─────────────────────────────────────
  const fetchTime = new Date().toISOString();
  const batchSummaryMap = new Map(batchSummaries.map(x => [normalizeTitleKey(x.title || ''), x.summary]));
  const deepMap = new Map(deepItems.map(x => [normalizeTitleKey(x.title || ''), x]));
  let out = buildOutputPayload(sc, pass, deepMap, batchSummaryMap, fetchTime, uniq, zhCount, enCount, deepItems, batchSummaries);
  const loginChecklist = buildManualLoginChecklist(deepItems);
  const loginChecklistPaths = writeManualLoginChecklist(loginChecklist);
  out.manual_login_checklist = {
    total_sites: loginChecklist.total_sites,
    json_path: loginChecklistPaths.jsonPath,
    md_path: loginChecklistPaths.mdPath
  };

  if ((out.stats.total || 0) === 0) {
    const previousTotal = previousOut && previousOut.stats && previousOut.stats.total || 0;
    const previousDate = previousOut && previousOut.date || '';
    if (previousTotal > 0) {
      console.log('\n⚠️ 本次抓取结果为 0，保留现有 latest.json 不覆盖。上一份结果日期：' + previousDate + '，总数：' + previousTotal);
      return previousOut;
    }
    throw new Error('本次抓取结果为 0，且没有可回退的旧结果');
  }

  // 先落一份可消费快照，避免尾部摘要补全阻塞主工作流继续。
  persistOutputPayload(out);
  const deepSuccess = deepItems.filter(x => !x.err).length;
  console.log('\n✅ 写入:' + OUT);
  console.log('  中文' + zhCount + ' 英文' + enCount + ' 达标' + pass.length + ' 深度尝试' + deepItems.length + ' 成功' + deepSuccess + ' 批量' + batchSummaries.length);
  console.log('[auth] 手动登录清单 ' + loginChecklist.total_sites + ' 个站点：' + loginChecklistPaths.mdPath);

  const backfillMeta = await backfillRemainingSummaries(sc, deepMap, batchSummaryMap, fetchTime, { limit: SUMMARY_BACKFILL_LIMIT });
  if (backfillMeta.pending > 0 && backfillMeta.targeted === 0) {
    console.log('[summary] 已保留 ' + backfillMeta.pending + ' 条回退摘要，不阻塞 latest.json 写盘');
  } else if (backfillMeta.targeted > 0) {
    out = buildOutputPayload(sc, pass, deepMap, batchSummaryMap, fetchTime, uniq, zhCount, enCount, deepItems, batchSummaries);
    out.manual_login_checklist = {
      total_sites: loginChecklist.total_sites,
      json_path: loginChecklistPaths.jsonPath,
      md_path: loginChecklistPaths.mdPath
    };
    persistOutputPayload(out);
    console.log('[summary] 非重点补译完成：' + backfillMeta.filled + '/' + backfillMeta.targeted + ' 条');
    if (backfillMeta.pending > backfillMeta.targeted) {
      console.log('[summary] 其余 ' + (backfillMeta.pending - backfillMeta.targeted) + ' 条继续保留回退摘要');
    }
  }
  return out;
}

main().catch(e => { console.error('❌', e.message); process.exit(1); })
  .finally(() => { closeBrowserSession(_pwBrowserSession).catch(() => {}); });
