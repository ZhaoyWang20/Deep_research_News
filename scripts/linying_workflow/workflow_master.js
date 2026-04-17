#!/usr/bin/env node
/**
 * 林影研报 · Workflow Master v5
 *
 * 核心：新闻优先 + 反馈循环 + 三段推送 + movie_library 持久化
 *
 * 新增硬规则：
 * - 电影深研结果持久化至 movie_library/
 * - 固定层（profile）不被当天新闻覆盖
 * - reviewer 问5个核心问题
 * - 缓存命中时不默认重跑整部深研
 *
 * 流程：A→B→C→D→E→F→G→H
 *         ↑________↓（E深研→F扩展→G验证，循环判断）
 */
const https = require('https');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = path.resolve(__dirname, '../..');
const NEWS_JSON = `${BASE}/data/hotspot_news/latest.json`;
const RAW_NEWS = `${BASE}/projects/linying/deep_research/raw_news`;
const STAGES = `${BASE}/projects/linying/deep_research/stages`;
const MOVIE_LIB = `${BASE}/projects/linying/deep_research/movie_library`;
const DAILY_LINKS = `${BASE}/projects/linying/deep_research/daily_links`;
const EXPORTS = `${BASE}/projects/linying/deep_research/exports`;
const REVIEW_LOGS = `${BASE}/projects/linying/deep_research/review_logs`;
const BRIEFINGS = `${BASE}/projects/linying/deep_research/briefings`;
const MOVIE_EXCLUSIONS = `${BASE}/projects/linying/deep_research/config/movie_exclusions.json`;
const MOVIE_RULES = `${BASE}/projects/linying/deep_research/config/movie_rules.json`;
let MOVIE_RULES_CACHE = null;
function getHongKongDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}
function getHongKongDateFrom(input) {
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
const TODAY = getHongKongDate();
const RUN_ID = `${TODAY}-${Date.now()}`;
const MOVIE_DEEP = 3;
const MOVIE_POOL_TARGET = 12;
const DIRECT_KEY = process.env.MINIMAX_API_KEY || '';
const DIRECT_MODEL = 'MiniMax-M2.7';
const DIRECT_BASE_URL = 'https://api.minimaxi.com/anthropic/v1/messages';
const ANIMATION_HINTS = ['animation','animated','pixar','disney','dreamworks','ghibli','illumination','laika','zootopia','inside out','coco','up','ratatouille','cars','monsters inc','monsters, inc.','kung fu panda','how to train your dragon','shrek','the croods','moana','frozen','soul','the incredibles','sing'];
const CLIMATE_HINTS = ['climate','气候','global warming','warming','carbon','emission','emissions','net zero','greenhouse','极端天气','减排','环保','环境危机'];
const SEQUEL_HINTS = ['2','ii','part 2','chapter 2','returns','again','reborn','resurrection','the final chapter','sequel','续作','第二部','前作'];
const ENGLISH_MOVIES_ONLY = !/^(0|false|no|off)$/i.test(String(process.env.LINYING_ENGLISH_MOVIES_ONLY || '1'));
const ENGLISH_LANGUAGE_ALLOWLIST_CODES = new Set([
  '1985','argo','cars','chimp_empire','coco','darkest_hour','django_unchained','fallout','gone_girl','greyhound',
  'hacksaw_ridge','how_to_train_your_dragon','joker','kung_fu_panda','mad_max__fury_road','monsters__inc_','nobody',
  'ratatouille','rise_of_the_planet_of_the_apes','shrek','spirit','syriana','the_big_short','the_breadwinner',
  'the_covenant','the_handmaid_s_tale','the_hunger_games','the_king_s_speech','the_mauritanian','the_social_dilemma',
  'the_truman_show','up','war_dogs','white_house_down','zootopia'
]);
const NON_ENGLISH_MOVIE_CODE_DENYLIST = new Set([
  'a_penny','ashfall','bad_genius','balloon','banlieue_13','curse_of_the_golden_flower','ghost_in_the_shell','iron_dome',
  'odd_taxi','parasite','persepolis','spring_in_seoul','steel_rain','the_front_line','the_great_guarder'
]);
const NON_ENGLISH_EXPLICIT_RE = /(非英语电影|以希伯来语为主要语言|全片藏语对白|韩语(?:片|电影)?|法语(?:片|电影)?|日语(?:片|电影)?|西班牙语(?:片|电影)?|德语(?:片|电影)?|俄语(?:片|电影)?|阿拉伯语(?:片|电影)?|泰语(?:片|电影)?|粤语(?:片|电影)?|普通话(?:片|电影)?|朝鲜语(?:片|电影)?|波斯语(?:片|电影)?|韩国电影|日本电影|泰国电影|法国动作电影|法国科幻动作电影|韩国战争片|国产动画|中国藏族作家导演)/i;
const NON_LATIN_ORIGINAL_TITLE_RE = /[（(][^()（）]{0,24}[ぁ-んァ-ン가-힣а-яА-Я][^()（）]{0,40}[)）]/;
const DEFAULT_FEISHU_TARGET = process.env.LINYING_DEFAULT_FEISHU_TARGET || '';
const DEFAULT_FEISHU_OPEN_ID = process.env.LINYING_FEISHU_OPEN_ID || process.env.FEISHU_OPEN_ID || '';
function deriveDefaultFeishuTarget() {
  if (DEFAULT_FEISHU_TARGET) return DEFAULT_FEISHU_TARGET;
  if (DEFAULT_FEISHU_OPEN_ID) return `user:${DEFAULT_FEISHU_OPEN_ID}`;
  return '';
}
const STEP_A_FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const MIN_FINAL_BRIEFING_COUNT = Math.max(1, parseInt(process.env.LINYING_MIN_BRIEFINGS || '3', 10) || 3);
const MAX_REWORK_ROUNDS = Math.max(1, parseInt(process.env.LINYING_MAX_REWORK_ROUNDS || '5', 10) || 5);
const MAX_NEWS_REFRESH_ROUNDS = Math.max(0, parseInt(process.env.LINYING_MAX_NEWS_REFRESH_ROUNDS || '2', 10) || 2);
const REFILL_BATCH_SIZE = Math.max(2, parseInt(process.env.LINYING_REFILL_BATCH_SIZE || '3', 10) || 3);
const REFILL_LIBRARY_OPTION_LIMIT = 24;
const REFILL_EXTERNAL_OPTION_LIMIT = 10;
const REWORK_NEWS_HINT_LIMIT = Math.max(6, parseInt(process.env.LINYING_REWORK_NEWS_HINT_LIMIT || '12', 10) || 12);
const FOCUS_NEWS_LOOKBACK_DAYS = Math.max(1, parseInt(process.env.LINYING_FOCUS_NEWS_LOOKBACK_DAYS || '5', 10) || 5);
const FOCUS_NEWS_MAX_ITEMS = Math.max(8, parseInt(process.env.LINYING_FOCUS_NEWS_MAX_ITEMS || '18', 10) || 18);
const FOCUS_NEWS_SEARCH_QUERY_LIMIT = Math.max(2, parseInt(process.env.LINYING_FOCUS_NEWS_SEARCH_QUERY_LIMIT || '4', 10) || 4);
const FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT = Math.max(2, parseInt(process.env.LINYING_FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT || '6', 10) || 6);
const FOCUS_NEWS_SEARCH_RESULTS_PER_QUERY = Math.max(4, parseInt(process.env.LINYING_FOCUS_NEWS_SEARCH_RESULTS_PER_QUERY || '8', 10) || 8);
const FOCUS_NEWS_SEARCH_TIMEOUT_MS = Math.max(5000, parseInt(process.env.LINYING_FOCUS_NEWS_SEARCH_TIMEOUT_MS || '15000', 10) || 15000);
const FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT = Math.max(4, parseInt(process.env.LINYING_FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT || '8', 10) || 8);

const DELIVERY_CHANNEL = process.env.LINYING_DELIVERY_CHANNEL || 'feishu';
const DELIVERY_TARGET = process.env.LINYING_DELIVERY_TARGET || (DELIVERY_CHANNEL === 'feishu' ? deriveDefaultFeishuTarget() : '');
const ACTIVE_PROJECT = String(process.env.LINYING_ACTIVE_PROJECT || '').trim();
// `LINYING_HEADLESS` is for execution mode only and must not implicitly disable Feishu delivery.
// Use `LINYING_DISABLE_DELIVERY=1` (or DELIVERY_CHANNEL=none/headless) when delivery should be skipped.
const DELIVERY_DISABLED = /^(1|true|yes|on)$/i.test(String(process.env.LINYING_DISABLE_DELIVERY || ''));
const NEWS_LOOKUP_PATHS = [`${STAGES}/news_priority/annotated.json`, NEWS_JSON];
let NEWS_LOOKUP_CACHE = null;
let NEWS_LOOKUP_LIST_CACHE = null;


// ─── Utilities ────────────────────────────────
const log = (s, m) => console.log(`[${new Date().toISOString().slice(11,19)}][${s}] ${m}`);
const exists = p => { try { fs.accessSync(p); return true; } catch { return false; } };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(d, null, 2), 'utf8'); };
const readTxt = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));
const ANCHOR_HINT_RE = /(assembly|congress|senate|parliament|ministry|court|palace|white house|blue house|capitol|camp|border|strait|gulf|bay|bridge|airport|station|republic|kingdom|dynasty|coup|massacre|treaty|city|district|province|国会|议会|白宫|青瓦台|国防部|司令部|法院|大学|边境|海峡|港|湾|桥|河|宫|站|机场|共和国|王国|政变|遇刺|弹劾|屠杀|条约|总部|首都)/i;

function compactText(value) {
  return String(value == null ? '' : value).replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim();
}

function truncateText(value, maxLen) {
  var text = compactText(value);
  if (!maxLen || text.length <= maxLen) return text;
  return text.slice(0, maxLen) + '...';
}

function uniqStrings(list) {
  return Array.from(new Set((list || []).map(compactText).filter(Boolean)));
}

function flattenText(value) {
  if (Array.isArray(value)) return value.map(flattenText).join(' ');
  if (value && typeof value === 'object') return Object.values(value).map(flattenText).join(' ');
  return compactText(value);
}

function normalizeListField(value) {
  if (Array.isArray(value)) return uniqStrings(value.map(flattenText));
  if (typeof value === 'string') return uniqStrings(value.split(/[；;，,、|\n]/));
  return [];
}

function extractAnchorFragments(text, limit) {
  var raw = compactText(text);
  if (!raw) return [];
  var parts = raw
    .split(/[；;。.!?\n]/)
    .concat(raw.split(/[，,、|:：]/))
    .map(compactText)
    .filter(Boolean);
  return uniqStrings(parts.filter(function(part){
    if (part.length < 2 || part.length > 80) return false;
    return ANCHOR_HINT_RE.test(part) || /[A-Z][a-z]{2,}/.test(part) || /[\u4e00-\u9fff]{2,}/.test(part);
  })).slice(0, limit || 10);
}

function formatAnchorList(list, limit) {
  return uniqStrings(list).slice(0, limit || 6).join(' / ') || '—';
}

const HOLIDAY_WINDOW_DAYS = 10;
const HOLIDAY_CACHE = {};

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatIsoDateParts(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function calendarDayDiff(left, right) {
  var a = new Date(left);
  var b = new Date(right);
  if (!a || Number.isNaN(a.getTime()) || !b || Number.isNaN(b.getTime())) return 9999;
  var utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  var utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcA - utcB) / 86400000);
}

function easterSundayDate(year) {
  var a = year % 19;
  var b = Math.floor(year / 100);
  var c = year % 100;
  var d = Math.floor(b / 4);
  var e = b % 4;
  var f = Math.floor((b + 8) / 25);
  var g = Math.floor((b - f + 1) / 3);
  var h = (19 * a + b - d - g + 15) % 30;
  var i = Math.floor(c / 4);
  var k = c % 4;
  var l = (32 + 2 * e + 2 * i - h - k) % 7;
  var m = Math.floor((a + 11 * h + 22 * l) / 451);
  var month = Math.floor((h + l - 7 * m + 114) / 31);
  var day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatIsoDateParts(year, month, day);
}

function qingmingDate(year) {
  var y = year % 100;
  var day = Math.floor(y * 0.2422 + 4.81) - Math.floor(y / 4);
  var exceptions = {
    2008: 4,
    2026: 5
  };
  if (exceptions[year]) day = exceptions[year];
  return formatIsoDateParts(year, 4, day);
}

function thanksgivingDate(year) {
  var d = new Date(year, 10, 1);
  var firstThursday = 1 + ((11 - d.getDay()) % 7);
  return formatIsoDateParts(year, 11, firstThursday + 21);
}

function holidayCatalog(year) {
  if (HOLIDAY_CACHE[year]) return HOLIDAY_CACHE[year];
  var easter = new Date(`${easterSundayDate(year)}T00:00:00`);
  var goodFriday = new Date(easter);
  goodFriday.setDate(goodFriday.getDate() - 2);
  HOLIDAY_CACHE[year] = [
    { name: '元旦', date: formatIsoDateParts(year, 1, 1), themes: ['新年', '重启', '秩序更新'] },
    { name: '情人节', date: formatIsoDateParts(year, 2, 14), themes: ['爱情', '关系', '亲密'] },
    { name: '国际妇女节', date: formatIsoDateParts(year, 3, 8), themes: ['女性', '劳动', '身份'] },
    { name: '清明', date: qingmingDate(year), themes: ['追思', '祖先', '纪念'] },
    { name: '耶稣受难日', date: formatIsoDateParts(goodFriday.getFullYear(), goodFriday.getMonth() + 1, goodFriday.getDate()), themes: ['受难', '仪式', '停火'] },
    { name: '复活节', date: easterSundayDate(year), themes: ['复活', '牺牲', '救赎'] },
    { name: '地球日', date: formatIsoDateParts(year, 4, 22), themes: ['环境', '生态', '气候'] },
    { name: '劳动节', date: formatIsoDateParts(year, 5, 1), themes: ['劳动', '阶级', '工厂'] },
    { name: '万圣节', date: formatIsoDateParts(year, 10, 31), themes: ['恐惧', '怪物', '伪装'] },
    { name: '感恩节', date: thanksgivingDate(year), themes: ['家庭', '团聚', '亏欠'] },
    { name: '圣诞节', date: formatIsoDateParts(year, 12, 25), themes: ['节庆', '救赎', '消费'] }
  ];
  return HOLIDAY_CACHE[year];
}

function nearbyHolidaySignals(dateInput, windowDays) {
  var base = new Date((dateInput || TODAY) + 'T00:00:00');
  if (!base || Number.isNaN(base.getTime())) return [];
  var years = [base.getFullYear() - 1, base.getFullYear(), base.getFullYear() + 1];
  var seen = new Set();
  var rows = [];
  years.forEach(function(year){
    holidayCatalog(year).forEach(function(holiday){
      var key = `${holiday.name}-${holiday.date}`;
      if (seen.has(key)) return;
      seen.add(key);
      var offsetDays = calendarDayDiff(holiday.date, formatIsoDateParts(base.getFullYear(), base.getMonth() + 1, base.getDate()));
      if (Math.abs(offsetDays) > (windowDays || HOLIDAY_WINDOW_DAYS)) return;
      rows.push(Object.assign({}, holiday, { offset_days: offsetDays }));
    });
  });
  rows.sort(function(a, b){
    var diff = Math.abs(a.offset_days) - Math.abs(b.offset_days);
    if (diff !== 0) return diff;
    return a.date.localeCompare(b.date);
  });
  return rows;
}

function formatHolidaySignal(signal) {
  if (!signal) return '';
  var when = signal.offset_days === 0 ? '当天'
    : signal.offset_days > 0 ? `${signal.offset_days}天后`
    : `${Math.abs(signal.offset_days)}天前`;
  var theme = (signal.themes || []).slice(0, 2).join(' / ');
  return `${signal.name}（${when}${theme ? `，${theme}` : ''}）`;
}

function nearbyHolidayContextText(dateInput, windowDays) {
  var rows = nearbyHolidaySignals(dateInput, windowDays);
  if (!rows.length) return '无';
  return rows.map(formatHolidaySignal).join('；');
}

function normalizeScore(value, fallback) {
  var n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (n > 1) n = n / 100;
  if (n < 0) return fallback;
  return Math.max(0, Math.min(0.99, n));
}

function parseArgs(argv) {
  var out = { _positionals: [] };
  for (var i = 0; i < argv.length; i += 1) {
    var token = argv[i];
    if (!/^--/.test(token)) {
      out._positionals.push(token);
      continue;
    }
    var key = token.replace(/^--/, '');
    var next = argv[i + 1];
    if (next && !/^--/.test(next)) { out[key] = next; i += 1; }
    else out[key] = true;
  }
  return out;
}

function parseJsonArg(raw, name) {
  if (raw == null || raw === '') return null;
  try { return JSON.parse(raw); }
  catch (e) { throw new Error((name || 'JSON参数') + ' 解析失败: ' + e.message); }
}

const FOCUS_NEWS_ALIAS_RULES = [
  [/霍格木斯海峡/g, '霍尔木兹海峡'],
  [/霍格姆兹海峡/g, '霍尔木兹海峡'],
  [/霍格木兹海峡/g, '霍尔木兹海峡'],
  [/霍尔木斯海峡/g, '霍尔木兹海峡'],
  [/霍木兹海峡/g, '霍尔木兹海峡'],
  [/霍格木斯/g, '霍尔木兹'],
  [/霍格姆兹/g, '霍尔木兹'],
  [/霍格木兹/g, '霍尔木兹'],
  [/霍尔木斯/g, '霍尔木兹'],
  [/霍木兹/g, '霍尔木兹']
];

const FOCUS_NEWS_EN_HINT_RULES = [
  [/霍尔木兹海峡/g, ' Strait of Hormuz '],
  [/伊朗/g, ' Iran '],
  [/美军/g, ' US military '],
  [/(?:油价|燃油价格)/g, ' oil price '],
  [/封锁/g, ' blockade '],
  [/关闭/g, ' closure '],
  [/护航/g, ' escort '],
  [/监督/g, ' monitoring '],
  [/停火/g, ' ceasefire '],
  [/谈判/g, ' talks '],
  [/制裁/g, ' sanctions '],
  [/斩首/g, ' decapitation '],
  [/暗杀/g, ' assassination '],
  [/遇刺/g, ' assassination '],
  [/夺权/g, ' power shift '],
  [/接班/g, ' succession ']
];

function normalizeFocusNewsText(text) {
  var normalized = compactText(text);
  FOCUS_NEWS_ALIAS_RULES.forEach(function(rule){
    normalized = normalized.replace(rule[0], rule[1]);
  });
  return compactText(normalized);
}

function cleanFocusNewsCandidate(text) {
  return compactText(normalizeFocusNewsText(String(text || ''))
    .replace(/^[“"'`《〈【（(]+/, '')
    .replace(/[”"'`》〉】）)。！!？?,，、；;:：]+$/, '')
  );
}

function isGenericFocusNewsCandidate(text) {
  var raw = compactText(text);
  if (!raw) return true;
  return /^(进行研报流|做研报流|跑研报流|进行研报|做研报|跑研报|研报流|研报|新闻|报道|事件|问题|话题|相关|衍生|衍生事件|这个新闻|这条新闻|这个事件|这条事件|这个问题|这条问题)$/i.test(raw);
}

function containsResearchFlowIntent(text) {
  return /(?:进入|开始|启动)?\s*(?:进行|做|跑)(?:一轮)?研报(?:流)?|研报流/i.test(compactText(text));
}

function finalizeFocusNewsCandidate(text, contextText) {
  var context = normalizeFocusNewsText(contextText || '');
  var raw = cleanFocusNewsCandidate(text);
  if (!raw) return '';

  raw = compactText(raw
    .replace(/(?:请|麻烦|帮我|请你)\s*/ig, '')
    .replace(/^(?:就|围绕|针对|基于|拿|以)\s*/ig, '')
    .replace(/(?:这个|这条)(?:新闻|事件|问题|话题)?/g, '')
    .replace(/(?:相关的|相关|类似的|类似|衍生的|衍生)\s*/g, ' ')
    .replace(/(?:等等|等一系列|等)(?:衍生)?(?:新闻|事件|问题|话题)?/g, ' ')
    .replace(/(?:进行|做|跑)(?:一轮)?研报(?:流)?/ig, ' ')
    .replace(/(?:来|去)\s*(?:进行|做|跑)?研报(?:流)?/ig, ' ')
    .replace(/现在/g, ' ')
    .replace(/\s*[,，;；、]\s*/g, '，')
    .replace(/(?:以及|并且|同时|还有|外加)\s*/g, '，')
    .replace(/\s+/g, ' ')
  );

  var clauses = raw.split(/[，,；;。]/).map(function(clause){
    return compactText(clause
      .replace(/^(?:以及|还有|并且|同时)\s*/g, '')
      .replace(/(?:新闻|事件|问题|话题)(?:本身|本体)?$/g, '')
    );
  }).filter(function(clause){
    return clause && !isGenericFocusNewsCandidate(clause);
  });

  var condensed = compactText((clauses.length ? clauses.slice(0, 3).join(' ') : raw).replace(/\s+/g, ' '));
  if (!clauses.length) {
    var fragments = splitFocusPhraseFragments(context + ' ' + raw).filter(function(fragment){
      return fragment && !isGenericFocusNewsCandidate(fragment);
    });
    if (fragments.length >= 2) condensed = compactText(fragments.slice(0, 3).join(' '));
  }
  if (isGenericFocusNewsCandidate(condensed)) return '';
  return condensed.slice(0, 64);
}

function extractFocusNewsQuery(text) {
  var raw = cleanFocusNewsCandidate(text);
  if (!raw) return '';

  var patterns = [
    /(?:请|麻烦|帮我|请你)?\s*围绕\s*(.+?)\s*(?:这个|这条)?新闻\s*(?:来|进行|做|跑)?研报流(?:吧|即可|就行)?/i,
    /(?:请|麻烦|帮我|请你)?\s*围绕\s*(.+?)\s*(?:这个|这条)?新闻/i,
    /(?:请|麻烦|帮我|请你)?\s*就(?:围绕)?(?:这个|这条)?\s*(.+?)\s*新闻\s*(?:来|去|给我)?跑(?:一轮)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*拿\s*(.+?)\s*当(?:核心|主线|起点)?新闻\s*(?:来|去)?(?:做|跑)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*基于\s*(.+?)\s*(?:这个|这条)?新闻\s*(?:往外扩|展开|延展)?\s*(?:来|去)?(?:做|跑)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*以\s*(.+?)\s*为(?:核心|主线|起点)\s*(?:进行|做|跑)?研报流/i,
    /(?:请|麻烦|帮我|请你)?\s*以\s*(.+?)\s*(?:这条|这个)?新闻\s*为(?:核心|主线|起点)\s*(?:进行|做|跑)?研报流/i,
    /(?:请|麻烦|帮我|请你)?\s*针对\s*(.+?)\s*(?:这个|这条)?新闻\s*(?:来|去)?(?:做|跑)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*就\s*(.+?)\s*(?:这个|这条)?新闻\s*(?:来|去)?(?:做|跑)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*围绕\s*(.+?)\s*(?:这个|这条)?(?:事件|问题|话题)\s*(?:来|进行|做|跑)?研报流(?:吧|即可|就行)?/i,
    /(?:请|麻烦|帮我|请你)?\s*就\s*(.+?)\s*(?:这个|这条)?(?:事件|问题|话题)\s*(?:来|去)?(?:做|跑|进行)?研报(?:流)?/i,
    /(?:请|麻烦|帮我|请你)?\s*针对\s*(.+?)\s*(?:这个|这条)?(?:事件|问题|话题)\s*(?:来|去)?(?:做|跑|进行)?研报(?:流)?/i,
    /(?:please\s+)?(?:focus on|around)\s+(.+?)\s+(?:this\s+)?news(?:\s+for\s+research)?/i
  ];

  for (var i = 0; i < patterns.length; i += 1) {
    var match = raw.match(patterns[i]);
    if (match && match[1]) {
      var finalized = finalizeFocusNewsCandidate(match[1], raw);
      if (finalized) return finalized;
    }
  }

  if (containsResearchFlowIntent(raw)) {
    var manualCandidate = compactText(raw
      .replace(/^(?:请|麻烦|帮我|请你)\s*/ig, '')
      .replace(/^(?:就|围绕|针对|基于|拿|以)\s*/ig, '')
      .replace(/\s*(?:来|去)?\s*(?:进行|做|跑)(?:一轮)?研报(?:流)?(?:吧|即可|就行)?$/ig, '')
      .replace(/\s*(?:进入|开始|启动)\s*研报流(?:吧|即可|就行)?$/ig, '')
    );
    var manualFinalized = finalizeFocusNewsCandidate(manualCandidate, raw);
    if (manualFinalized) return manualFinalized;
  }

  var stripped = raw
    .replace(/^(请|麻烦|帮我|请你)\s*/i, '')
    .replace(/^就(?:围绕)?(?:这个|这条)?\s*/i, '')
    .replace(/^拿\s*/i, '')
    .replace(/^基于\s*/i, '')
    .replace(/^针对\s*/i, '')
    .replace(/\s*(进行|做|跑)研报流(?:吧|即可|就行)?$/i, '')
    .replace(/\s*跑(?:一轮)?研报(?:流)?(?:吧|即可|就行)?$/i, '')
    .replace(/\s*(?:来|去)?做研报(?:流)?(?:吧|即可|就行)?$/i, '')
    .replace(/\s*(?:来|去)?跑研报(?:流)?(?:吧|即可|就行)?$/i, '')
    .replace(/\s*往外扩(?:展)?(?:来|去)?(?:做|跑)?研报(?:流)?(?:吧|即可|就行)?$/i, '')
    .replace(/\s*当(?:核心|主线|起点)?新闻$/i, '')
    .replace(/\s*(这个|这条)?新闻$/i, '')
    .replace(/^围绕\s*/i, '')
    .replace(/^以\s*/i, '')
    .replace(/\s*为(?:核心|主线|起点)$/i, '');
  stripped = finalizeFocusNewsCandidate(stripped, raw);
  return stripped;
}

function resolveFocusNewsQuery(cliArgs) {
  var args = cliArgs || {};
  var explicitKeys = ['focus-news', 'focus-query', 'user-intent', 'user-request', 'intent', 'task', 'query'];
  var candidates = [];
  explicitKeys.forEach(function(key){
    if (args[key]) candidates.push({ value: args[key], explicit: key === 'focus-news' || key === 'focus-query' });
  });
  if (Array.isArray(args._positionals) && args._positionals.length) {
    candidates.push({ value: args._positionals.join(' '), explicit: false });
  }

  for (var i = 0; i < candidates.length; i += 1) {
    var raw = compactText(candidates[i].value);
    if (!raw) continue;
    var extracted = extractFocusNewsQuery(raw);
    if (extracted) return extracted;
    if (candidates[i].explicit) return cleanFocusNewsCandidate(raw);
  }
  return '';
}

const CLI_ARGS = parseArgs(process.argv.slice(2));
const REUSE_NEWS = !!CLI_ARGS['reuse-news'] || /^(1|true|yes|on)$/i.test(String(process.env.LINYING_REUSE_NEWS || ''));

function state(s, m = {}) {
  writeJson(`${STAGES}/_workflow_state.json`, Object.assign({ current_step: s, status: s, updated_at: new Date().toISOString(), run_id: RUN_ID }, m));
}

function sp(step, name, data) {
  fs.mkdirSync(`${STAGES}/${step}`, { recursive: true });
  const p = `${STAGES}/${step}/${name}`;
  if (typeof data === 'string') fs.writeFileSync(p, data, 'utf8');
  else writeJson(p, data);
  log(step, `📄 ${name}`);
  return p;
}

function snapshotHongKongDate(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const hkFromFetchTime = getHongKongDateFrom(snapshot.fetch_time);
  if (hkFromFetchTime) return hkFromFetchTime;
  return compactText(snapshot.date || '');
}

function hasRichNewsSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  var rows = pickNewsList(snapshot);
  var total = Number(snapshot && snapshot.stats && snapshot.stats.total) || rows.length;
  if (!rows.length || total <= 0) return false;
  if (!compactText(snapshot.fetch_time)) return false;
  return rows.some(function(item){
    return !!compactText(item && (item.summary_zh || (item.deep && item.deep.sum) || item.fetch_time));
  });
}

function normalizeNewsLookupKey(value) {
  return compactText(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function formatShortCnDate(dateStr) {
  var raw = compactText(dateStr);
  var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return '';
  return Number(match[2]) + '月' + Number(match[3]) + '日';
}

function extractHistoricalYears(text) {
  var currentYear = Number(String(TODAY).slice(0, 4)) || new Date().getFullYear();
  return Array.from(new Set((compactText(text).match(/(?:19|20)\d{2}/g) || []).filter(function(year){
    return Number(year) <= currentYear - 2;
  })));
}

function sanitizeAnchorNarrative(text) {
  var raw = compactText(text);
  if (!raw) return '';
  var clauses = raw.split(/[；;]/).map(compactText).filter(Boolean);
  if (!clauses.length) return raw;
  var currentHints = /(最新|近日|新研究|新报告|报道|会谈|恢复|开始|重返|举行|达成|进入|抵达|发布|宣布|通过|启动|当日|当天|今天|本周|近两天|4月)/;
  var staleHints = /(首次观察|首次记录|分裂迹象|照片|拍摄于|持续多年|多年协调|旧案|旧闻)/;
  var kept = clauses.filter(function(clause){
    if (!extractHistoricalYears(clause).length && !staleHints.test(clause)) return true;
    return currentHints.test(clause);
  });
  return compactText((kept.length ? kept : clauses.filter(function(clause){
    return !extractHistoricalYears(clause).length && !staleHints.test(clause);
  })).join('；'));
}

function buildNewsLookupCaches() {
  if (NEWS_LOOKUP_CACHE && NEWS_LOOKUP_LIST_CACHE) return;
  var map = new Map();
  var list = [];
  NEWS_LOOKUP_PATHS.forEach(function(filePath){
    if (!exists(filePath)) return;
    try {
      var payload = readJson(filePath);
      var rows = Array.isArray(payload && payload.all_news) ? payload.all_news : Array.isArray(payload && payload.news) ? payload.news : [];
      var snapshotDate = snapshotHongKongDate(payload) || TODAY;
      rows.forEach(function(item){
        var entry = Object.assign({}, item, {
          _snapshot_date: snapshotDate,
          _pub_hk_date: getHongKongDateFrom(item && item.pub),
          _fetch_hk_date: getHongKongDateFrom(item && item.fetch_time) || snapshotHongKongDate(item)
        });
        list.push(entry);
        [entry.title, entry.summary_zh, entry.desc, entry.deep && entry.deep.sum].forEach(function(part){
          var key = normalizeNewsLookupKey(part);
          if (!key) return;
          var existing = map.get(key);
          if (!existing) {
            map.set(key, entry);
            return;
          }
          var existingDate = compactText(existing._pub_hk_date || existing._fetch_hk_date || existing._snapshot_date || '');
          var entryDate = compactText(entry._pub_hk_date || entry._fetch_hk_date || entry._snapshot_date || '');
          if (entryDate && (!existingDate || entryDate >= existingDate)) map.set(key, entry);
        });
      });
    } catch (e) {}
  });
  NEWS_LOOKUP_CACHE = map;
  NEWS_LOOKUP_LIST_CACHE = list;
}

function findNewsSnapshotForBinding(binding) {
  buildNewsLookupCaches();
  var lookup = NEWS_LOOKUP_CACHE || new Map();
  var list = NEWS_LOOKUP_LIST_CACHE || [];
  var candidates = [
    binding && binding.news_title,
    binding && binding.micro_hook,
    binding && binding.binding_angle
  ].map(normalizeNewsLookupKey).filter(Boolean);

  for (var i = 0; i < candidates.length; i += 1) {
    var key = candidates[i];
    if (lookup.has(key)) return lookup.get(key);
  }

  var best = null;
  var bestScore = 0;
  candidates.forEach(function(key){
    list.forEach(function(entry){
      var keys = [entry.title, entry.summary_zh, entry.desc, entry.deep && entry.deep.sum].map(normalizeNewsLookupKey).filter(Boolean);
      keys.forEach(function(entryKey){
        if (!entryKey) return;
        var score = 0;
        if (entryKey === key) score = 120;
        else if (entryKey.indexOf(key) !== -1 || key.indexOf(entryKey) !== -1) score = Math.min(entryKey.length, key.length) + 60;
        else if (key.length > 6 && (entryKey.indexOf(key.slice(1)) !== -1 || key.indexOf(entryKey.slice(1)) !== -1)) score = 48;
        if (score > bestScore) {
          best = entry;
          bestScore = score;
        }
      });
    });
  });
  return bestScore >= 40 ? best : null;
}

function bindingFreshnessInfo(binding) {
  var snapshot = findNewsSnapshotForBinding(binding) || {};
  var anchorDate = compactText(snapshot._pub_hk_date || snapshot._fetch_hk_date || snapshot._snapshot_date || '');
  var dayDiff = anchorDate ? Math.abs(calendarDayDiff(anchorDate, TODAY)) : 9999;
  var sameDay = anchorDate === TODAY;
  var recent = dayDiff <= 2;
  var historyLeak = !!extractHistoricalYears(flattenText([
    binding && binding.micro_hook,
    binding && binding.binding_angle
  ])).length && /(首次观察|首次记录|分裂迹象|照片|持续多年|多年协调|2015|2016|2017|2018|2019|2020|2021|2022|2023|2024)/.test(flattenText([
    binding && binding.micro_hook,
    binding && binding.binding_angle
  ]));
  var score = 0;
  if (sameDay) score += 40;
  else if (dayDiff === 1) score += 32;
  else if (dayDiff === 2) score += 26;
  else if (dayDiff <= 5) score += 16;
  score += binding && binding.binding_strength === '强' ? 12 : binding && binding.binding_strength === '中' ? 6 : 0;
  score += binding && binding.binding_level === 'micro' ? 8 : binding && binding.binding_level === 'hybrid' ? 5 : 0;
  if (historyLeak) score -= 10;
  return {
    snapshot: snapshot,
    anchor_date: anchorDate,
    anchor_label: formatShortCnDate(anchorDate),
    day_diff: dayDiff,
    same_day: sameDay,
    recent: recent,
    history_leak: historyLeak,
    score: score
  };
}

// ─── Delivery ───────────────────────────────
function runDelivery(args, successLabel, failureLabel) {
  if (DELIVERY_DISABLED || DELIVERY_CHANNEL === 'headless' || DELIVERY_CHANNEL === 'none') {
    log('PUSH', `⏭️ headless模式跳过推送：${successLabel || 'delivery'}`);
    return true;
  }
  try {
    var res = spawnSync('openclaw', args, { cwd: BASE, encoding: 'utf8', timeout: 60000 });
    if (res.status === 0) {
      log('PUSH', successLabel);
      return true;
    }
    var detail = (res.stderr || res.stdout || '').trim();
    log('PUSH', `⚠️ ${failureLabel}: ${detail}`);
  } catch (e) {
    log('PUSH', `⚠️ ${failureLabel}: ${e.message}`);
  }
  return false;
}
function push(msg) {
  const args = ['message', 'send', '--channel', DELIVERY_CHANNEL];
  if (DELIVERY_TARGET) args.push('--target', DELIVERY_TARGET);
  args.push('--message', msg);
  return runDelivery(args, '📨 已推送', '文本发送失败');
}
function pushMd(text, maxLen = 1400) {
  push(text.length > maxLen ? text.slice(0, maxLen) + '\n...[内容过长，完整版见文件]' : text);
}
function summarizeForPush(title, body, maxLen) {
  var cleaned = cleanSummary(body || '', maxLen || 220);
  return `${title}\n\n${cleaned}`;
}
function sendFile(filePath, caption) {
  var args = ['message', 'send', '--channel', DELIVERY_CHANNEL];
  if (DELIVERY_TARGET) args.push('--target', DELIVERY_TARGET);
  args.push('--media', filePath, '--message', caption || '');
  return runDelivery(args, `📎 已发送附件：${filePath}`, '附件发送失败');
}
async function notifyWorkflowComplete(rendered, options) {
  options = options || {};
  if (DELIVERY_DISABLED || DELIVERY_CHANNEL !== 'feishu') return false;
  var delayMs = Math.max(0, parseInt(process.env.LINYING_COMPLETION_NOTIFY_DELAY_MS || '1500', 10) || 1500);
  if (delayMs > 0) await sleepMs(delayMs);
  var lines = ['🔔 输出完成', '✅ 林影研报工作流已完成'];
  if (options.resume) lines.push('模式：续跑');
  if (options.durationText) lines.push('耗时：' + options.durationText + '分钟');
  if (rendered && Array.isArray(rendered.doList)) {
    lines.push('结果：' + rendered.doList.length + '个方向');
  }
  if (rendered && rendered.briefing_md_path) {
    lines.push('最终筹报：' + rendered.briefing_md_path);
  }
  lines.push('提示：输出已全部发送完成，可直接查看上方附件或上一条摘要。');
  return push(lines.join('\n'));
}

// ─── Minimax ──────────────────────────────
function callAPI(prompt, maxTokens = 4000) {
  return new Promise((res, rej) => {
    const SYSTEM_PROMPT = '你是一个严谨的JSON输出助手。严格按用户要求输出JSON，不要输出任何其他文字。';
const body = JSON.stringify({ model: DIRECT_MODEL, messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }], max_tokens: maxTokens, temperature: 0.3 });
    const u = new URL(DIRECT_BASE_URL);
    const mod = u.protocol === 'https:' ? https : http;
    const options = {
      hostname: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)), path: u.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + DIRECT_KEY, 'Content-Length': Buffer.byteLength(body) }
    };
    const req = mod.request(options, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => {
        try {
          const p = JSON.parse(d);
          const tb = p.content?.find(c => c.type === 'text');
          if (tb?.text) { res(tb.text); return; }
          const thinking = (p.content?.find(c => c.type === 'thinking')?.thinking || '');
          const lines = thinking.split('\n').filter(l => l.trim()).slice(-6);
          let ans = '';
          for (const l of lines.reverse()) {
            const q = l.match(/['"]([^'"]{1,80})['"]/);
            if (q) { ans = q[1]; break; }
          }
          res(ans || thinking.slice(-600).trim());
        } catch { res(d.slice(0, 400)); }
      });
    });
    req.setTimeout(180000, () => { req.destroy(new Error('minimax timeout 180s')); });
    req.on('error', rej);
    req.write(body); req.end();
  });
}

async function agent(prompt, label, maxTokens) {
  log(label, '→ minimax...');
  try { const r = await callAPI(prompt, maxTokens || 4000); log(label, `← ${r.length}字`); return r; }
  catch (e) { log(label, `❌ ${e.message}`); throw e; }
}

function loadExclusions() {
  if (!exists(MOVIE_EXCLUSIONS)) return [];
  try { return (readJson(MOVIE_EXCLUSIONS).exclude || []).map(function(x){ return { cn:(x.movie_title_cn||'').trim(), en:(x.movie_title_en||'').trim().toLowerCase(), code:(x.movie_code||'').trim().toLowerCase(), status:x.status||'', reason:x.reason||'' }; }); } catch { return []; }
}

function loadSuspiciousTitles() {
  var rules = loadMovieRules();
  var defaults = {
    badEn: ['the arc of justice','the negotiating table','the removed','the prisoner of zenda inc','permanent record','human'],
    badCn: ['正义之弧','谈判桌','被清除的死者','永久及拘禁','法庭内部','迪拜哈利法塔的囚徒'],
    badEnFull: ['Seoul: The Best Sound','Cheerful Weather for the Storm','Human Resources','A Thousand Kisses']
  };
  if (!rules || !rules.suspicious_titles) return defaults;
  return {
    badEn: rules.suspicious_titles.en || defaults.badEn,
    badCn: rules.suspicious_titles.cn || defaults.badCn,
    badEnFull: rules.suspicious_titles.en_full || defaults.badEnFull
  };
}

function loadMovieRules() {
  if (MOVIE_RULES_CACHE !== undefined && MOVIE_RULES_CACHE !== null) return MOVIE_RULES_CACHE;
  if (!exists(MOVIE_RULES)) { MOVIE_RULES_CACHE = null; return null; }
  try { MOVIE_RULES_CACHE = readJson(MOVIE_RULES); return MOVIE_RULES_CACHE; } catch { MOVIE_RULES_CACHE = null; return null; }
}

function isExcludedMovie(movie, exclusions) {
  var cn=(movie.movie_title_cn||'').trim();
  var en=(movie.movie_title_en||'').trim().toLowerCase();
  var code=movieCode(movie.movie_title_en||'');
  return (exclusions||[]).find(function(x){ return (x.cn && x.cn===cn) || (x.en && x.en===en) || (x.code && x.code===code); });
}

function animationBoost(movie) {
  var hay = [movie.movie_title_cn||'', movie.movie_title_en||'', movie.source_news||'', (movie.match_dimensions||[]).join(' ')].join(' ').toLowerCase();
  var rules = loadMovieRules();
  var hints = (rules && rules.animation && rules.animation.hints) || ANIMATION_HINTS;
  var score = (rules && rules.animation && typeof rules.animation.boost_score === 'number') ? rules.animation.boost_score : 0.12;
  return hints.some(function(k){ return hay.indexOf(k) >= 0; }) ? score : 0;
}

function upTargetBoost(movie) {
  var title = String(movie.movie_title_en || '').trim().toLowerCase();
  return title === 'up' ? 0.18 : 0;
}

function candidateNewsPriorityBoost(movie) {
  var priority = compactText(movie && movie.source_priority || '').toUpperCase();
  return {
    TRUMP: 0.2,
    INT_CONFLICT: 0.17,
    SANCTIONS: 0.15,
    REWORK_HINT: 0.14,
    US_POLITICS: 0.12,
    DIPLOMATIC: 0.08,
    EAST_ASIA: 0.08,
    NORMAL: 0
  }[priority] || 0;
}

function sequelLeadBoost(movie) {
  var hay = [movie.movie_title_cn||'', movie.movie_title_en||'', movie.source_news||'', (movie.match_logic||''), (movie.match_dimensions||[]).join(' ')].join(' ').toLowerCase();
  var rules = loadMovieRules();
  var known = (rules && rules.sequel_boost && rules.sequel_boost.known_major_sequels) || null;
  if (known) {
    for (var key in known) {
      if (hay.indexOf(key) >= 0) return known[key];
    }
  } else {
    if (/zootopia 2|zootopia2|疯狂动物城2|inside out 2|头脑特工队2|the batman part ii|joker 2|frozen 3|shrek 5|toy story 5|avatar 3|dune 2|mission impossible|复联5|续作|第二部/.test(hay)) return 0.55;
  }
  var genericBoost = (rules && rules.sequel_boost && typeof rules.sequel_boost.generic_hint_boost === 'number') ? rules.sequel_boost.generic_hint_boost : 0.18;
  return SEQUEL_HINTS.some(function(k){ return hay.indexOf(k) >= 0; }) ? genericBoost : 0;
}

function isClimateTopic(item) {
  var hay = ((item.title||'') + ' ' + (item.desc||'') + ' ' + (item.reason||'') + ' ' + (item.today_reason||'')).toLowerCase();
  return CLIMATE_HINTS.some(function(k){ return hay.indexOf(String(k).toLowerCase()) >= 0; });
}

function sortCandidatesWithPreferences(items) {
  return (items || []).slice().sort(function(a, b){
    var as = (a.priorityScore || a.match_score || 0) + candidateNewsPriorityBoost(a) + animationBoost(a) + upTargetBoost(a) + sequelLeadBoost(a);
    var bs = (b.priorityScore || b.match_score || 0) + candidateNewsPriorityBoost(b) + animationBoost(b) + upTargetBoost(b) + sequelLeadBoost(b);
    return bs - as;
  });
}

function ensureAnimationSeat(candidates) {
  var list = (candidates || []).slice();
  if (!list.length) return list;
  var top3 = list.slice(0, MOVIE_DEEP);
  var hasAnimation = top3.some(function(x){ return animationBoost(x) > 0; });
  if (hasAnimation) return list;
  var idx = list.findIndex(function(x){ return animationBoost(x) > 0; });
  if (idx < 0) return list;
  var animated = list.splice(idx, 1)[0];
  list.splice(Math.min(MOVIE_DEEP - 1, list.length), 0, animated);
  return list;
}

function expansionBridgeHints(movie) {
  var rules = loadMovieRules();
  var title = String(movie.movie_title_en || '').toLowerCase();
  var hints = (rules && rules.expansion_bridge_hints) || null;
  if (hints) {
    for (var key in hints) {
      if (title.indexOf(key) >= 0) return hints[key];
    }
  }
  if (title.indexOf('zootopia') >= 0) return '动画片扩展提示：优先寻找与移民、边境执法、身份偏见、城市治理、舆论恐慌、族群标签有关的新闻；机制相似也算强绑定。';
  if (title.indexOf('incredibles') >= 0) return '动画片扩展提示：优先寻找与中产家庭压力、职业身份、政府监管、公共安全、超级个体与制度冲突有关的新闻；产业、社会治理、家庭代际都可绑定。';
  var defaults = (rules && rules.default_bridge_hints) || null;
  if (animationBoost(movie) > 0) {
    return (defaults && defaults.animation) || '动画片扩展提示：优先寻找制度、身份、家庭、舆论、城市治理层面的机制相似新闻；允许用隐喻和社会机制做强绑定。';
  }
  return (defaults && defaults.generic) || '';
}

function loadMovieLibrarySummaries() {
  if (!exists(MOVIE_LIB)) return [];
  return fs.readdirSync(MOVIE_LIB, { withFileTypes: true })
    .filter(function(d){ return d.isDirectory(); })
    .map(function(d){
      var profilePath = path.join(MOVIE_LIB, d.name, 'profile.json');
      var researchPath = path.join(MOVIE_LIB, d.name, 'research_full.json');
      if (!exists(profilePath) || !exists(researchPath)) return null;
      try {
        var profile = readJson(profilePath);
        var research = readJson(researchPath);
        var movie_title_cn = profile.movie_title_cn || research.movie_title_cn || '';
        var movie_title_en = profile.movie_title_en || research.movie_title_en || '';
        var year = profile.year || research.year || '';
        var studio = profile.studio || research.studio || '';
        var fixedComplete = !!(
          compactText(profile.power_structure) &&
          compactText(profile.geographic_prototype) &&
          compactText(profile.social_mechanism) &&
          compactText(profile.emotional_resonance) &&
          compactText(profile.symbolic_system)
        );
        var dynamicComplete = !!(
          (research.english_points || []).length >= 3 &&
          (research.possible_angles || []).length >= 2
        );
        var possibleAngles = (research.possible_angles || []).map(function(a){ return compactText(a && a.angle); }).filter(Boolean);
        var englishPoints = (research.english_points || []).map(function(e){ return compactText(e && e.english); }).filter(Boolean);
        var anchorPoints = uniqStrings(
          normalizeListField(profile.anchor_points)
            .concat(extractAnchorFragments(profile.geographic_prototype, 6))
            .concat(extractAnchorFragments(profile.base_knowledge, 6))
            .concat(extractAnchorFragments(profile.symbolic_system, 4))
            .concat(extractAnchorFragments(possibleAngles.slice(0, 3).join('；'), 4))
        ).slice(0, 10);
        var qualityScore =
          (fixedComplete ? 2.8 : 0) +
          (dynamicComplete ? 2.2 : 0) +
          Math.min(2.2, anchorPoints.length * 0.35) +
          Math.min(1.2, possibleAngles.length * 0.2) +
          Math.min(0.8, englishPoints.length * 0.1);
        return {
          movie_title_cn: movie_title_cn,
          movie_title_en: movie_title_en,
          year: year,
          studio: studio,
          code: d.name,
          fixed_complete: fixedComplete,
          dynamic_complete: dynamicComplete,
          library_ready: !!(fixedComplete && dynamicComplete && movie_title_en),
          quality_score: qualityScore,
          power_structure: compactText(profile.power_structure),
          geographic_prototype: compactText(profile.geographic_prototype),
          social_mechanism: compactText(profile.social_mechanism),
          emotional_resonance: compactText(profile.emotional_resonance),
          symbolic_system: compactText(profile.symbolic_system),
          base_knowledge: compactText(profile.base_knowledge),
          anchor_points: anchorPoints,
          possible_angles: possibleAngles.slice(0, 4),
          english_points: englishPoints.slice(0, 4),
          summary: truncateText([profile.power_structure, profile.social_mechanism, profile.emotional_resonance].filter(Boolean).join(' | '), 220)
        };
      } catch { return null; }
    })
    .filter(Boolean)
    .sort(function(a, b){ return (b.quality_score || 0) - (a.quality_score || 0); });
}


function normalizeTitle(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function movieLanguageEvidenceText(movie) {
  return compactText([
    movie && movie.movie_title_cn,
    movie && movie.movie_title_en,
    movie && movie.base_knowledge,
    movie && movie.geographic_prototype,
    movie && movie.power_structure,
    movie && movie.social_mechanism,
    movie && movie.emotional_resonance,
    movie && movie.symbolic_system,
    movie && movie.summary,
    movie && movie.depth_potential,
    movie && movie.why,
    movie && movie.anchor,
    movie && movie.micro_hook
  ].filter(Boolean).join(' '));
}

function isEnglishLanguageMovie(movie) {
  if (!ENGLISH_MOVIES_ONLY) return true;
  var titleEn = compactText(movie && movie.movie_title_en || '');
  if (!titleEn) return false;
  var code = compactText(movie && (movie.code || movie.library_code) || '').toLowerCase() || movieCode(titleEn);
  var rules = loadMovieRules();
  var lang = (rules && rules.language) || null;
  var denylist = lang && lang.denylist ? new Set(lang.denylist) : NON_ENGLISH_MOVIE_CODE_DENYLIST;
  var allowlist = lang && lang.allowlist ? new Set(lang.allowlist) : ENGLISH_LANGUAGE_ALLOWLIST_CODES;
  if (denylist.has(code)) return false;
  if (allowlist.has(code)) return true;

  var evidence = movieLanguageEvidenceText(movie);
  var minEvidence = titleEn.length <= 4 ? 12 : 24;
  if (!evidence || evidence.length < minEvidence) return false;
  if (NON_ENGLISH_EXPLICIT_RE.test(evidence)) return false;
  if (NON_LATIN_ORIGINAL_TITLE_RE.test(evidence)) return false;
  return /^[a-z0-9][a-z0-9\s:'".,&!?()/+-]*$/i.test(titleEn);
}

function isSuspiciousGeneratedTitle(movie) {
  const en = String(movie.movie_title_en || '').trim();
  const cn = String(movie.movie_title_cn || '').trim();
  var st = loadSuspiciousTitles();
  if (!en) return true;
  if (st.badEn.map(function(k){ return k.toLowerCase(); }).includes(normalizeTitle(en))) return true;
  if (st.badCn.includes(cn)) return true;
  if (/^(The|A)\s+[A-Z][a-z]+\s+(of|for|under|inside)\s+[A-Z]/.test(en) && en.split(/\s+/).length >= 4) return true;
  return false;
}


function isCandidateResearchable(movie) {
  if (!movie || !movie.movie_title_en) return false;
  if (!isEnglishLanguageMovie(movie)) return false;
  if (isSuspiciousGeneratedTitle(movie)) return false;
  if (String(movie.candidate_source || '').toLowerCase() === 'fallback') return false;
  if (String(movie.match_logic || '').toLowerCase() === 'fallback') return false;
  return true;
}

function hasSuspiciousChineseTitle(movie) {
  const cn = String((movie && movie.movie_title_cn) || '').trim();
  const en = String((movie && movie.movie_title_en) || '').trim();
  if (!cn) return false;
  var st = loadSuspiciousTitles();
  var enKeywords = st.badEn.map(function(k){ return k.toLowerCase(); }).filter(function(k){ return k.length >= 3; });
  return /洪武东埋|永久及拘禁|正义之弧|谈判桌|被清除的死者|法庭内部|迪拜哈利法塔的囚徒|虚你而量/.test(cn) || (cn.length >= 4 && !/[·：:《》/\s]/.test(cn) && !!en && enKeywords.some(function(k){ return en.toLowerCase().includes(k); }));
}

function hasSuspiciousEnglishTitle(movie) {
  const en = String((movie && movie.movie_title_en) || '').trim();
  if (!en) return true;
  var st = loadSuspiciousTitles();
  return st.badEnFull.includes(en);
}

function normalizeSelectedCandidate(m, rank, fallback) {
  var base = Object.assign({}, fallback || {}, m || {});
  return {
    rank: rank,
    movie_title_cn: String(base.movie_title_cn || '').replace(/[《》]/g, '').trim(),
    movie_title_en: String(base.movie_title_en || '').replace(/[《》]/g, '').trim(),
    year: base.year || 2016,
    studio: base.studio || '',
    candidate_bucket: String(base.candidate_bucket || 'B').toUpperCase(),
    source_news: base.source_news || '',
    source_priority: base.source_priority || '',
    candidate_source: base.candidate_source || '',
    library_code: base.library_code || '',
    local_anchor_evidence: Array.isArray(base.local_anchor_evidence) ? uniqStrings(base.local_anchor_evidence).slice(0, 6) : [],
    match_dimensions: Array.isArray(base.match_dimensions) ? base.match_dimensions : [],
    match_score: typeof base.match_score === 'number' ? base.match_score : 0.7,
    depth_potential: base.depth_potential || '',
    confidence: base.confidence || 'MEDIUM'
  };
}

function isUsableExpansion(exp) {
  if (!exp || typeof exp !== 'object') return false;
  if (!Array.isArray(exp.strong_bindings) && !Array.isArray(exp.weak_bindings)) return false;
  return true;
}

function validateDailyPool(dailyPool, library, exclusions) {
  const validated = [];
  const seen = new Set();
  for (const m of (dailyPool || [])) {
    if (!m || !m.movie_title_en) continue;
    if (!isEnglishLanguageMovie(m)) continue;
    if (isExcludedMovie(m, exclusions)) continue;
    if (hasSuspiciousChineseTitle(m) || hasSuspiciousEnglishTitle(m)) continue;
    if (isSuspiciousGeneratedTitle(m)) continue;
    const key = normalizeTitle(m.movie_title_en);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    validated.push(m);
  }
  return validated;
}

function dedupeSelectedMovies(movies) {
  const list = [];
  const seen = new Set();
  for (const movie of (movies || [])) {
    if (!movie || !movie.movie_title_en) continue;
    if (!isEnglishLanguageMovie(movie)) continue;
    const key = normalizeTitle(movie.movie_title_en);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(normalizeSelectedCandidate(movie, list.length + 1, movie));
  }
  return list;
}

function refillNewsBlock(newsData, limit) {
  return pickNewsList(newsData).slice(0, limit || 18).map(function(n, i){
    return '[' + (i + 1) + '][' + (n.priority || 'OTHER') + '] ' + n.title + '\n'
      + '摘要:' + pickNewsSummary(n, 180) + '\n'
      + '标签:' + [...(n.tags && n.tags.cat || []), ...(n.tags && n.tags.con || [])].join('|');
  }).join('\n\n');
}

function buildFocusAnalysisPromptBlock(newsData) {
  if (!(newsData && newsData.focus_mode && newsData.focus_query)) return '';
  var analysis = newsData.focus_analysis || {};
  var lines = [
    '【聚焦事件深挖】',
    '当前主线：' + compactText(newsData.focus_query || ''),
    '不要只按表层现象配对，要优先围绕事件本质、权力结构、执行链、历史背景、代价传导、恢复/夺权路径来找联系。',
    '若事件中有明确人物弧光、精神状态、信念转折、复仇/恢复/继任心态，也要优先映射到电影角色的精神层与命运结构。'
  ];
  if (compactText(analysis.event_essence || '')) lines.push('事件本质：' + compactText(analysis.event_essence));
  if (Array.isArray(analysis.analysis_frame) && analysis.analysis_frame.length) lines.push('分析框架：' + analysis.analysis_frame.slice(0, 5).join(' / '));
  if (Array.isArray(analysis.actors) && analysis.actors.length) lines.push('关键角色：' + analysis.actors.slice(0, 6).join(' / '));
  if (Array.isArray(analysis.places) && analysis.places.length) lines.push('关键地点：' + analysis.places.slice(0, 5).join(' / '));
  if (Array.isArray(analysis.mechanisms) && analysis.mechanisms.length) lines.push('执行/机制：' + analysis.mechanisms.slice(0, 5).join(' / '));
  if (Array.isArray(analysis.power_recovery_paths) && analysis.power_recovery_paths.length) lines.push('恢复/夺权：' + analysis.power_recovery_paths.slice(0, 4).join(' / '));
  if (Array.isArray(analysis.costs) && analysis.costs.length) lines.push('代价链：' + analysis.costs.slice(0, 4).join(' / '));
  if (Array.isArray(analysis.spiritual_axes) && analysis.spiritual_axes.length) lines.push('精神/弧光：' + analysis.spiritual_axes.slice(0, 5).join(' / '));
  if (Array.isArray(analysis.deep_questions) && analysis.deep_questions.length) lines.push('优先深挖：' + analysis.deep_questions.slice(0, 5).join(' / '));
  lines.push('允许扩到油运、能源、封锁、护航、指挥链、继任/夺权、谈判与报复这些直接衍生层，但不得跳到无关话题。');
  return lines.join('\n') + '\n\n';
}

function buildReworkKeywordHints(decisions, workingMovies, limit) {
  var texts = [];
  (decisions || []).forEach(function(item){
    var report = item && item.report_design || {};
    texts = texts
      .concat(report.relation_hooks || [])
      .concat(report.micro_anchor_focus || [])
      .concat(report.strongest_evidence || [])
      .concat(report.angle_reserve || []);
    texts.push(report.entry_point || '');
    texts.push(report.main_thesis || '');
    texts.push(report.distinctive_value || '');
    texts.push(item && item.overall_verdict || '');
  });
  (workingMovies || []).forEach(function(movie){
    texts = texts
      .concat(movie.local_anchor_evidence || [])
      .concat(movie.match_dimensions || []);
    texts.push(movie && movie.source_news || '');
    texts.push(movie && movie.movie_title_cn || '');
    texts.push(movie && movie.movie_title_en || '');
  });

  var fragments = [];
  texts.forEach(function(text){
    var raw = compactText(text);
    if (!raw) return;
    fragments = fragments.concat(extractAnchorFragments(raw, 8));
    fragments = fragments.concat(normalizeListField(raw));
  });

  return uniqStrings(fragments.map(compactAnchorLabel).map(compactText).filter(function(text){
    return text
      && text.length >= 2
      && text.length <= 28
      && !/^(今天|同日|随后|切入|落到现实|现实新闻|现实|新闻|电影|机制|抓手|角度|关系链|最终|值得|不值得|keep|drop|do)$/i.test(text);
  })).slice(0, limit || REWORK_NEWS_HINT_LIMIT);
}

async function refreshNewsForRework(currentNewsData, decisions, workingMovies, round, refreshCount) {
  if ((refreshCount || 0) >= MAX_NEWS_REFRESH_ROUNDS) {
    return {
      newsData: currentNewsData,
      refreshed: false,
      refreshCount: refreshCount || 0,
      keywordHints: []
    };
  }

  var keywordHints = buildReworkKeywordHints(decisions, workingMovies, REWORK_NEWS_HINT_LIMIT);
  if (currentNewsData && currentNewsData.focus_mode && currentNewsData.focus_query) {
    keywordHints = uniqStrings([currentNewsData.focus_query]
      .concat(currentNewsData.focus_anchor_keywords || [])
      .concat(currentNewsData.focus_keywords || [])
      .concat(currentNewsData.focus_analysis && currentNewsData.focus_analysis.keywords || [])
      .concat(currentNewsData.focus_analysis && currentNewsData.focus_analysis.mechanisms || [])
      .concat(currentNewsData.focus_analysis && currentNewsData.focus_analysis.costs || [])
      .concat(keywordHints)
    ).slice(0, REWORK_NEWS_HINT_LIMIT);
  }
  if (!keywordHints.length) {
    log('NEWS-REFRESH', '⚠️ 未提取到可用返工关键词，跳过新闻刷新');
    return {
      newsData: currentNewsData,
      refreshed: false,
      refreshCount: refreshCount || 0,
      keywordHints: []
    };
  }

  var nextRefreshCount = (refreshCount || 0) + 1;
  log('NEWS-REFRESH', '🔁 第 ' + round + ' 轮返工刷新新闻优先级 | 关键词: ' + keywordHints.slice(0, 8).join(' / '));
  sp('news_refresh', 'round_' + round + '_keywords.json', {
    round: round,
    refresh_count: nextRefreshCount,
    keywords: keywordHints
  });

  var baseNews = currentNewsData;
  try {
    await stepA({ timeoutMs: Math.min(180000, STEP_A_FETCH_TIMEOUT_MS) });
    baseNews = readJson(NEWS_JSON);
    log('NEWS-REFRESH', '✅ 新闻已重抓，开始按研报关键词重标注');
  } catch (e) {
    log('NEWS-REFRESH', '⚠️ 重抓新闻失败，改用现有新闻重标注: ' + e.message);
    if (!baseNews && exists(NEWS_JSON)) baseNews = readJson(NEWS_JSON);
  }

  if (!baseNews) {
    return {
      newsData: currentNewsData,
      refreshed: false,
      refreshCount: refreshCount || 0,
      keywordHints: keywordHints
    };
  }

  if (currentNewsData && currentNewsData.focus_mode && currentNewsData.focus_query) {
    try {
      baseNews = await applyFocusNewsMode(currentNewsData.focus_query, baseNews);
      log('NEWS-REFRESH', '🎯 返工阶段继续锁定聚焦事件：' + currentNewsData.focus_query);
    } catch (e) {
      log('NEWS-REFRESH', '⚠️ 聚焦事件重建失败，改用原始新闻重标注: ' + e.message);
    }
  }

  var annotated = await stepB({
    keywords: keywordHints,
    refresh_round: round,
    refresh_count: nextRefreshCount,
    reason: 'final_briefing_shortfall'
  }, baseNews);

  sp('news_refresh', 'round_' + round + '_annotated_snapshot.json', {
    round: round,
    refresh_count: nextRefreshCount,
    keywords: keywordHints,
    top_news: pickNewsList(annotated).slice(0, 12).map(function(item){
      return {
        title: item.title || '',
        priority: item.priority || '',
        matched: item.matchedHighKws || []
      };
    })
  });

  return {
    newsData: annotated,
    refreshed: true,
    refreshCount: nextRefreshCount,
    keywordHints: keywordHints
  };
}

function loadRefillExternalPool(currentKeys, exclusions) {
  const artifactPath = `${STAGES}/movie_recommend/daily_pool.json`;
  if (!exists(artifactPath)) return [];
  try {
    const artifact = readJson(artifactPath);
    const library = loadMovieLibrarySummaries();
    return validateDailyPool((artifact && artifact.external_pool) || [], library, exclusions).filter(function(item){
      return !currentKeys.has(normalizeTitle(item.movie_title_en));
    });
  } catch {
    return [];
  }
}

function loadRefillLibraryOptions(currentKeys, exclusions) {
  return loadMovieLibrarySummaries().filter(function(item){
    if (!item || !item.library_ready || !item.movie_title_en) return false;
    if (!isEnglishLanguageMovie(item)) return false;
    if (currentKeys.has(normalizeTitle(item.movie_title_en))) return false;
    if (isExcludedMovie(item, exclusions)) return false;
    if (hasSuspiciousChineseTitle(item) || hasSuspiciousEnglishTitle(item) || isSuspiciousGeneratedTitle(item)) return false;
    return true;
  }).slice(0, REFILL_LIBRARY_OPTION_LIMIT);
}

function loadFocusRefillLibraryOptions(currentKeys, exclusions, newsData) {
  var baseOptions = loadRefillLibraryOptions(currentKeys, exclusions);
  var ranked = [];
  if (newsData && newsData.focus_mode && newsData.focus_query) {
    ranked = buildFocusModeFallbackLocalMatches(newsData, baseOptions, baseOptions.length || REFILL_LIBRARY_OPTION_LIMIT);
  } else if (newsData) {
    ranked = buildAutoModeFallbackLocalMatches(newsData, baseOptions, baseOptions.length || REFILL_LIBRARY_OPTION_LIMIT);
  }
  if (!ranked.length) return baseOptions;
  var scoreByCode = new Map(ranked.map(function(item, idx){
    return [item.code, 1000 - idx];
  }));
  return baseOptions.filter(function(item){
    return scoreByCode.has(item.code);
  }).sort(function(a, b){
    return (scoreByCode.get(b.code) || 0) - (scoreByCode.get(a.code) || 0);
  });
}

function filterRefillExternalOptionsForFocus(externalOptions, newsData) {
  if (!(newsData && newsData.focus_mode && newsData.focus_query)) return externalOptions || [];
  var focusQuery = compactText(newsData.focus_query || '');
  var analysis = newsData && newsData.focus_analysis || {};
  var focusHints = uniqStrings((newsData.focus_anchor_keywords || [])
    .concat(newsData.focus_keywords || [])
    .concat(normalizeListField(analysis.event_essence || ''))
    .concat(extractFocusKeywordTokens(analysis.event_essence || ''))
    .concat(analysis.keywords || [])
    .concat(analysis.analysis_frame || [])
    .concat(analysis.spiritual_axes || [])
    .concat(analysis.mechanisms || [])
    .concat(analysis.aftermath_paths || [])
    .concat(analysis.costs || [])
    .concat(analysis.power_recovery_paths || [])
  ).slice(0, 16);
  return (externalOptions || []).map(function(item){
    var text = flattenText([
      item && item.movie_title_cn,
      item && item.movie_title_en,
      item && item.anchor,
      item && item.why,
      item && item.micro_hook
    ]);
    var score = focusTextContainsKeyword(text, focusQuery) ? 3 : 0;
    focusHints.forEach(function(keyword){
      if (focusTextContainsKeyword(text, keyword)) score += 1;
    });
    return { item: item, score: score };
  }).filter(function(entry){
    return entry.score >= 2;
  }).sort(function(a, b){
    return b.score - a.score;
  }).map(function(entry){
    return entry.item;
  });
}

function fallbackRefillMovies(libraryOptions, currentMovies, round, targetAdd) {
  return (libraryOptions || []).slice(0, targetAdd || REFILL_BATCH_SIZE).map(function(record, idx){
    return normalizeSelectedCandidate({
      movie_title_cn: record.movie_title_cn,
      movie_title_en: record.movie_title_en,
      year: record.year || 2016,
      studio: record.studio || '',
      candidate_bucket: idx === 0 ? 'A' : 'B',
      source_news: 'rework-round-' + round,
      source_priority: 'REFILL',
      candidate_source: 'movie_library_refill',
      library_code: record.code,
      local_anchor_evidence: (record.anchor_points || []).slice(0, 6),
      match_dimensions: ['返工补位', '库内扩片'],
      match_score: Math.min(0.94, 0.66 + (record.quality_score || 0) * 0.03),
      depth_potential: truncateText(record.summary || record.social_mechanism || 'movie-library-refill', 60),
      confidence: 'MEDIUM'
    }, currentMovies.length + idx + 1, record);
  }).filter(isCandidateResearchable);
}

function resolveRefillChoice(choice, libraryOptions, externalOptions, currentMovies, round, rankOffset) {
  const normalizedChoice = normalizeTitle(choice && choice.movie_title_en);
  const libraryRecord = (libraryOptions || []).find(function(item){
    return item.code === (choice && choice.library_code) || normalizeTitle(item.movie_title_en) === normalizedChoice;
  });
  if (libraryRecord) {
    return normalizeSelectedCandidate({
      movie_title_cn: choice.movie_title_cn || libraryRecord.movie_title_cn,
      movie_title_en: choice.movie_title_en || libraryRecord.movie_title_en,
      year: choice.year || libraryRecord.year || 2016,
      studio: choice.studio || libraryRecord.studio || '',
      candidate_bucket: choice.candidate_bucket || 'B',
      source_news: choice.matched_news || 'rework-round-' + round,
      source_priority: 'REFILL',
      candidate_source: 'movie_library_refill',
      library_code: libraryRecord.code,
      local_anchor_evidence: uniqStrings((choice.local_anchor_evidence || []).concat(libraryRecord.anchor_points || [])).slice(0, 6),
      match_dimensions: Array.isArray(choice.match_dimensions) && choice.match_dimensions.length ? choice.match_dimensions.slice(0, 2) : ['返工补位', '库内扩片'],
      match_score: normalizeScore(choice.match_score, Math.min(0.94, 0.66 + (libraryRecord.quality_score || 0) * 0.03)),
      depth_potential: truncateText(choice.micro_hook || choice.why || libraryRecord.summary || 'movie-library-refill', 60),
      confidence: 'MEDIUM'
    }, currentMovies.length + rankOffset, libraryRecord);
  }

  const externalRecord = (externalOptions || []).find(function(item){
    return normalizeTitle(item.movie_title_en) === normalizedChoice;
  });
  if (externalRecord) {
    return normalizeSelectedCandidate({
      movie_title_cn: choice.movie_title_cn || externalRecord.movie_title_cn,
      movie_title_en: choice.movie_title_en || externalRecord.movie_title_en,
      year: choice.year || externalRecord.year || 2016,
      studio: choice.studio || externalRecord.studio || '',
      candidate_bucket: choice.candidate_bucket || externalRecord.candidate_bucket || 'B',
      source_news: choice.matched_news || 'rework-round-' + round,
      source_priority: 'REFILL',
      candidate_source: 'external_pool_refill',
      library_code: '',
      local_anchor_evidence: uniqStrings(normalizeListField(externalRecord.micro_hook || '')).slice(0, 4),
      match_dimensions: Array.isArray(choice.match_dimensions) && choice.match_dimensions.length ? choice.match_dimensions.slice(0, 2) : [externalRecord.anchor_level || 'micro', externalRecord.anchor || '返工补位'],
      match_score: normalizeScore(choice.match_score, 0.7),
      depth_potential: truncateText(choice.micro_hook || choice.why || externalRecord.micro_hook || externalRecord.why || 'external-pool-refill', 60),
      confidence: 'MEDIUM'
    }, currentMovies.length + rankOffset, externalRecord);
  }
  return null;
}

async function buildRefillMovies(currentMovies, newsData, round, shortfall) {
  const exclusions = loadExclusions();
  const currentKeys = new Set((currentMovies || []).map(function(movie){
    return normalizeTitle(movie && movie.movie_title_en);
  }).filter(Boolean));
  const libraryOptions = loadFocusRefillLibraryOptions(currentKeys, exclusions, newsData);
  const externalOptions = filterRefillExternalOptionsForFocus(
    loadRefillExternalPool(currentKeys, exclusions).slice(0, REFILL_EXTERNAL_OPTION_LIMIT),
    newsData
  );
  const targetAdd = Math.min(REFILL_BATCH_SIZE, Math.max(2, shortfall + 1));

  if (!libraryOptions.length && !externalOptions.length) {
    log('REFILL', '⚠️ 无可用补位电影');
    sp('movie_candidates', `refill_round_${round}.json`, { round: round, refill: [], reason: 'no_candidates' });
    return [];
  }

  const existingBlock = (currentMovies || []).map(function(movie, idx){
    return (idx + 1) + '. 《' + movie.movie_title_cn + '》（' + movie.movie_title_en + '）'
      + ' | 来源:' + (movie.candidate_source || 'selected')
      + ' | 锚点:' + ((movie.local_anchor_evidence || []).slice(0, 3).join(' / ') || '—');
  }).join('\n');
  const libraryBlock = libraryOptions.map(function(item, idx){
    return '[' + (idx + 1) + '][' + item.code + '] 《' + item.movie_title_cn + '》（' + item.movie_title_en + '）'
      + '\n锚点:' + formatAnchorList(item.anchor_points, 6)
      + '\n地理/原型:' + truncateText(item.geographic_prototype || item.base_knowledge, 110)
      + '\n机制:' + truncateText([item.power_structure, item.social_mechanism].filter(Boolean).join(' | '), 110)
      + '\n质量分:' + (item.quality_score || 0).toFixed(2);
  }).join('\n\n');
  const externalBlock = externalOptions.map(function(item, idx){
    return '[' + (idx + 1) + '] 《' + item.movie_title_cn + '》（' + item.movie_title_en + '）'
      + '\n缺口:' + compactText(item.anchor || '')
      + '\n微观抓手:' + compactText(item.micro_hook || '')
      + '\n新鲜度:' + compactText(item.freshness || 'MEDIUM');
  }).join('\n\n');
  const focusPromptBlock = buildFocusAnalysisPromptBlock(newsData);

  const prompt = '当前最终筹报不足 ' + MIN_FINAL_BRIEFING_COUNT + ' 条，正在做第 ' + round + ' 轮返工补位。请从可用电影中补选 ' + targetAdd + '-' + Math.min(targetAdd + 1, REFILL_BATCH_SIZE + 1) + ' 部新电影，不要重复现有片单。\n\n'
    + focusPromptBlock
    + '【当天新闻】\n' + refillNewsBlock(newsData, 18) + '\n\n'
    + '【现有片单】\n' + (existingBlock || '无') + '\n\n'
    + '【库内可补位电影】\n' + (libraryBlock || '无') + '\n\n'
    + '【库外补位电影】\n' + (externalBlock || '无') + '\n\n'
    + '【硬规则】\n'
    + '1. 只允许英文电影（English-language films），非英语电影一律不要补位\n'
    + '2. 优先从库内电影里补位，只有库内明显不够时才选 external_pool\n'
    + '3. 你选出的每部电影，必须给出今天可操作的具体抓手，最好指向新闻里的地名、机构、人物、道具或标志性对象\n'
    + '4. 不要重复现有片单，不要输出泛泛而谈的宏观类比片\n'
    + '5. 返工补位的目标不是凑数，而是提高最终筹报进入 3 条的概率，所以优先选择和当前新闻结构互补的电影\n'
    + '6. 若拿不准，优先选择地理/历史原型更具体、已有深研档案更完整的库内电影\n'
    + '7. 若当前处于聚焦新闻模式，补位电影不得脱离该事件主线，只能在同一事件及其直接衍生机制内扩片\n'
    + '8. 只输出严格 JSON\n\n'
    + '【输出格式】\n'
    + '{\n  "refill": [\n    {\n      "movie_title_cn":"中文名","movie_title_en":"English Title","year":2006,"studio":"公司或空字符串",\n      "candidate_bucket":"A|B|C","source_kind":"movie_library|external_pool","library_code":"可空",\n      "matched_news":"对应新闻标题","match_dimensions":["维度1","维度2"],\n      "micro_hook":"一句具体抓手","why":"为什么这部能补位","match_score":0.78\n    }\n  ]\n}';

  const raw = await agent(prompt, 'REFILL-' + round, 4500);
  sp('movie_candidates', `refill_round_${round}_raw.json`, raw);
  const parsed = parseJSON(raw) || {};
  const refill = Array.isArray(parsed.refill) ? parsed.refill : [];
  const resolved = refill.map(function(choice, idx){
    return resolveRefillChoice(choice, libraryOptions, externalOptions, currentMovies, round, idx + 1);
  }).filter(Boolean).filter(isCandidateResearchable);

  const finalRefillSource = resolved.length ? resolved : fallbackRefillMovies(libraryOptions, currentMovies, round, targetAdd);
  const finalRefill = dedupeSelectedMovies(finalRefillSource).slice(0, targetAdd);
  sp('movie_candidates', `refill_round_${round}.json`, {
    round: round,
    target_add: targetAdd,
    resolved_count: resolved.length,
    refill: finalRefill
  });
  return finalRefill;
}

function parseJSON(raw) {
  try {
    if (!raw) return null;
    const cleaned = String(raw)
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const relaxed = cleaned
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/：/g, ':')
      .replace(/，/g, ',')
      .replace(/,\s*([}\]])/g, '$1');

    try { return JSON.parse(cleaned); } catch {}
    try { return JSON.parse(relaxed); } catch {}

    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      const outer = cleaned.slice(first, last + 1);
      try { return JSON.parse(outer); } catch {}
      try {
        return JSON.parse(outer
          .replace(/[“”]/g, '"')
          .replace(/[‘’]/g, "'")
          .replace(/：/g, ':')
          .replace(/，/g, ',')
          .replace(/,\s*([}\]])/g, '$1'));
      } catch {}
    }

    const chars = cleaned.split('');
    let candidates = [];
    let depth = 0, start = -1;
    let inStr = false, esc = false;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { inStr = false; }
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') { if (depth === 0) start = i; depth++; }
      else if (ch === '}') { depth--; if (depth === 0) { candidates.push([start, i]); } }
    }
    candidates.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    for (const [s, e] of candidates) {
      const block = cleaned.slice(s, e + 1);
      try { return JSON.parse(block); } catch {}
    }

    const keyMatch = cleaned.match(/"(recommendations|selected|items|local_matches|external_pool|daily_pool|decisions)"\s*:\s*\[/);
    if (keyMatch) {
      const key = keyMatch[1];
      const arrStart = keyMatch.index + keyMatch[0].lastIndexOf('[');
      const tail = cleaned.slice(arrStart + 1);
      let objs = [];
      let objDepth = 0, objStart = -1;
      let str = false, esc2 = false;
      for (let i = 0; i < tail.length; i++) {
        const ch = tail[i];
        if (str) {
          if (esc2) { esc2 = false; continue; }
          if (ch === '\\') { esc2 = true; continue; }
          if (ch === '"') { str = false; }
          continue;
        }
        if (ch === '"') { str = true; continue; }
        if (ch === '{') { if (objDepth === 0) objStart = i; objDepth++; }
        else if (ch === '}') {
          objDepth--;
          if (objDepth === 0 && objStart >= 0) {
            const block = tail.slice(objStart, i + 1);
            try { objs.push(JSON.parse(block)); } catch {}
            objStart = -1;
          }
        }
      }
      if (objs.length) return { [key]: objs };
    }
  } catch {}
  return null;
}

// ─── Movie Library 核心 ──────────────────────────────────────────
/**
 * 获取电影的唯一 code（用于目录名）
 */
function movieCode(title_en) {
  return title_en.toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 40);
}

function normalizeSyncLookup(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function loadActiveProjectSyncHints(project) {
  var hints = { project: project, codes: [], keys: [], config_path: '' };
  if (!project) return hints;
  var configPath = `${BASE}/projects/linying/${project}/workflow_config.json`;
  if (exists(configPath)) hints.config_path = configPath;
  var config = exists(configPath) ? readJson(configPath) : {};
  function addCode(value) {
    var text = compactText(value).toLowerCase();
    if (!text) return;
    if (hints.codes.indexOf(text) === -1) hints.codes.push(text);
    var key = normalizeSyncLookup(text);
    if (key && hints.keys.indexOf(key) === -1) hints.keys.push(key);
  }
  function addKey(value) {
    var key = normalizeSyncLookup(value);
    if (key && hints.keys.indexOf(key) === -1) hints.keys.push(key);
  }
  addCode(config && config.truth_sources && config.truth_sources.movie_library_code);
  addCode(config && config.project_movie && (config.project_movie.movie_library_code || config.project_movie.code));
  addCode(project.replace(/-(19|20)\d{2}$/,'').replace(/-/g, '_'));
  addCode(project.replace(/-/g, '_'));
  addKey(config && config.truth_sources && config.truth_sources.movie_title_en);
  addKey(config && config.truth_sources && config.truth_sources.movie_title_cn);
  addKey(config && config.project_movie && config.project_movie.title_en);
  addKey(config && config.project_movie && config.project_movie.title_cn);
  ((config && config.stage2 && config.stage2.movie_keywords) || []).forEach(addKey);
  return hints;
}

function selectDecisionForActiveProjectSync(rendered, project) {
  var doList = rendered && Array.isArray(rendered.doList) ? rendered.doList : [];
  if (!project) return { decision: null, reason: 'no_active_project' };
  if (!doList.length) return { decision: null, reason: 'empty_do_list' };
  if (doList.length === 1) return { decision: doList[0], reason: 'single_do' };

  var hints = loadActiveProjectSyncHints(project);
  var matches = doList.filter(function(item){
    var code = String(item && (item.library_code || movieCode(item.movie_title_en || '')) || '').toLowerCase();
    var keys = [
      normalizeSyncLookup(item && item.movie_title_en),
      normalizeSyncLookup(item && item.movie_title_cn),
      normalizeSyncLookup(code)
    ].filter(Boolean);
    if (hints.codes.indexOf(code) !== -1) return true;
    return keys.some(function(key){ return hints.keys.indexOf(key) !== -1; });
  });

  if (matches.length === 1) return { decision: matches[0], reason: 'matched_project_hints', hints: hints };
  if (!matches.length) return { decision: null, reason: 'no_project_match', hints: hints };
  return {
    decision: null,
    reason: 'ambiguous_project_match',
    hints: hints,
    matched_titles: matches.map(function(item){ return item.movie_title_cn || item.movie_title_en || 'unknown'; })
  };
}

function maybeSyncActiveProjectHandoff(rendered) {
  if (!ACTIVE_PROJECT) return { ok: false, skipped: true, reason: 'no_active_project' };
  var selected = selectDecisionForActiveProjectSync(rendered, ACTIVE_PROJECT);
  if (!selected.decision) {
    log('SYNC', '⚠️ 跳过 active project 同步：' + selected.reason);
    if (selected.matched_titles && selected.matched_titles.length) log('SYNC', '候选匹配冲突：' + selected.matched_titles.join(' / '));
    return { ok: false, skipped: true, reason: selected.reason };
  }

  var decision = selected.decision;
  var code = String(decision.library_code || movieCode(decision.movie_title_en || '')).toLowerCase();
  var cmd = [
    'scripts/sync_linying_research_handoff.py',
    '--project', ACTIVE_PROJECT,
    '--movie-code', code,
    '--movie-title-en', decision.movie_title_en || '',
    '--movie-title-cn', decision.movie_title_cn || '',
    '--sync-source', 'research_flow_active_project',
    '--run-id', RUN_ID
  ];
  if (rendered && rendered.briefing_md_path) cmd.push('--briefing-md', rendered.briefing_md_path);
  if (rendered && rendered.briefing_json_path) cmd.push('--briefing-json', rendered.briefing_json_path);

  var child = spawnSync('python3', cmd, {
    cwd: BASE,
    env: process.env,
    encoding: 'utf8',
    stdio: 'pipe'
  });
  var stdout = compactText(child.stdout || '');
  var stderr = compactText(child.stderr || '');
  if (child.status !== 0) {
    log('SYNC', '❌ active project 同步失败：' + (stderr || stdout || ('exit=' + child.status)));
    return { ok: false, skipped: false, reason: 'sync_failed', stdout: stdout, stderr: stderr };
  }
  var parsed = parseJSON(stdout) || {};
  log('SYNC', '✅ active project 已同步到 ' + ACTIVE_PROJECT + ' | ' + (parsed.status || 'ok'));
  return { ok: true, skipped: false, report: parsed };
}

function humanizeMovieCode(code) {
  return String(code || '')
    .split(/_+/)
    .filter(Boolean)
    .map(function(part){
      if (part.length <= 3) return part.toUpperCase();
      return part.slice(0, 1).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

function firstMeaningfulString(values) {
  for (var i = 0; i < (values || []).length; i += 1) {
    var text = compactText(values[i]);
    if (text && text !== '0' && text !== 'null' && text !== 'undefined') return text;
  }
  return '';
}

function firstMeaningfulYear(values) {
  for (var i = 0; i < (values || []).length; i += 1) {
    var n = Number(values[i]);
    if (Number.isFinite(n) && n >= 1888 && n <= 2100) return n;
  }
  return 0;
}

function resolveMovieMetadata(code) {
  var sources = Array.prototype.slice.call(arguments, 1).filter(Boolean);
  var movie_title_cn = firstMeaningfulString(sources.map(function(src){ return src && src.movie_title_cn; }));
  var movie_title_en = firstMeaningfulString(sources.map(function(src){ return src && src.movie_title_en; })) || humanizeMovieCode(code);
  var year = firstMeaningfulYear(sources.map(function(src){ return src && src.year; }));
  var studio = firstMeaningfulString(sources.map(function(src){ return src && src.studio; }));
  return {
    movie_title_cn: movie_title_cn,
    movie_title_en: movie_title_en,
    year: year,
    studio: studio
  };
}

/**
 * 检查 movie_library 中是否有完整研究档案
 * 返回：{ hit: true/false, profile: {}, research: {}, incremental: false/true }
 */
function libCheck(movie) {
  const code = movieCode(movie.movie_title_en);
  const profilePath = `${MOVIE_LIB}/${code}/profile.json`;
  const researchPath = `${MOVIE_LIB}/${code}/research_full.json`;

  if (!exists(profilePath) || !exists(researchPath)) {
    return { hit: false, code, profilePath, researchPath, profile: null, research: null, incremental: false };
  }

  try {
    const profile = readJson(profilePath);
    const research = readJson(researchPath);

    // 检查固定层是否完整
    const fixedComplete = !!(
      profile.power_structure && profile.geographic_prototype &&
      profile.social_mechanism && profile.emotional_resonance && profile.symbolic_system
    );
    // 检查动态层是否完整（english_points + possible_angles）
    const dynamicComplete = !!(
      (research.english_points?.length >= 3) && (research.possible_angles?.length >= 2)
    );

    if (fixedComplete && dynamicComplete) {
      return { hit: true, code, profilePath, researchPath, profile, research, incremental: false };
    } else if (fixedComplete && !dynamicComplete) {
      return { hit: true, code, profilePath, researchPath, profile, research, incremental: true };
    } else {
      return { hit: false, code, profilePath, researchPath, profile: null, research: null, incremental: false };
    }
  } catch {
    return { hit: false, code, profilePath, researchPath, profile: null, research: null, incremental: false };
  }
}

/**
 * 写固定层（profile.json）——不覆盖已有字段
 */
function libWriteProfile(code, fixedData, movie) {
  const profilePath = `${MOVIE_LIB}/${code}/profile.json`;
  const existing = exists(profilePath) ? readJson(profilePath) : {};
  const metadata = resolveMovieMetadata(code, fixedData, existing, movie);
  const inferredAnchors = uniqStrings(
    normalizeListField(existing.anchor_points)
      .concat(normalizeListField(fixedData.anchor_points))
      .concat(extractAnchorFragments([existing.geographic_prototype, fixedData.geographic_prototype].filter(Boolean).join('；'), 6))
      .concat(extractAnchorFragments([existing.base_knowledge, fixedData.base_knowledge].filter(Boolean).join('；'), 4))
      .concat(extractAnchorFragments([existing.symbolic_system, fixedData.symbolic_system].filter(Boolean).join('；'), 4))
  ).slice(0, 10);

  const merged = Object.assign({}, fixedData || {}, existing || {}, {
    movie_title_cn: metadata.movie_title_cn,
    movie_title_en: metadata.movie_title_en,
    year: metadata.year,
    studio: metadata.studio,
    power_structure: existing.power_structure || fixedData.power_structure || '',
    geographic_prototype: existing.geographic_prototype || fixedData.geographic_prototype || '',
    social_mechanism: existing.social_mechanism || fixedData.social_mechanism || '',
    emotional_resonance: existing.emotional_resonance || fixedData.emotional_resonance || '',
    symbolic_system: existing.symbolic_system || fixedData.symbolic_system || '',
    base_knowledge: existing.base_knowledge || fixedData.base_knowledge || '',
    anchor_points: inferredAnchors,
    last_updated: new Date().toISOString(),
    run_id: RUN_ID
  });

  writeJson(profilePath, merged);
  log('LIB', `✅ profile.json 更新：${code}`);
  return merged;
}

/**
 * 写动态层（research_full.json）——完整替换动态部分
 */
function libWriteDynamic(code, dynamicData, movie) {
  const researchPath = `${MOVIE_LIB}/${code}/research_full.json`;
  const existing = exists(researchPath) ? readJson(researchPath) : {};
  const metadata = resolveMovieMetadata(code, dynamicData, existing, movie);

  const merged = {
    ...existing,
    movie_title_cn: metadata.movie_title_cn,
    movie_title_en: metadata.movie_title_en,
    year: metadata.year,
    studio: metadata.studio,
    // 动态层：每天更新，不保留旧的
    english_points: dynamicData.english_points || [],
    possible_angles: dynamicData.possible_angles || [],
    depth_verdict: dynamicData.depth_verdict || {},
    last_dynamic_update: new Date().toISOString(),
    run_id: RUN_ID
  };

  writeJson(researchPath, merged);

  // sources.json：记录数据来源
  const sourcesPath = `${MOVIE_LIB}/${code}/sources.json`;
  const sources = exists(sourcesPath) ? readJson(sourcesPath) : { sources: [] };
  sources.sources.push({
    date: TODAY, run_id: RUN_ID, type: 'daily_research',
    score: dynamicData.depth_verdict?.worth_doing !== false ? 'PASS' : 'FAIL'
  });
  writeJson(sourcesPath, sources);

  // history/：每次更新追加记录
  const histPath = `${MOVIE_LIB}/${code}/history/${TODAY}_dynamic.json`;
  fs.mkdirSync(`${MOVIE_LIB}/${code}/history`, { recursive: true });
  writeJson(histPath, { date: TODAY, run_id: RUN_ID, dynamic: dynamicData });

  log('LIB', `✅ research_full.json 更新：${code}`);
  return merged;
}

/**
 * 导出 Markdown（movie_library/<code>/research_full.md）
 */
const PROFILE_RENDER_ORDER = [
  ['power_structure', '权力结构'],
  ['geographic_prototype', '地理 / 文化原型'],
  ['social_mechanism', '社会机制'],
  ['emotional_resonance', '情绪共鸣'],
  ['symbolic_system', '符号体系'],
  ['base_knowledge', '基础知识']
];

function normalizeEnglishPoint(entry) {
  var item = entry || {};
  return {
    time: compactText(item.time || '—'),
    english: compactText(item.english || ''),
    chinese: compactText(item.chinese || ''),
    depth: compactText(item.depth || item.depth_level || '进阶'),
    knowledge_type: compactText(item.knowledge_type || item.type || '')
  };
}

function pickEvidenceBindings(exp, limit) {
  var strong = Array.isArray(exp && exp.strong_bindings) ? exp.strong_bindings : [];
  var weak = Array.isArray(exp && exp.weak_bindings) ? exp.weak_bindings : [];
  var target = limit || 3;
  if (strong.length) return strong.slice(0, target);
  return weak.slice(0, target);
}

function summarizeBindingEvidence(binding) {
  var freshness = bindingFreshnessInfo(binding);
  var snapshot = freshness.snapshot || {};
  var title = compactText(binding && binding.news_title || snapshot.summary_zh || snapshot.title || '未命名新闻');
  if (freshness.anchor_label) title = freshness.anchor_label + '｜' + title;
  var angle = truncateText(conciseBindingAngle(binding), 120);
  var microNarrative = sanitizeAnchorNarrative(binding && binding.micro_hook || '');
  var microAnchors = uniqStrings(extractAnchorFragments(microNarrative, 4).map(compactAnchorLabel).filter(Boolean));
  var micro = microAnchors.length ? microAnchors.slice(0, 2).join(' / ') : truncateText(microNarrative, 70);
  var text = title;
  if (angle) text += ' -> 对应' + angle;
  if (micro) text += ' -> 锚点：' + micro;
  return compactText(text);
}

function buildEvidenceLinesFromExpansion(exp, limit, profile) {
  var primary = buildPrimaryBindingDeck(exp, profile, Math.max(limit || 3, 4));
  if (primary.length) {
    return primary.slice(0, limit || 3).map(function(entry){
      return summarizeBindingEvidence(entry.binding);
    }).filter(Boolean);
  }
  return pickEvidenceBindings(exp, limit || 3).map(summarizeBindingEvidence).filter(Boolean);
}

function compactAnchorLabel(value) {
  var text = compactText(value);
  if (!text) return '';
  if (text.length <= 36) return text;
  var fragments = extractAnchorFragments(text, 3).filter(function(fragment){
    var normalized = compactText(fragment);
    return normalized && normalized.length <= 28;
  });
  if (fragments.length) return compactText(fragments[0]);
  if (ANCHOR_HINT_RE.test(text) || /[A-Z][a-z]{2,}|[0-9]{2,}|\(|\)/.test(text)) return truncateText(text, 36);
  return '';
}

function buildMicroAnchorFocus(exp, profile, limit) {
  var fragments = [];
  pickEvidenceBindings(exp, Math.max((limit || 5), 3)).forEach(function(binding){
    var merged = compactText([sanitizeAnchorNarrative((binding && binding.micro_hook) || ''), (binding && binding.binding_angle) || ''].join(' | '));
    fragments = fragments.concat(extractAnchorFragments(merged, 6));
  });
  fragments = fragments.concat(normalizeListField(profile && profile.anchor_points));
  return uniqStrings(fragments.map(compactAnchorLabel).filter(Boolean)).slice(0, limit || 5);
}

function buildAngleReserveList(research, limit) {
  return uniqStrings((research && research.possible_angles || []).map(function(angle){
    return compactText(typeof angle === 'string' ? angle : angle && angle.angle);
  })).slice(0, limit || 4);
}

function conciseBindingAngle(binding) {
  var raw = sanitizeAnchorNarrative(binding && binding.binding_angle || '');
  if (!raw) return '';
  var short = compactText(raw.split(/[：:]/)[0]);
  if (short && short.length <= 28) return short;
  return truncateText(raw, 48);
}

function bindingIsHolidayLed(binding) {
  var text = flattenText([
    binding && binding.news_title,
    binding && binding.binding_angle,
    binding && binding.micro_hook
  ]);
  return /(复活节|easter|holy sepulchre|圣墓教堂|圣火|good friday|受难日|地球日|节日|节庆|清明)/i.test(text);
}

function profileAnchorTokens(profile) {
  var sources = []
    .concat(normalizeListField(profile && profile.anchor_points))
    .concat([
      profile && profile.geographic_prototype,
      profile && profile.power_structure,
      profile && profile.social_mechanism,
      profile && profile.symbolic_system,
      profile && profile.base_knowledge
    ]);
  var fragments = [];
  sources.forEach(function(item){
    var text = compactText(item);
    if (!text) return;
    var extracted = extractAnchorFragments(text, 8);
    if (extracted.length) fragments = fragments.concat(extracted);
    else fragments.push(text);
  });
  return uniqStrings(fragments.map(compactAnchorLabel).map(normalizeAnchorToken).filter(function(token){
    return token && token.length >= 3 && token.length <= 32;
  })).slice(0, 40);
}

function bindingTouchesProfileAnchor(binding, profile) {
  var tokens = profileAnchorTokens(profile);
  if (!tokens.length) return false;
  var bag = normalizeAnchorToken(flattenText([
    binding && binding.news_title,
    binding && binding.binding_angle,
    binding && binding.micro_hook
  ]));
  return tokens.some(function(token){
    return bag.indexOf(token) !== -1;
  });
}

function rankBindingsByFreshness(exp, limit) {
  var strong = Array.isArray(exp && exp.strong_bindings) ? exp.strong_bindings : [];
  var weak = Array.isArray(exp && exp.weak_bindings) ? exp.weak_bindings : [];
  return strong.concat(weak).map(function(binding){
    return { binding: binding, freshness: bindingFreshnessInfo(binding) };
  }).sort(function(a, b){
    return b.freshness.score - a.freshness.score;
  }).slice(0, limit || strong.length + weak.length || 0);
}

function bindingEditorialScore(binding, freshness, profile) {
  var info = freshness || bindingFreshnessInfo(binding);
  var level = compactText(binding && binding.binding_level || '').toLowerCase();
  var strength = compactText(binding && binding.binding_strength || '');
  var score = info.score;
  if (level === 'micro') score += 10;
  else if (level === 'hybrid') score += 6;
  else score -= 12;
  if (/强/.test(strength)) score += 8;
  else if (/中/.test(strength)) score += 2;
  else score -= 8;
  if (!bindingHasConcreteAnchor(binding)) score -= 12;
  if (!conciseBindingAngle(binding)) score -= 8;
  if (bindingIsHolidayLed(binding)) score -= 26;
  if (profile && bindingTouchesProfileAnchor(binding, profile)) score += 18;
  else if (profile) score -= 12;
  return score;
}

function buildPrimaryBindingDeck(exp, profile, limit) {
  var desired = limit || 3;
  var ranked = rankBindingsByFreshness(exp, 10).map(function(entry){
    return Object.assign({}, entry, {
      editorial_score: bindingEditorialScore(entry.binding, entry.freshness, profile)
    });
  }).sort(function(a, b){
    return b.editorial_score - a.editorial_score;
  }).filter(function(entry){
    return !bindingIsHolidayLed(entry.binding);
  });
  var strict = ranked.filter(function(entry){
    return (!profile || bindingTouchesProfileAnchor(entry.binding, profile))
      && entry.editorial_score >= 24;
  });
  if (strict.length >= desired || !profile) return strict.slice(0, desired);

  var relaxed = ranked.filter(function(entry){
    var strength = compactText(entry.binding && entry.binding.binding_strength || '');
    var level = compactText(entry.binding && entry.binding.binding_level || '').toLowerCase();
    return entry.editorial_score >= 18
      && (bindingHasConcreteAnchor(entry.binding) || /强/.test(strength) || level === 'micro' || level === 'hybrid');
  });

  var combined = strict.slice();
  relaxed.forEach(function(entry){
    var key = normalizeAnchorToken(flattenText([
      entry.binding && entry.binding.news_title,
      entry.binding && entry.binding.binding_angle,
      entry.binding && entry.binding.micro_hook
    ]));
    var duplicated = combined.some(function(existing){
      var existingKey = normalizeAnchorToken(flattenText([
        existing.binding && existing.binding.news_title,
        existing.binding && existing.binding.binding_angle,
        existing.binding && existing.binding.micro_hook
      ]));
      return existingKey && existingKey === key;
    });
    if (!duplicated) combined.push(entry);
  });
  return combined.slice(0, desired);
}

function relationHookText(binding, freshness) {
  var info = freshness || bindingFreshnessInfo(binding);
  var title = compactText(binding && binding.news_title || (info.snapshot && (info.snapshot.summary_zh || info.snapshot.title)) || '未命名新闻');
  var angle = conciseBindingAngle(binding);
  var micro = sanitizeAnchorNarrative(binding && binding.micro_hook || '');
  var anchors = uniqStrings(extractAnchorFragments(micro, 4).map(compactAnchorLabel).filter(Boolean)).slice(0, 2);
  var parts = [];
  parts.push((info.anchor_label ? info.anchor_label + '｜' : '') + title);
  if (angle) parts.push(angle);
  if (anchors.length) parts.push(anchors.join(' / '));
  return compactText(parts.join(' -> '));
}

function buildRelationHooksFromExpansion(exp, limit, profile) {
  var ranked = buildPrimaryBindingDeck(exp, profile, Math.max(limit || 3, 4));
  return uniqStrings(ranked.map(function(entry){
    return relationHookText(entry.binding, entry.freshness);
  }).filter(Boolean)).slice(0, limit || 3);
}

function buildEntryPointFromExpansion(exp, profile) {
  var ranked = buildPrimaryBindingDeck(exp, profile, 4);
  if (!ranked.length) return '';
  var primary = ranked[0];
  var secondary = ranked[1];
  var angle = conciseBindingAngle(primary.binding);
  var anchors = uniqStrings(extractAnchorFragments(sanitizeAnchorNarrative(primary.binding && primary.binding.micro_hook || ''), 4).map(compactAnchorLabel).filter(Boolean)).slice(0, 2);
  var parts = [];
  parts.push((primary.freshness.anchor_label || '今天') + '先从「' + compactText(primary.binding && primary.binding.news_title || '') + '」切入');
  if (angle) parts.push('把影片里的' + angle + '落到现实新闻');
  if (anchors.length) parts.push('抓手落在' + anchors.join('、'));
  if (secondary && (secondary.freshness.score >= 24 || secondary.editorial_score >= 18)) {
    parts.push((secondary.freshness.same_day ? '同日' : (secondary.freshness.anchor_label || '随后')) + '再接「' + compactText(secondary.binding && secondary.binding.news_title || '') + '」补出第二条关系链');
  }
  return compactText(parts.join('，'));
}

function buildDistinctiveValue(decision, exp, profile) {
  var ranked = buildPrimaryBindingDeck(exp, profile, 6);
  var angles = uniqStrings(ranked.map(function(entry){
    return conciseBindingAngle(entry.binding);
  }).filter(Boolean));
  if (angles.length >= 3) {
    return '不是只蹭单条热点，而是同一时段能同时站住' + angles.slice(0, 3).join('、') + '三条现实链条，区分度明显高于只靠单点借题的相邻选题';
  }
  if (angles.length >= 2) {
    return '不是单点借题，而是同一时段能同时站住' + angles.slice(0, 2).join('与') + '两条现实链条';
  }
  if (ranked.length && decision && decision.q5_standalone_value === '值得') {
    return '去掉初始带出新闻后，今天仍保留可以独立展开的现实抓手';
  }
  return '';
}

function relevantHolidaySignals(result, exp, limit) {
  var nearby = nearbyHolidaySignals(TODAY, HOLIDAY_WINDOW_DAYS);
  if (!nearby.length) return [];
  var bag = flattenText([
    result && result.movie,
    result && result.profile,
    result && result.research,
    buildEvidenceLinesFromExpansion(exp, 3)
  ]).toLowerCase();
  return nearby.filter(function(signal){
    if (!signal) return false;
    if (bag.indexOf(String(signal.name || '').toLowerCase()) !== -1) return true;
    return (signal.themes || []).some(function(theme){
      return bag.indexOf(String(theme || '').toLowerCase()) !== -1;
    });
  }).slice(0, limit || 2);
}

function buildMovieWhyNow(decision, result, exp, holidayText) {
  var fresh = buildPrimaryBindingDeck(exp, result && result.profile, 4).filter(function(entry){
    return entry.freshness.day_diff <= 2;
  }).slice(0, 3);
  if (!fresh.length) fresh = buildPrimaryBindingDeck(exp, result && result.profile, 2);
  var holidayBindings = rankBindingsByFreshness(exp, 4).filter(function(entry){
    return bindingIsHolidayLed(entry.binding);
  }).slice(0, 1);
  var relevantHolidays = relevantHolidaySignals(result, exp, 2).map(formatHolidaySignal);
  var parts = [];
  fresh.forEach(function(entry, index){
    var binding = entry.binding || {};
    var angle = conciseBindingAngle(binding);
    var anchors = uniqStrings(extractAnchorFragments(sanitizeAnchorNarrative(binding.micro_hook || ''), 4).map(compactAnchorLabel).filter(Boolean)).slice(0, 2);
    var prefix = entry.freshness.anchor_label || (index === 0 ? '今天' : '同日');
    var clause = prefix + '，「' + compactText(binding.news_title || '') + '」';
    if (angle) clause += '把影片里的' + angle + '重新拉回现实';
    if (anchors.length && index === 0) clause += '，抓手落在' + anchors.join('、');
    parts.push(compactText(clause));
  });
  if (fresh.length >= 2 && decision && decision.q5_standalone_value === '值得') parts.push('这不是单条新闻硬拉，而是同一时段有多条现实链条同时成立');
  if (fresh.length && holidayBindings.length && relevantHolidays.length && /仪式|牺牲|信仰|家庭|纪念|节庆/.test(flattenText(holidayBindings.map(function(entry){ return entry.binding && entry.binding.binding_angle; })))) {
    parts.push('时点上临近 ' + relevantHolidays.join('；') + '，但仅作为次级情绪 / 仪式锚点');
  }
  return compactText(parts.join('；'));
}

function buildCorrelationSummary(decision, result, exp, microFocus, relationHooks) {
  var parts = [];
  var matchType = compactText(decision && decision.q1_match_type || '');
  var angles = pickEvidenceBindings(exp, 2).map(function(binding){
    return compactText(binding && binding.binding_angle || '');
  }).filter(Boolean);
  if (matchType) parts.push(`本片与今日新闻属于${matchType}，不是停留在概念撞题`);
  if (angles.length) parts.push(angles.join('；'));
  if (relationHooks && relationHooks.length) parts.push(`最硬的关联抓手是 ${relationHooks.slice(0, 2).join('；')}`);
  if (microFocus && microFocus.length) parts.push(`最终能落到的微观锚点集中在 ${microFocus.slice(0, 4).join('、')}`);
  if (!parts.length && decision && decision.overall_verdict) parts.push(compactText(decision.overall_verdict));
  return compactText(parts.join('；'));
}

function sanitizeWhyNowText(text) {
  var raw = compactText(text);
  if (!raw) return '';
  var clauses = raw.split(/[；;]/).map(compactText).filter(Boolean);
  if (!clauses.length) return raw;
  var ongoingHints = /(持续|发酵|延续|余波|仍在|讨论|后续|效应|继续)/;
  var holidaySignals = nearbyHolidaySignals(TODAY, HOLIDAY_WINDOW_DAYS);
  var kept = clauses.filter(function(clause){
    var matched = holidaySignals.find(function(signal){
      return clause.indexOf(signal.name) !== -1;
    });
    if (!matched) return true;
    if (Math.abs(matched.offset_days) <= 3) return true;
    return ongoingHints.test(clause);
  });
  return compactText((kept.length ? kept : clauses).join('；'));
}

function normalizeDecisionRecord(decision) {
  var row = Object.assign({}, decision || {});
  var q1 = compactText(row.q1_match_type || '');
  if (/机制/.test(q1)) q1 = '机制匹配';
  else if (/原型/.test(q1)) q1 = '原型匹配';
  else if (/概念/.test(q1)) q1 = '概念相似';

  var q2 = compactText(row.q2_news_adsorption || '');
  if (/一条|带出/.test(q2) && !/吸附/.test(q2)) q2 = '一条新闻带出';
  else if (/吸附|相关新闻|更多/.test(q2)) q2 = '能吸附更多相关新闻';

  var q3 = compactText(row.q3_new_contacts || '');
  if (/无|没有|否/.test(q3)) q3 = '无';
  else if (q3) q3 = '有';

  var q5 = compactText(row.q5_standalone_value || '');
  if (/不/.test(q5)) q5 = '不值得';
  else if (q5) q5 = '值得';

  var verdict = compactText(row.overall_verdict || '');
  var confidence = compactText(String(row.confidence || '').toUpperCase());
  if (!/^(HIGH|MEDIUM|LOW)$/.test(confidence)) confidence = 'MEDIUM';
  var decisionValue = compactText(String(row.decision || '').toUpperCase());
  if (decisionValue.indexOf('DO_NOT') !== -1) decisionValue = 'DO_NOT';
  else decisionValue = 'DO';

  return Object.assign({}, row, {
    movie_title_cn: compactText(row.movie_title_cn || ''),
    movie_title_en: compactText(row.movie_title_en || ''),
    decision: decisionValue,
    q1_match_type: q1 || '概念相似',
    q2_news_adsorption: q2 || '一条新闻带出',
    q3_new_contacts: q3 || '无',
    q5_standalone_value: q5 || '不值得',
    overall_verdict: verdict || '待补充',
    confidence: confidence,
    report_design: Object.assign({}, row.report_design || {}),
    angle_design: Object.assign({}, row.angle_design || {})
  });
}

function buildDecisionReportDesign(decision, result, exp) {
  var legacy = Object.assign({}, decision && decision.angle_design || {});
  var report = Object.assign({}, decision && decision.report_design || {});
  var research = result && result.research || {};
  var profile = result && result.profile || {};
  var verdict = Object.assign({}, research.depth_verdict || {}, exp && exp.expansion_verdict || {});
  var holidayText = nearbyHolidayContextText(TODAY, HOLIDAY_WINDOW_DAYS);
  var hasExpansionBindings = !!((Array.isArray(exp && exp.strong_bindings) && exp.strong_bindings.length) || (Array.isArray(exp && exp.weak_bindings) && exp.weak_bindings.length));
  var rankedBindings = rankBindingsByFreshness(exp, 6);
  var relationHooks = buildRelationHooksFromExpansion(exp, 3, profile);
  if (!relationHooks.length && !hasExpansionBindings) relationHooks = uniqStrings(normalizeListField(report.relation_hooks || []).map(compactText).filter(Boolean));
  var microFocus = uniqStrings(normalizeListField(report.micro_anchor_focus || []).map(sanitizeAnchorNarrative).map(compactAnchorLabel).filter(Boolean));
  if (!microFocus.length) microFocus = buildMicroAnchorFocus(exp, profile, 5);
  var angleReserve = uniqStrings(normalizeListField(report.angle_reserve || []).map(compactText).filter(Boolean));
  if (!angleReserve.length) angleReserve = buildAngleReserveList(research, 4);
  var evidenceLines = buildEvidenceLinesFromExpansion(exp, 3, profile);
  if (!evidenceLines.length) evidenceLines = uniqStrings(normalizeListField(report.strongest_evidence || []).map(compactText).filter(Boolean));
  var englishPointsRaw = Array.isArray(report.english_points) && report.english_points.length
    ? report.english_points
    : Array.isArray(legacy.english_points) && legacy.english_points.length
      ? legacy.english_points
      : (research.english_points || []);
  var englishPoints = englishPointsRaw.map(normalizeEnglishPoint).filter(function(item){ return item.english; }).slice(0, 2);
  var mainThesis = compactText(report.main_thesis || legacy.main_angle || angleReserve[0] || decision && decision.overall_verdict || verdict.final_reason || verdict.reason || '');
  var caveat = compactText(report.caveat || ((legacy.risk_notes || [])[0]) || '');
  var entryPoint = compactText(buildEntryPointFromExpansion(exp, profile) || report.entry_point || relationHooks[0] || '');
  var distinctiveValue = compactText(buildDistinctiveValue(decision, exp, profile) || report.distinctive_value || '');
  var sameDayCount = rankedBindings.filter(function(entry){ return entry.freshness.same_day; }).length;
  var recentCount = rankedBindings.filter(function(entry){ return entry.freshness.recent; }).length;
  var historyLeakCount = rankedBindings.filter(function(entry){ return entry.freshness.history_leak; }).length;
  var freshnessScore = rankedBindings.reduce(function(total, entry){
    return total + entry.freshness.score;
  }, 0);

  return {
    main_thesis: mainThesis || '待补充',
    entry_point: entryPoint,
    why_now: sanitizeWhyNowText(buildMovieWhyNow(decision, result, exp, holidayText) || report.why_now || ''),
    relation_hooks: relationHooks.slice(0, 3),
    correlation_analysis: compactText(report.correlation_analysis || buildCorrelationSummary(decision, result, exp, microFocus, relationHooks)),
    strongest_evidence: evidenceLines.slice(0, 3),
    micro_anchor_focus: microFocus.slice(0, 5),
    distinctive_value: distinctiveValue,
    angle_reserve: angleReserve.slice(0, 4),
    english_points: englishPoints,
    caveat: caveat,
    total_bound: (exp && exp.total_bound) || 0,
    strong_binding_count: Array.isArray(exp && exp.strong_bindings) ? exp.strong_bindings.length : 0,
    weak_binding_count: Array.isArray(exp && exp.weak_bindings) ? exp.weak_bindings.length : 0,
    same_day_binding_count: sameDayCount,
    recent_binding_count: recentCount,
    historical_tail_count: historyLeakCount,
    freshness_score: freshnessScore,
    has_current_news_anchor: recentCount > 0,
    has_same_day_anchor: sameDayCount > 0,
    micro_anchor_count: verdict.micro_anchor_count != null ? verdict.micro_anchor_count : microFocus.length,
    geo_prototype_anchor_count: verdict.geo_prototype_anchor_count != null ? verdict.geo_prototype_anchor_count : 0
  };
}

function decisionPrimaryEvidenceTitle(decision, exp) {
  var report = decision && decision.report_design || {};
  var first = compactText((report.strongest_evidence || [])[0] || '');
  if (!first) {
    var binding = pickEvidenceBindings(exp, 1)[0] || {};
    first = compactText(binding.news_title || '');
  }
  if (!first) return '';
  first = first.replace(/^\d{1,2}月\d{1,2}日[｜|]\s*/, '');
  return compactText(first.split(/\s*[→:：-]\s*/)[0]);
}

function normalizeAnchorToken(value) {
  return compactText(String(value || '').toLowerCase()).replace(/[（）()「」『』《》"'`.,:：;；/\\\-]/g, '');
}

function decisionMicroAnchorTokens(decision) {
  var report = decision && decision.report_design || {};
  return uniqStrings((report.micro_anchor_focus || []).map(compactAnchorLabel).map(normalizeAnchorToken).filter(Boolean));
}

function decisionEditorialScore(decision) {
  var report = decision && decision.report_design || {};
  var score = 0;
  score += decision && decision.confidence === 'HIGH' ? 40 : decision && decision.confidence === 'MEDIUM' ? 24 : 12;
  score += (decision && decision.q5_standalone_value === '值得') ? 16 : 0;
  score += Number(decision && decision.q4_angle_count || 0) * 4;
  score += Number(report.strong_binding_count || 0) * 5;
  score += Math.min(Number(report.micro_anchor_count || 0), 30) * 0.5;
  score += decision && decision.q2_news_adsorption === '能吸附更多相关新闻' ? 8 : 0;
  score += Math.min(Number(report.freshness_score || 0), 60);
  score += Number(report.same_day_binding_count || 0) * 8;
  score += Array.isArray(report.relation_hooks) ? report.relation_hooks.length * 6 : 0;
  score += compactText(report.entry_point || '') ? 10 : -8;
  score += compactText(report.distinctive_value || '') ? 8 : -4;
  var caveat = compactText(report.caveat || '');
  if (/单一新闻|热度快速消退|地理\/文化距离|抽象|较弱/.test(caveat)) score -= 10;
  score -= Number(report.historical_tail_count || 0) * 6;
  if (!report.has_current_news_anchor) score -= 18;
  return score;
}

function decisionOverlapStrength(left, right, leftExp, rightExp) {
  var score = 0;
  var leftPrimary = normalizeAnchorToken(decisionPrimaryEvidenceTitle(left, leftExp));
  var rightPrimary = normalizeAnchorToken(decisionPrimaryEvidenceTitle(right, rightExp));
  if (leftPrimary && rightPrimary && leftPrimary === rightPrimary) score += 4;
  var leftTokens = decisionMicroAnchorTokens(left);
  var rightTokens = decisionMicroAnchorTokens(right);
  var overlap = leftTokens.filter(function(token){ return rightTokens.includes(token); });
  score += Math.min(overlap.length, 4);
  return score;
}

function curateDecisionPortfolio(decisions, expansions) {
  var expMap = new Map((expansions || []).map(function(item){ return [item.movie_title_cn, item]; }));
  var prepared = (decisions || []).map(function(decision){
    return Object.assign({}, decision, {
      portfolio_status: decision && decision.decision === 'DO' ? 'CANDIDATE' : 'SKIP',
      portfolio_reason: ''
    });
  });

  var candidates = prepared.filter(function(item){ return item.decision === 'DO'; }).sort(function(a, b){
    return decisionEditorialScore(b) - decisionEditorialScore(a);
  });

  var kept = [];
  candidates.forEach(function(item){
    var report = item.report_design || {};
    var reason = '';
    if (!compactText(report.entry_point || '') || !Array.isArray(report.relation_hooks) || report.relation_hooks.length < 2) {
      reason = '缺少可直接落笔的切口或至少2条关联抓手，暂不进入最终拍板列表';
    }
    if (!reason && !report.has_current_news_anchor) {
      reason = 'why-now 新鲜度不足，缺少明确的当日 / 近两日新闻抓手';
    }
    if (!reason && (item.q4_angle_count || 0) < 5 && (report.strong_binding_count || 0) <= 1) {
      reason = '观点数与绑定支撑偏弱，暂不进入最终拍板列表';
    }
    if (!reason) {
      for (var i = 0; i < kept.length; i += 1) {
        var existing = kept[i];
        var overlap = decisionOverlapStrength(item, existing, expMap.get(item.movie_title_cn), expMap.get(existing.movie_title_cn));
        if (overlap >= 4 && decisionEditorialScore(item) <= decisionEditorialScore(existing) + 6) {
          reason = '与《' + existing.movie_title_cn + '》共享高重合锚点，编辑去重';
          break;
        }
      }
    }
    if (reason) {
      item.portfolio_status = 'DROP';
      item.portfolio_reason = reason;
      return;
    }
    item.portfolio_status = 'KEEP';
    kept.push(item);
  });

  if (!kept.length && candidates.length) {
    var fallback = candidates[0];
    var fallbackReport = fallback.report_design || {};
    if (decisionEditorialScore(fallback) >= 80
      && compactText(fallbackReport.entry_point || '')
      && Array.isArray(fallbackReport.relation_hooks)
      && fallbackReport.relation_hooks.length >= 2
      && fallbackReport.has_current_news_anchor) {
      fallback.portfolio_status = 'KEEP';
      fallback.portfolio_reason = '';
    }
  }

  return prepared;
}

function enrichDecisionForBriefing(decision, result, exp) {
  var reportDesign = buildDecisionReportDesign(decision || {}, result || {}, exp || {});
  var angleDesign = Object.assign({}, decision && decision.angle_design || {});
  if (!compactText(angleDesign.main_angle || '')) angleDesign.main_angle = reportDesign.main_thesis;
  if (!Array.isArray(angleDesign.english_points) || !angleDesign.english_points.length) angleDesign.english_points = reportDesign.english_points;
  if ((!Array.isArray(angleDesign.risk_notes) || !angleDesign.risk_notes.length) && reportDesign.caveat) angleDesign.risk_notes = [reportDesign.caveat];
  return Object.assign({}, decision, {
    angle_design: angleDesign,
    report_design: reportDesign
  });
}

function movieArtifactLookupKeys(movie_title_cn, movie_title_en) {
  return uniqStrings([
    compactText(movie_title_cn || ''),
    normalizeTitle(movie_title_en || '')
  ]).filter(Boolean);
}

function buildMovieArtifactMap(items, getter) {
  var map = new Map();
  (items || []).forEach(function(item){
    var payload = getter(item) || {};
    movieArtifactLookupKeys(payload.movie_title_cn, payload.movie_title_en).forEach(function(key){
      if (!map.has(key)) map.set(key, item);
    });
  });
  return map;
}

function lookupMovieArtifact(map, decision) {
  if (!map) return null;
  var keys = movieArtifactLookupKeys(decision && decision.movie_title_cn, decision && decision.movie_title_en);
  for (var i = 0; i < keys.length; i += 1) {
    if (map.has(keys[i])) return map.get(keys[i]);
  }
  return null;
}

function buildResearchMarkdown(movie, profile, research, dailyResearch) {
  const verdict = Object.assign({}, research.depth_verdict || {}, dailyResearch?.expansion_verdict || {});
  const anchors = uniqStrings(normalizeListField(profile.anchor_points));
  const strongBindings = Array.isArray(dailyResearch?.strong_bindings) ? dailyResearch.strong_bindings : [];
  const weakBindings = Array.isArray(dailyResearch?.weak_bindings) ? dailyResearch.weak_bindings : [];
  const englishPoints = Array.isArray(research.english_points) ? research.english_points : [];
  const possibleAngles = Array.isArray(research.possible_angles) ? research.possible_angles : [];
  const evidenceLines = buildEvidenceLinesFromExpansion(dailyResearch, 3, profile);
  const holidayText = nearbyHolidayContextText(TODAY, HOLIDAY_WINDOW_DAYS);
  const whyNowLine = buildMovieWhyNow({ q5_standalone_value: verdict.worth_doing_updated !== false && verdict.worth_doing !== false ? '值得' : '不值得' }, { research: research, profile: profile }, dailyResearch, holidayText);
  const microFocus = buildMicroAnchorFocus(dailyResearch, profile, 6);

  let md = `# 电影深研终稿 · ${movie.movie_title_cn}（${movie.movie_title_en}）\n\n`;
  md += `**日期：** ${TODAY} | **RUN_ID：** ${RUN_ID}\n`;
  md += `**年份：** ${movie.year || profile.year || '—'} | **公司：** ${movie.studio || profile.studio || '—'}\n`;
  if (movie.source_news) md += `**带出新闻：** ${compactText(movie.source_news)}\n`;
  if (Array.isArray(movie.match_dimensions) && movie.match_dimensions.length) md += `**初始匹配类型：** ${movie.match_dimensions.join(' / ')}\n`;
  md += `\n---\n\n`;

  md += `## 固定层：电影知识库\n\n`;
  PROFILE_RENDER_ORDER.forEach(function(entry){
    const key = entry[0];
    const label = entry[1];
    const value = compactText(profile[key] || '');
    if (!value) return;
    md += `### ${label}\n${value}\n\n`;
  });
  if (anchors.length) {
    md += `### 本地锚点库\n`;
    anchors.forEach(function(anchor){ md += `- ${anchor}\n`; });
    md += `\n`;
  }

  md += `## 动态层：今日新闻绑定\n\n`;
  md += `- 绑定新闻数：${dailyResearch?.total_bound || 0}\n`;
  md += `- 强绑定：${strongBindings.length} 条\n`;
  md += `- 弱绑定：${weakBindings.length} 条\n`;
  if (verdict.micro_anchor_count != null) md += `- 微观锚点数：${verdict.micro_anchor_count}\n`;
  if (verdict.geo_prototype_anchor_count != null) md += `- 地名 / 原型锚点数：${verdict.geo_prototype_anchor_count}\n`;
  md += `- 自信度变化：${verdict.confidence_change || verdict.confidence || 'SAME'}\n`;
  md += `- 今日判断：${verdict.worth_doing_updated !== false && verdict.worth_doing !== false ? '✅ 值得做' : '❌ 不值得做'}\n\n`;

  if (verdict.final_reason || verdict.reason) {
    md += `### 今日相关性判断\n${compactText(verdict.final_reason || verdict.reason)}\n\n`;
  }

  if (whyNowLine) {
    md += `### 为什么今天还能做\n${whyNowLine}\n\n`;
  }

  if (evidenceLines.length) {
    md += `### 最强证据链\n`;
    evidenceLines.forEach(function(line){ md += `- ${line}\n`; });
    md += `\n`;
  }

  if (microFocus.length) {
    md += `### 微观锚点 / 原型落点\n`;
    microFocus.forEach(function(item){ md += `- ${item}\n`; });
    md += `\n`;
  }

  if (strongBindings.length) {
    md += `### 强绑定新闻\n`;
    strongBindings.forEach(function(binding, index){
      md += `${index + 1}. ${compactText(binding.news_title || '未命名新闻')}\n`;
      md += `   - 优先级：${compactText(binding.news_priority || '—')}\n`;
      md += `   - 绑定强度：${compactText(binding.binding_strength || '—')} / ${compactText(binding.binding_level || '—')}\n`;
      md += `   - 关联角度：${compactText(binding.binding_angle || '—')}\n`;
      if (compactText(binding.micro_hook || '')) md += `   - 微观锚点：${compactText(binding.micro_hook)}\n`;
      md += `\n`;
    });
  }

  if (weakBindings.length) {
    md += `### 弱绑定新闻\n`;
    weakBindings.forEach(function(binding, index){
      md += `${index + 1}. ${compactText(binding.news_title || '未命名新闻')}\n`;
      md += `   - 绑定强度：${compactText(binding.binding_strength || '弱')} / ${compactText(binding.binding_level || '—')}\n`;
      md += `   - 关联角度：${compactText(binding.binding_angle || '—')}\n`;
      if (compactText(binding.micro_hook || '')) md += `   - 微观锚点：${compactText(binding.micro_hook)}\n`;
      md += `\n`;
    });
  }

  md += `## 英文知识点\n\n`;
  if (!englishPoints.length) {
    md += `暂无。\n\n`;
  } else {
    englishPoints.slice(0, 8).forEach(function(ep, index){
      md += `${index + 1}. ${compactText(ep.english || '—')}\n`;
      md += `   - 中文：${compactText(ep.chinese || '—')}\n`;
      md += `   - 时间：${compactText(ep.time || '—')}\n`;
      md += `   - 深度：${compactText(ep.depth_level || '基础')} | 类型：${compactText(ep.knowledge_type || '词汇')}\n\n`;
    });
  }

  md += `## 可延展角度\n\n`;
  if (!possibleAngles.length) {
    md += `暂无。\n\n`;
  } else {
    possibleAngles.slice(0, 8).forEach(function(angle, index){
      md += `${index + 1}. ${compactText(angle.angle || '—')}\n`;
      md += `   - 深度上限：${compactText(angle.depth_ceiling || '—')}\n`;
      if (compactText(angle.news_connection_potential || '')) md += `   - 新闻连接：${compactText(angle.news_connection_potential)}\n`;
      md += `\n`;
    });
  }

  if (Array.isArray(verdict.concerns) && verdict.concerns.length) {
    md += `## 校准提示\n`;
    verdict.concerns.slice(0, 3).forEach(function(concern){ md += `- ${compactText(concern)}\n`; });
    if (holidayText !== '无') md += `- 当前时点可参考临近节日：${holidayText}，但只能作为次级相关性辅助，不能替代新闻与微观锚点。\n`;
    md += `\n`;
  }

  md += `*林影研报v5 | ${RUN_ID}*\n`;
  return md;
}

function libExportMD(code, profile, research, movie, dailyResearch) {
  const mdPath = `${MOVIE_LIB}/${code}/research_full.md`;
  const exportPath = `${EXPORTS}/${TODAY}_${code}_research.md`;
  const md = buildResearchMarkdown(movie, profile, research, dailyResearch);

  // 两份：library存档 + exports
  fs.writeFileSync(mdPath, md, 'utf8');
  fs.writeFileSync(exportPath, md, 'utf8');
  log('LIB', `✅ research_full.md 导出：${mdPath}`);
  return { mdPath, exportPath };
}

function libPersistFinalResearchMD(code, movie, profile, research, dailyResearch) {
  const md = buildResearchMarkdown(movie, profile, research, dailyResearch || {});
  const mdPath = `${MOVIE_LIB}/${code}/research_full.md`;
  const exportPath = `${EXPORTS}/${TODAY}_${code}_research.md`;
  fs.writeFileSync(mdPath, md, 'utf8');
  fs.writeFileSync(exportPath, md, 'utf8');
  log('LIB', `✅ 最终深研稿落盘：${mdPath}`);
  return { md: md, mdPath: mdPath, exportPath: exportPath };
}

function libArchiveSnapshot(code, profile, research, movie, dailyResearch, exportInfo) {
  var historyDir = `${MOVIE_LIB}/${code}/history`;
  fs.mkdirSync(historyDir, { recursive: true });
  var stamp = RUN_ID.replace(/:/g, '-');
  var snapshot = {
    date: TODAY,
    archived_at: new Date().toISOString(),
    run_id: RUN_ID,
    movie: {
      movie_title_cn: movie.movie_title_cn || profile.movie_title_cn || '',
      movie_title_en: movie.movie_title_en || profile.movie_title_en || '',
      year: movie.year || profile.year || 0,
      studio: movie.studio || profile.studio || ''
    },
    profile: profile,
    research: research,
    daily_research: dailyResearch || null,
    export_info: exportInfo || null
  };
  var jsonPath = `${historyDir}/${stamp}_full_snapshot.json`;
  writeJson(jsonPath, snapshot);
  var mdPath = `${historyDir}/${stamp}_research.md`;
  if (exportInfo && exportInfo.mdPath && exists(exportInfo.mdPath)) {
    fs.copyFileSync(exportInfo.mdPath, mdPath);
  }
  log('LIB', `🗂️ 历史快照：${jsonPath}`);
  return { jsonPath: jsonPath, mdPath: exists(mdPath) ? mdPath : '' };
}

// ─── A. 抓新闻 ─────────────────────────────
async function stepA(options) {
  options = options || {};
  log('A', '抓新闻...');
  state('A');
  if (exists(NEWS_JSON)) {
    try {
      const n = readJson(NEWS_JSON);
      if (snapshotHongKongDate(n) === TODAY && hasRichNewsSnapshot(n)) {
        if (REUSE_NEWS || options.reuseNews) {
          log('A', `今日已有 ${n.stats && n.stats.total || pickNewsList(n).length} 条，复用现有快照`);
          sp('news_raw', 'latest.json', n);
          return n;
        }
        log('A', `今日已有 ${n.stats && n.stats.total || pickNewsList(n).length} 条，但按新规则强制重新抓取`);
      } else if (snapshotHongKongDate(n) === TODAY) {
        log('A', '⚠️ 检测到同日旧版/半成品快照，不作为复用基线');
      }
    } catch {}
  }
  const news = await new Promise((res, rej) => {
    const ch = spawn('node', ['skills/linying_news_fetcher/scripts/news_fetcher.js', NEWS_JSON], { cwd: BASE, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let settled = false;
    let forceKillTimer = null;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      handler(value);
    };
    const tryUseTodaySnapshot = (reason) => {
      if (!exists(NEWS_JSON)) return false;
      try {
        const snapshot = readJson(NEWS_JSON);
        const snapshotDate = snapshotHongKongDate(snapshot);
        if (snapshot && snapshotDate === TODAY && hasRichNewsSnapshot(snapshot)) {
          log('A', `⚠️ news_fetcher ${reason}，沿用已写入 latest.json 继续（${snapshot.stats && snapshot.stats.total || pickNewsList(snapshot).length}条）`);
          try { ch.kill('SIGTERM'); } catch {}
          forceKillTimer = setTimeout(() => {
            try { ch.kill('SIGKILL'); } catch {}
          }, 5000);
          if (forceKillTimer && typeof forceKillTimer.unref === 'function') forceKillTimer.unref();
          finish(res, snapshot);
          return true;
        }
      } catch {}
      return false;
    };
    const timeoutTimer = setTimeout(() => {
      if (tryUseTodaySnapshot('超时')) return;
      try { ch.kill('SIGTERM'); } catch {}
      forceKillTimer = setTimeout(() => {
        try { ch.kill('SIGKILL'); } catch {}
      }, 5000);
      if (forceKillTimer && typeof forceKillTimer.unref === 'function') forceKillTimer.unref();
      finish(rej, new Error('news_fetcher timeout without valid today snapshot'));
    }, Math.max(10000, Number(options.timeoutMs) || STEP_A_FETCH_TIMEOUT_MS));
    ch.stdout.on('data', d => { out = (out + d.toString()).slice(-4000); });
    ch.stderr.on('data', d => err += d.toString());
    ch.on('close', c => {
      if (settled) return;
      if (c === 0) {
        try {
          const written = readJson(NEWS_JSON);
          if (!hasRichNewsSnapshot(written)) throw new Error('latest.json 缺少新版摘要字段或仍是旧结构');
          finish(res, written);
        }
        catch (e) { finish(rej, new Error('读取 latest.json 失败: ' + e.message)); }
        return;
      }
      if (tryUseTodaySnapshot('异常退出')) return;
      finish(rej, new Error((err || out || ('news_fetcher exit ' + c)).slice(0, 400)));
    });
    ch.on('error', rej);
  });
  sp('news_raw', 'latest.json', news);
  log('A', `✅ ${news.stats.total}条`);
}

// ─── A2. 初始新闻包：立即存档+推送 ──────────────────────────
async function stepA2_initialArchive(news) {
  log('A2', '📦 初始新闻包存档...');
  state('A2');
  const stats = news.stats || {};
  const items = news.news || [];
  const highPriority = items.filter(n => {
    const text = ((n.title || '') + ' ' + (n.desc || '')).toLowerCase();
    return n.lang === 'en' && (
      /trump|donald|white house|congress|senate|republican|democrat|biden|harris|u\.s\.|president/i.test(text) ||
      /war|invasion|attack|military|troop|conflict|ceasefire|nato/i.test(text) ||
      /ukraine|israel|iran|russia|china|taliban|regime|nuclear sanction|tariff|immigration/i.test(text)
    );
  });
  const zhItems = items.filter(n => n.lang === 'zh').sort((a, b) => (b.sc || b.score || 0) - (a.sc || a.score || 0));

  // JSON快照
  writeJson(`${RAW_NEWS}/${TODAY}_initial_news.json`, { ...news, archived_at: new Date().toISOString(), run_id: RUN_ID });

  // Markdown人读版
  let md = `# 📰 林影研报 · 初始新闻包 · ${TODAY}\n\n`;
  md += `**抓取时间：** ${new Date().toISOString().slice(11, 19)}\n`;
  md += `**RUN_ID：** ${RUN_ID}\n\n`;
  md += `---\n\n## 📊 统计\n\n`;
  md += `| 项目 | 数量 |\n|---|---|\n`;
  md += `| 总条数 | ${stats.total || 0} |\n| 中文 | ${stats.zh || 0} |\n| 英文 | ${stats.en || 0} |\n| 通过预筛 | ${stats.pass || 0} |\n| 深度尝试 | ${stats.deep_attempted || stats.deep_read || 0} |\n| 深度成功 | ${stats.deep_success || stats.deep_read || 0} |\n\n`;
  md += `---\n\n## 🔴 高优先级英文新闻（Trump / 美国政治 / 国际冲突 / 国际局势）\n\n共 ${highPriority.length} 条\n\n`;
  for (const n of highPriority.slice(0, 30)) {
    const tags = [...(n.tags?.cat||[]),...(n.tags?.con||[]),...(n.tags?.emo||[])].filter(Boolean);
    md += `### ${n.platform}: ${n.title||''}\n\n`;
    md += `**Score:** ${((n.sc||n.score||0)*100).toFixed(0)}% | **Tags:** ${tags.join(' / ') || '其他'}\n\n`;
    md += `> **今日原因:** ${n.today_reason || n.reason || '—'}\n\n`;
    var highSummary = pickNewsSummary(n, 300);
    if (highSummary && highSummary !== '—') md += `> 摘要: ${highSummary}\n\n`;
    md += `---\n\n`;
  }

  md += `## 📱 中文热榜\n\n`;
  for (const n of zhItems.slice(0, 30)) {
    const tags = [...(n.tags?.cat||[]),...(n.tags?.con||[]),...(n.tags?.emo||[])].filter(Boolean);
    md += `### ${n.platform}: ${n.title||''}\n\n`;
    md += `**Score:** ${((n.sc||n.score||0)*100).toFixed(0)}% | **Tags:** ${tags.join(' / ') || '其他'}\n\n`;
    md += `> **今日原因:** ${n.today_reason || n.reason || '—'}\n\n`;
  }

  fs.writeFileSync(`${RAW_NEWS}/${TODAY}_initial_news.md`, md, 'utf8');
  log('A2', `✅ 初始新闻包已存档：raw_news/${TODAY}_initial_news.{json,md}`);

  // 🚨 第一段推送
  sendFile(`${RAW_NEWS}/${TODAY}_initial_news.md`, `林影研报初始新闻包 ${TODAY} | 共${stats.total||0}条（英${stats.en||0}/中${stats.zh||0}）| 高优先级${highPriority.length}条`);
  var archSummary = `📰 林影研报初始新闻包 (${TODAY})\n\n抓取：${new Date().toISOString().slice(11, 19)} | 总计 ${stats.total||0}条（中文${stats.zh||0}/英文${stats.en||0}）\n高优先级英文：${highPriority.length}条 | 中文热榜：${zhItems.length}条\n完整内容见附件`;
  push(archSummary);
}

// ─── B. 新闻优先级标注 ─────────────────────
async function stepB(extraHints, sourceNewsOverride) {
  log('B', '新闻优先级标注...');
  state('B');
  const news = sourceNewsOverride || readJson(NEWS_JSON);
  const W = { TRUMP: 3.0, US_POLITICS: 2.5, EAST_ASIA: 2.4, INT_CONFLICT: 2.5, SANCTIONS: 2.0, DIPLOMATIC: 1.5, NORMAL: 1.0 };
  const KW = {
    TRUMP: ['trump','donald trump','realDonaldTrump','potus'],
    US_POLITICS: ['president','white house','congress','senate','republican','democrat','u.s.','biden','harris'],
    EAST_ASIA: ['japan','japanese','tokyo','osaka','ishiba','diet','boj','yen','anime','manga','korea','south korea','korean','seoul','busan','yonhap','k-pop','hallyu','chaebol','impeachment'],
    INT_CONFLICT: ['war','military','troop','invasion','attack','ceasefire','nato'],
    SANCTIONS: ['sanction','arrest','regime','nuclear','treaty'],
    DIPLOMATIC: ['ukraine','israel','iran','russia','china','taliban','nato summit','diplomat','tariff','immigration']
  };
  const dynamicKeywords = uniqStrings(((extraHints && extraHints.keywords) || []).map(function(item){
    return compactText(item).toLowerCase();
  }).filter(Boolean));
  if (dynamicKeywords.length) {
    W.REWORK_HINT = 2.7;
    KW.REWORK_HINT = dynamicKeywords;
  }

  const allSource = pickNewsList(news);
  const workflowSource = (news.news && news.news.length ? news.news : allSource);
  const filteredNews = workflowSource.filter(item => !isClimateTopic(item));
  const filteredAll = allSource.filter(item => !isClimateTopic(item));
  const climateExcluded = allSource.filter(item => isClimateTopic(item));
  const annotated = annotatePriorityItems(filteredNews, W, KW);
  const annotatedAll = annotatePriorityItems(filteredAll, W, KW);

  const out = {
    ...news,
    news: annotated,
    all_news: annotatedAll,
    merged_news: annotatedAll,
    climate_excluded: climateExcluded,
    priority_summary: Object.fromEntries(Object.keys(W).map(k => [k, annotated.filter(n=>n.priority===k).length])),
    rework_keyword_hints: dynamicKeywords,
    rework_refresh_meta: extraHints || null
  };
  sp('news_priority', 'annotated.json', out);
  log('B', `✅ Trump ${out.priority_summary.TRUMP} | US政治 ${out.priority_summary.US_POLITICS} | 日韩 ${out.priority_summary.EAST_ASIA || 0} | 国际冲突 ${out.priority_summary.INT_CONFLICT} | 气候排除 ${(out.climate_excluded||[]).length}`);
  if (dynamicKeywords.length) log('B', '🔁 返工关键词加权：' + dynamicKeywords.slice(0, 8).join(' / '));
  return out;
}

// ─── C. 推荐电影 ───────────────────────────
async function stepC(newsData) {
  const library = loadMovieLibrarySummaries();
  log('C', '推荐电影...');
  state('C');
  const pool = newsData.news || [];
  const focusAnalysisBlock = buildFocusAnalysisPromptBlock(newsData);
  const exclusions = loadExclusions();
  const excludedNames = exclusions.map(function(x){ return x.cn || x.en || x.code; }).filter(Boolean);
  const reusableLibrary = library.filter(function(item){
    return item.library_ready &&
      item.movie_title_en &&
      isEnglishLanguageMovie(item) &&
      !isExcludedMovie(item, exclusions) &&
      !hasSuspiciousChineseTitle(item) &&
      !hasSuspiciousEnglishTitle(item) &&
      !isSuspiciousGeneratedTitle(item);
  });
  const newsBlock = pool.filter(n=>n.priorityScore>=1.0).slice(0,30).map((n,i)=>`[${i+1}][${n.priority||'OTHER'}][${n.platform||'unknown'}] ${n.title}
Score:${((n.sc||n.score||0)*100).toFixed(0)}% 原因:${n.reason||n.today_reason||'无'}
标签:${[...(n.tags?.cat||[]),...(n.tags?.con||[])].join('|')||'其他'}
摘要:${pickNewsSummary(n, 220)}`).join('\n\n');
  const libraryBlock = reusableLibrary.slice(0, 32).map(function(item, idx){
    return '[' + (idx + 1) + '][' + item.code + '] 《' + (item.movie_title_cn || item.movie_title_en || item.code) + '》(' + (item.movie_title_en || '—') + '，' + (item.year || '—') + ')\n'
      + '锚点: ' + formatAnchorList(item.anchor_points, 6) + '\n'
      + '地理原型: ' + (truncateText(item.geographic_prototype || item.base_knowledge, 110) || '—') + '\n'
      + '制度机制: ' + (truncateText([item.power_structure, item.social_mechanism].filter(Boolean).join(' | '), 110) || '—') + '\n'
      + '角度储备: ' + (item.possible_angles.slice(0, 2).join('；') || '—');
  }).join('\n\n');

  sp('movie_recommend', 'library_index.json', reusableLibrary.map(function(item){
    return {
      code: item.code,
      movie_title_cn: item.movie_title_cn,
      movie_title_en: item.movie_title_en,
      year: item.year,
      quality_score: item.quality_score,
      anchor_points: item.anchor_points,
      geographic_prototype: truncateText(item.geographic_prototype, 180),
      social_mechanism: truncateText(item.social_mechanism, 180),
      possible_angles: item.possible_angles.slice(0, 3)
    };
  }));

  const anchorPrompt = `你是林影频道的“新闻→本地电影库优先匹配器”。
这一步禁止从零开始乱找片，必须先用本地已存的深研电影库做匹配，再判断是否需要扩散到库外新片。

${focusAnalysisBlock}【当天新闻】
${newsBlock}

【本地已存深研电影库】
${libraryBlock || '当前无可复用的本地深研电影'}

【排除名单】
${excludedNames.length ? excludedNames.join(' / ') : '无'}

【硬规则】
0. 只允许英文电影（English-language films）；非英语电影一律不要进入 local_matches 或 external_pool
1. 先扫描本地电影库，优先选择已经有完整深研档案的电影
2. A/B 档必须引用本地档案里的具体锚点，优先：地名、城市、机构、建筑、历史事件、现实原型、人名
3. 只有当本地库明显覆盖不足时，才允许给 external_pool 补 0-6 部库外电影
4. 没有具体微观锚点、只有空泛宏观机制的电影，最多进 C 档，不得进 A
5. 若事件中存在鲜明人物弧光、精神状态、信念危机、复仇/恢复/继任焦虑，优先选择能在角色弧光和精神层面形成更深同构的电影
6. 当本地电影与库外电影强度接近时，优先本地库；本地库与本地库之间接近时，优先锚点更具体、可直接复用既有深研的
7. 允许动画 + 真人，但在强度接近时，优先保留动画
8. 严禁 markdown，严禁解释文字，只输出 JSON

【输出格式】
{
  "local_matches": [
    {
      "rank":1,
      "code":"movie_code",
      "movie_title_cn":"中文名",
      "movie_title_en":"English Title",
      "year":2006,
      "studio":"公司或空字符串",
      "candidate_bucket":"A|B|C",
      "matched_news":"对应新闻标题",
      "news_priority":"TRUMP|US_POLITICS|INT_CONFLICT|SANCTIONS|DIPLOMATIC|EAST_ASIA|NORMAL",
      "match_score":0.88,
      "match_dimensions":["地名原型","制度机制"],
      "local_anchor_evidence":["首尔-龙山国防部","国会議事堂","1979双十二政变"],
      "reuse_action":"reuse|refresh",
      "reason":"为什么这部本地电影今天能直接复用",
      "micro_hook":"一句具体微观连接点"
    }
  ],
  "coverage_gaps":["本地库暂时覆盖不足的新闻机制"],
  "external_pool": [
    {"movie_title_cn":"中文名","movie_title_en":"English Title","year":2006,"studio":"公司或空字符串","candidate_bucket":"B|C","anchor":"对应缺口","anchor_level":"macro|micro|hybrid","why":"为什么需要库外补位","micro_hook":"一个具体的微观关联点","freshness":"HIGH|MEDIUM|LOW","animation_priority":"HIGH|MEDIUM|LOW"}
  ]
}`;

  const raw = await agent(anchorPrompt, 'C-library-first', 5500);
  sp('movie_recommend', 'raw.json', raw);
  const parsed = parseJSON(raw) || {};
  let localMatches = Array.isArray(parsed.local_matches) ? parsed.local_matches : [];
  const coverageGaps = Array.isArray(parsed.coverage_gaps) ? parsed.coverage_gaps : [];
  let externalPool = Array.isArray(parsed.external_pool) ? parsed.external_pool : [];
  if (!externalPool.length && Array.isArray(parsed.daily_pool)) externalPool = parsed.daily_pool;

  if (!localMatches.length) {
    if (newsData && newsData.focus_mode) {
      localMatches = buildFocusModeFallbackLocalMatches(newsData, reusableLibrary);
      if (localMatches.length) log('C', '⚠️ 聚焦新闻模式触发库内规则回退，补出 ' + localMatches.length + ' 部候选');
    } else {
      localMatches = buildAutoModeFallbackLocalMatches(newsData, reusableLibrary);
      if (localMatches.length) log('C', '⚠️ 普通新闻模式触发库内规则回退，补出 ' + localMatches.length + ' 部候选');
    }
  }

  sp('movie_recommend', 'library_matches.json', {
    local_matches: localMatches,
    coverage_gaps: coverageGaps,
    external_pool: externalPool
  });

  let anchors = localMatches.slice(0, 6).map(function(match){
    return {
      anchor: match.matched_news || match.reason || '库内匹配',
      level: Array.isArray(match.match_dimensions) && match.match_dimensions.join('|').match(/地名|机构|原型|人名/) ? 'hybrid' : 'macro',
      keywords: uniqStrings(normalizeListField(match.local_anchor_evidence)).slice(0, 4),
      evidence_hint: match.micro_hook || match.reason || ''
    };
  });
  anchors = anchors.concat(coverageGaps.slice(0, 4).map(function(gap){
    return { anchor: gap, level: 'macro', keywords: [], evidence_hint: '本地库覆盖不足，需库外补位' };
  }));

  const poolMap = new Map();
  const findLibraryRecord = function(match) {
    const code = match.code || match.library_code || movieCode(match.movie_title_en || '');
    const byCode = reusableLibrary.find(function(item){ return item.code === code; });
    if (byCode) return byCode;
    const normalized = normalizeTitle(match.movie_title_en || '');
    return reusableLibrary.find(function(item){ return normalizeTitle(item.movie_title_en) === normalized; }) || null;
  };

  for (const m of localMatches) {
    const record = findLibraryRecord(m);
    if (!record) continue;
    const bucket = String(m.candidate_bucket || m.tier || 'B').toUpperCase();
    const anchorEvidence = uniqStrings(normalizeListField(m.local_anchor_evidence).concat(record.anchor_points || [])).slice(0, 8);
    const score = Math.min(0.99, normalizeScore(m.match_score, bucket === 'A' ? 0.88 : (bucket === 'B' ? 0.79 : 0.68)) + Math.min(0.06, anchorEvidence.length * 0.01));
    const candidate = {
      movie_title_cn: m.movie_title_cn || record.movie_title_cn || '',
      movie_title_en: m.movie_title_en || record.movie_title_en || '',
      year: m.year || record.year || 2016,
      studio: m.studio || record.studio || '',
      match_logic: truncateText(m.micro_hook || m.reason || anchorEvidence.join(' / ') || record.summary || 'library-first', 18),
      match_dimensions: Array.isArray(m.match_dimensions) && m.match_dimensions.length ? m.match_dimensions.slice(0, 2) : ['库内复用', '原型锚点'],
      match_score: score,
      source_news: m.matched_news || 'movie-library',
      source_priority: m.news_priority || 'MOVIE_LIBRARY',
      candidate_tier: bucket,
      candidate_source: 'movie_library',
      local_anchor_evidence: anchorEvidence,
      library_code: record.code,
      reuse_action: m.reuse_action || 'reuse'
    };
    const key = candidate.movie_title_en;
    if (!poolMap.has(key) || poolMap.get(key).match_score < candidate.match_score) poolMap.set(key, candidate);
  }

  let dailyPool = validateDailyPool(externalPool, library, exclusions);

  if (!dailyPool.length) {
    // 宽松回退：从自然语言里抓片名，但不再依赖固定“常驻池”，只用较宽候选词表做一次轻提取
    const rules = loadMovieRules();
    const titleHints = (rules && rules.fallback_title_hints) || [];
    for (const hint of titleHints) {
      const en = hint.movie_title_en || hint.en || '';
      const cn = hint.movie_title_cn || hint.cn || '';
      const year = hint.year || 2016;
      if (!en && !cn) continue;
      const hit = raw.toLowerCase().includes(en.toLowerCase()) || (cn && raw.includes(cn));
      if (hit) dailyPool.push({ movie_title_cn: cn || en, movie_title_en: en, year: year, studio: '', anchor: 'fallback', why: 'raw-text-fallback', freshness: 'LOW', animation_priority: 'HIGH' });
    }
    dailyPool = validateDailyPool(dailyPool, library, exclusions);
  }

  for (const m of dailyPool) {
    if (!m || !m.movie_title_en) continue;
    if (isExcludedMovie(m, exclusions)) continue;
    if (hasSuspiciousChineseTitle(m) || hasSuspiciousEnglishTitle(m)) continue;
    const baseScore = m.freshness === 'HIGH' ? 0.72 : (m.freshness === 'MEDIUM' ? 0.64 : 0.52);
    const animBonus = m.animation_priority === 'HIGH' ? 0.08 : (m.animation_priority === 'MEDIUM' ? 0.03 : 0);
    const tierBonus = m.tier === 'A' ? 0.16 : (m.tier === 'B' ? 0.08 : 0);
    const microBonus = m.micro_hook ? 0.08 : -0.04;
    const score = Math.min(0.99, baseScore + animBonus + tierBonus + microBonus);
    if (!poolMap.has(m.movie_title_en)) {
      poolMap.set(m.movie_title_en, {
        movie_title_cn: m.movie_title_cn || '',
        movie_title_en: m.movie_title_en,
        year: m.year || 2016,
        studio: m.studio || '',
        match_logic: String(m.micro_hook || m.why || m.anchor || 'daily-pool').slice(0, 18),
        match_dimensions: [String(m.anchor_level || 'macro').slice(0, 12), String(m.anchor || 'daily-pool').slice(0, 12)],
        match_score: score,
        source_news: 'daily-pool',
        source_priority: 'DAILY_POOL',
        candidate_tier: m.candidate_bucket || m.tier || 'C',
        candidate_source: 'external_pool',
        local_anchor_evidence: []
      });
    }
  }

  let candidates = Array.from(poolMap.values()).sort((a,b) => (b.match_score||0)-(a.match_score||0)).slice(0, MOVIE_POOL_TARGET);
  sp('movie_recommend', 'anchors.json', anchors);
  sp('movie_recommend', 'daily_pool.json', {
    local_matches: localMatches,
    external_pool: dailyPool,
    coverage_gaps: coverageGaps
  });
  sp('movie_candidates', 'pool.json', candidates);
  log('C', `✅ 候选池：${candidates.length}部`);
  return candidates;
}

// ─── D. 选深研对象 ────────────────────────
async function stepD(candidates, newsData) {
  log('D', '选深研对象...');
  state('D');

  candidates = (candidates || []).filter(isCandidateResearchable).filter(function(m){ return !hasSuspiciousChineseTitle(m) && !hasSuspiciousEnglishTitle(m); });
  const candidateByTitle = new Map(candidates.map(function(c){ return [normalizeTitle(c.movie_title_en), c]; }));
  const focusAnalysisBlock = buildFocusAnalysisPromptBlock(newsData);
  const prompt = `你是林影频道总编辑。你的任务不是过早只留2-3部，而是输出“更广但充分”的第一轮候选分层。

${focusAnalysisBlock}【选择标准】
0. 只允许英文电影（English-language films），非英语电影直接淘汰
1. 与高优先级新闻（Trump/美国政治/国际冲突）匹配度
2. 是否有潜力吸附更多相关新闻
3. 是否能长出多个不同角度，尤其是人物精神状态、角色弧光、价值冲突层面的切口
4. 是否已经具备最小充分性：至少有宏观依据 + 一个初始微观锚点
5. 若候选来自本地已存深研电影库，且已有明确地名/机构/历史原型锚点，在强度接近时优先保留，不要退回纯临时猜片

【分层规则】
- A档：强候选，宏观+微观都较强，且最好已经具备具体地名/机构/历史原型锚点，可直接进入主深研
- B档：可研究候选，宏观成立且已有初始微观锚点，值得进入下一轮
- C档：观察候选，方向有意思但证据较弱，先保留不进主深研

【候选池（按匹配度排序）】
${candidates.slice(0,15).map((c,i)=>`${i+1}. 《${c.movie_title_cn}》（${c.movie_title_en}，${c.year||2016}）
   来自: ${c.source_news?.slice(0,50)} [${c.source_priority}]
   匹配分: ${((c.match_score||0)*100).toFixed(0)}%  维度:${(c.match_dimensions||[]).join('、')}  tier:${c.candidate_tier||'C'}
   来源类型: ${c.candidate_source||'external'} | 本地锚点: ${(c.local_anchor_evidence||[]).slice(0,3).join(' / ') || '—'}`).join('\n\n')}

【输出要求】
1. A+B 总量尽量控制在 5-8 部，不要过窄
2. A 档最多 3 部
3. B 档 2-5 部
4. C 档可留 2-4 部观察名单
5. 如果当天强候选不足，也要尽量给出 B 档，而不是直接塌成 0

【输出格式】（只JSON）
{
  "selected": [
    {"rank":1,"movie_title_cn":"中文","movie_title_en":"EN","year":年份,"studio":"公司",
     "candidate_bucket":"A|B|C","source_news":"来自新闻","match_dimensions":["维度"],"match_score":0.85,
     "depth_potential":"研究潜力说明","confidence":"HIGH|MEDIUM|LOW"}
  ],
  "not_selected":[{"movie_title_en":"EN","reason":"未选原因"}]
}`;

  const raw = await agent(prompt, 'D-select', 4000);
  sp('movie_candidates', 'select_raw.json', raw);
  const parsed = parseJSON(raw);
  const rankedCandidates = ensureAnimationSeat(sortCandidatesWithPreferences(candidates));
  const fallbackTarget = Math.min(6, rankedCandidates.length);
  const minSelected = Math.min(5, rankedCandidates.length);

  let selected;
  if (parsed?.selected?.length) {
    const selectedKeys = new Set();
    const rejected = [];
    selected = parsed.selected.slice(0, 8).filter(isCandidateResearchable).filter(function(m){ return !hasSuspiciousChineseTitle(m) && !hasSuspiciousEnglishTitle(m); }).map(function(m){
      var fallback = candidateByTitle.get(normalizeTitle(m.movie_title_en));
      if (!fallback) {
        rejected.push(String((m && m.movie_title_en) || (m && m.movie_title_cn) || 'UNKNOWN'));
        return null;
      }
      return normalizeSelectedCandidate(m, 0, fallback);
    }).filter(Boolean).filter(function(m){
      var key = normalizeTitle(m.movie_title_en);
      if (!key || selectedKeys.has(key)) return false;
      selectedKeys.add(key);
      return true;
    });

    if (rejected.length) log('D', `⚠️ 模型输出池外电影，已忽略：${rejected.join(' / ')}`);

    if (selected.length < minSelected) {
      log('D', `⚠️ 模型有效选片仅 ${selected.length} 部，使用候选池补齐到 ${fallbackTarget} 部`);
      rankedCandidates.forEach(function(c){
        if (selected.length >= fallbackTarget) return;
        var key = normalizeTitle(c.movie_title_en);
        if (!key || selectedKeys.has(key)) return;
        selectedKeys.add(key);
        selected.push(normalizeSelectedCandidate({
          movie_title_cn: c.movie_title_cn,
          movie_title_en: c.movie_title_en,
          year: c.year || 2016,
          studio: c.studio || '',
          candidate_bucket: selected.length < MOVIE_DEEP ? 'A' : 'B',
          source_news: c.source_news,
          source_priority: c.source_priority,
          candidate_source: c.candidate_source,
          library_code: c.library_code,
          local_anchor_evidence: c.local_anchor_evidence,
          match_dimensions: c.match_dimensions || [],
          match_score: c.match_score || 0.7,
          depth_potential: c.match_logic || '',
          confidence: 'MEDIUM'
        }, 0, c));
      });
    }
  } else {
    selected = rankedCandidates.slice(0, fallbackTarget).map((c,i)=>normalizeSelectedCandidate({movie_title_cn:c.movie_title_cn, movie_title_en:c.movie_title_en, year:c.year||2016, studio:c.studio||'', candidate_bucket: i < MOVIE_DEEP ? 'A' : 'B', source_news:c.source_news, source_priority:c.source_priority, candidate_source:c.candidate_source, library_code:c.library_code, local_anchor_evidence:c.local_anchor_evidence, match_dimensions:c.match_dimensions||[], match_score:c.match_score||0.7, depth_potential:c.match_logic||'', confidence:'MEDIUM'}, i+1, c));
  }
  selected = selected.filter(isCandidateResearchable).filter(function(m){ return !hasSuspiciousChineseTitle(m) && !hasSuspiciousEnglishTitle(m); });
  selected = selected.map(function(m, i){
    return Object.assign({}, m, {
      rank: i + 1,
      candidate_bucket: String(m.candidate_bucket || (i < MOVIE_DEEP ? 'A' : 'B')).toUpperCase()
    });
  });

  sp('movie_candidates', 'selected.json', selected);
  log('D', `✅ 深研对象：${selected.map(m=>m.movie_title_cn).join(' / ')}`);
  return selected;
}

function htmlDecode(s) {
  return String(s || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function cleanSummary(s, maxLen) {
  var t = htmlDecode(s).replace(/\s+/g, ' ').trim();
  t = t.replace(/^(Accessibility links|Skip to main content|Skip to navigation|Keyboard shortcuts for audio player|Print subscriptions|Search jobs|Sign in|LISTEN LIVE|PLAYLIST)/gi, '').trim();
  if (t.length > maxLen) t = t.slice(0, maxLen) + '...';
  return t || '—';
}

function pickNewsList(newsData) {
  var candidates = [
    newsData && newsData.merged_news,
    newsData && newsData.all_news,
    newsData && newsData.news
  ];
  for (var i = 0; i < candidates.length; i += 1) {
    if (Array.isArray(candidates[i]) && candidates[i].length) return candidates[i];
  }
  for (var j = 0; j < candidates.length; j += 1) {
    if (Array.isArray(candidates[j])) return candidates[j];
  }
  return [];
}

function hasAnnotatedNewsPriority(newsData) {
  return pickNewsList(newsData).some(function(item){
    return item && typeof item.priorityScore === 'number' && compactText(item.priority || '');
  });
}

function pickNewsSummary(item, maxLen) {
  return cleanSummary((item && (item.summary_zh || (item.deep && item.deep.sum) || item.desc)) || '', maxLen || 180);
}

function annotatePriorityItems(items, weights, keywords) {
  var annotated = (items || []).map(function(item) {
    var text = [
      item.title || '',
      item.desc || '',
      item.summary_zh || '',
      (item.deep && item.deep.sum) || '',
      item.reason || '',
      item.today_reason || ''
    ].join(' ').toLowerCase();
    var priority = 'NORMAL';
    var weight = 1.0;
    var matched = [];
    for (var pair of Object.entries(keywords)) {
      var cat = pair[0];
      var kws = pair[1];
      for (var kw of kws) {
        if (text.includes(kw)) {
          matched.push(kw);
          if (weights[cat] > weight) {
            priority = cat;
            weight = weights[cat];
          }
        }
      }
    }
    return Object.assign({}, item, {
      priority: priority,
      priorityScore: weight,
      matchedHighKws: [...new Set(matched)].slice(0, 5)
    });
  });
  annotated.sort(function(a, b) {
    return (b.priorityScore - a.priorityScore) || ((b.sc || b.score || 0) - (a.sc || a.score || 0));
  });
  return annotated;
}

function buildNewsSummaryArtifact(newsData) {
  const out = `${RAW_NEWS}/${TODAY}_summary_for_lonei.md`;
  const items = pickNewsList(newsData).slice().sort(function(a, b){
    return ((b.priorityScore || 0) - (a.priorityScore || 0)) || ((b.sc || b.score || 0) - (a.sc || a.score || 0)) || ((a.rank || 999) - (b.rank || 999));
  });
  const topAll = items.slice(0, 10);
  const zhOnly = items.filter(function(n){ return String(n.lang || '').toLowerCase().indexOf('zh') >= 0; }).slice(0, 5);

  let md = `# 林影研报 · 完整新闻摘要

日期：${TODAY}

`;
  md += `总条数：${items.length} (抓取总量:${newsData.stats && newsData.stats.total || items.length})
`;
  md += `总榜展示：10条
`;
  md += `中文互联网补充：${zhOnly.length}条

`;
  md += `## 总榜前10

`;
  topAll.forEach(function(n, i){
    var title = htmlDecode(n.title_zh || n.title || 'Untitled');
    var reason = htmlDecode(n.reason || n.today_reason || '—');
    var summary = pickNewsSummary(n, 180);
    md += `### ${i+1}. ${title}

`;
    md += `- 平台：${n.platform || '—'}
`;
    md += `- 语言：${n.lang || '—'}
`;
    md += `- Score：${((n.sc || 0) * 100).toFixed(0)}%
`;
    md += `- 选择理由：${reason}
`;
    md += `- 中文摘要：${summary}
`;
    md += `- 链接：${n.url || '—'}

`;
  });
  md += `## 中文互联网补充 5 条

`;
  zhOnly.forEach(function(n, i){
    var title = htmlDecode(n.title_zh || n.title || 'Untitled');
    var summary = pickNewsSummary(n, 160);
    md += `### ${i+1}. ${title}

`;
    md += `- 平台：${n.platform || '—'}
`;
    md += `- Score：${((n.sc || 0) * 100).toFixed(0)}%
`;
    md += `- 中文摘要：${summary}
`;
    md += `- 链接：${n.url || '—'}

`;
  });
  fs.writeFileSync(out, md, 'utf8');
  return out;
}

function hashString(value) {
  var text = String(value || '');
  var hash = 0;
  for (var i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash) + text.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function focusNewsSlug(query) {
  var normalized = normalizeNewsLookupKey(query).slice(0, 40);
  return normalized || ('focus_' + hashString(query));
}

function splitFocusPhraseFragments(text) {
  var raw = compactText(text);
  if (!raw) return [];
  var fragments = [];
  var actionTerms = ['封锁', '封海', '封航', '护航', '监督', '停火', '会谈', '谈判', '和谈', '战争', '冲突', '袭击', '空袭', '打击', '协议', '制裁', '危机', '谈崩', '破裂', '关闭', '恢复', '重启', '威胁', '博弈', '斩首', '暗杀', '遇刺', '定点清除', '夺权', '接班', '报复'];
  actionTerms.forEach(function(term){
    if (raw.indexOf(term) === -1) return;
    raw.split(term).forEach(function(part){
      var clean = compactText(part);
      if (clean && clean.length >= 2 && clean.length <= 18) fragments.push(clean);
    });
  });
  var entityMatches = raw.match(/[\u4e00-\u9fffA-Za-z0-9·]{2,18}(?:海峡|海湾|大巴扎|议会|国会|白宫|机场|边境|总统|总理|首相|政府|军|军方|海军|空军|陆军|司令部|外交部|国防部|市场|炼油厂|油轮|港口|协议|谈判|会谈|停火|制裁|政变|危机|战争|冲突|走廊|基地|空域|领空|水道|海域)/g) || [];
  fragments = fragments.concat(entityMatches);
  return uniqStrings(fragments.map(compactText).filter(Boolean));
}

function extractFocusKeywordTokens(text) {
  var raw = String(text || '');
  var base = raw
    .replace(/[-_/]+/g, ' ')
    .split(/\s+/)
    .concat(splitFocusPhraseFragments(raw))
    .map(compactText)
    .filter(function(token){
      return token
        && token.length >= 2
        && !/^(the|and|for|with|from|into|over|after|before|around|this|that|these|those|news|story|report|how|why|what|when|where|who|can|will|would|should|could|is|are|was|were|be|been|being|a|an|of|to|in|on|at|lead|live|latest|more|peace|war|talk|talks|attack|attacks|conflict|deal|agreement|truce)$/i.test(token);
    });
  return uniqStrings(base);
}

function buildFocusAnchorKeywords(focusQuery) {
  var rawQuery = compactText(normalizeFocusNewsText(focusQuery));
  var strippedQuery = compactText(rawQuery
    .replace(/(?:进行研报流|做研报流|跑研报流|研报流|新闻|事件|话题|问题)$/g, '')
    .replace(/(?:\d{1,2}|[一二三四五六七八九十百两〇零]+)周年(?:纪念)?/g, '')
    .replace(/(?:周年纪念|周年|纪念|后续|最新|今日|今天)$/g, '')
  );
  var subjectQuery = compactText(strippedQuery.replace(/(?:事故|事件|危机|问题|风波|冲突|战争|会谈|谈判|袭击|爆炸|枪击|罢工|抗议)$/g, ''));
  var phraseMatches = rawQuery.match(/[\u4e00-\u9fffA-Za-z0-9·]{2,18}(?:沉船|事故|空难|海难|枪击|爆炸|火灾|洪灾|地震|封锁|制裁|停火|冲突|战争|政变|会谈|谈判|危机|罢工|抗议|纪念)/g) || [];
  return uniqStrings(
    [rawQuery, strippedQuery, subjectQuery]
      .concat(extractAnchorFragments(rawQuery, 8))
      .concat(extractFocusKeywordTokens(rawQuery))
      .concat(phraseMatches)
      .map(compactText)
      .filter(function(token){
        return token
          && token.length >= 3
          && !/^(ceasefire|war|peace|talks?|attack|conflict|deal|agreement|truce|停火|战争|和谈|冲突|袭击|协议)$/.test(String(token).toLowerCase());
      })
  ).sort(function(a, b){
    return b.length - a.length;
  }).slice(0, 3);
}

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function httpGetText(url, timeoutMs) {
  return new Promise(function(resolve, reject){
    var lib = /^https:/i.test(url) ? https : http;
    var req = lib.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8'
      }
    }, function(res){
      var chunks = [];
      res.on('data', function(chunk){ chunks.push(chunk); });
      res.on('end', function(){
        resolve({
          statusCode: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || FOCUS_NEWS_SEARCH_TIMEOUT_MS, function(){
      req.destroy(new Error('timeout'));
    });
  });
}

function stripCdata(text) {
  return String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function extractXmlTag(block, tagName) {
  var match = new RegExp('<' + tagName + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tagName + '>', 'i').exec(String(block || ''));
  return match ? match[1] : '';
}

function cleanRssText(value, maxLen) {
  return cleanSummary(stripCdata(value), maxLen || 220);
}

function cleanRssHtmlText(value, maxLen) {
  var decoded = htmlDecode(stripCdata(value));
  return cleanSummary(decoded.replace(/<[^>]+>/g, ' '), maxLen || 260);
}

function buildFocusEnglishHint(focusQuery) {
  var raw = normalizeFocusNewsText(focusQuery);
  var translated = raw;
  var changed = false;
  FOCUS_NEWS_EN_HINT_RULES.forEach(function(rule){
    if (!rule[0].test(translated)) return;
    translated = translated.replace(rule[0], rule[1]);
    changed = true;
  });
  translated = translated
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(?=[\u4e00-\u9fff])/g, '$1 ')
    .replace(/([\u4e00-\u9fff])(?=[A-Za-z])/g, '$1 ');
  translated = compactText(translated.replace(/(?:新闻|事件|问题|话题)$/g, '').replace(/\s+/g, ' '));
  return changed ? translated : '';
}

function isUsefulFocusKeyword(text) {
  var raw = compactText(text)
    .replace(/^[("'“”`]+/, '')
    .replace(/[)"'“”`:,，。；;]+$/, '');
  if (!raw || raw.length < 2 || raw.length > 40) return false;
  var lower = raw.toLowerCase();
  if (/^(新闻|报道|今天|今日|进行研报流|围绕|这个新闻|事件|相关|衍生|最新|聚焦|focus|update|story|report)$/i.test(raw)) return false;
  if (/^(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(lower)) return false;
  if (/^(reuters|yonhap|bloomberg|bbc|cnn|dw|dw\.com|voa|xinhua|thepaper\.cn|yahoo finance|wall street journal|the economist)$/i.test(lower)) return false;
  if (/^\(?\d{1,4}\)?$/.test(raw)) return false;
  if (/^[A-Z]\.?$/.test(raw)) return false;
  if (/^[A-Z]{1,3}:?$/.test(raw) && !/^(US|UAE|UK|EU|UN|NATO|IRGC|IDF)$/i.test(raw)) return false;
  if (/^[^\u4e00-\u9fffA-Za-z0-9]+$/.test(raw)) return false;
  return true;
}

function isFocusEntityFragment(text) {
  var raw = compactText(text);
  if (!isUsefulFocusKeyword(raw)) return false;
  if (/^(President|Prime Minister|Navy|Army|Military|Officials|Government|State|United State|Strait|Gulf)$/i.test(raw)) return false;
  if (raw.length > 8 && /(说|称|表示|宣布|强调|指出|无法|进入|开放|拦截|封锁|开始|试图|离开|进入|确保|采取行动|加剧|此举|这条|全球|重要能源通道|begin|trying|claims?|says?|announc|effective immediately|will have|will begin|trying to|open fairly soon|looms over|fairly soon|enter or leave)/i.test(raw)) return false;
  return true;
}

function collectRegexMatches(text, regex, limit) {
  var source = String(text || '');
  var flags = regex.flags.indexOf('g') >= 0 ? regex.flags : (regex.flags + 'g');
  var pattern = new RegExp(regex.source, flags);
  var matches = [];
  var seen = new Set();
  var match;
  while ((match = pattern.exec(source)) && matches.length < (limit || 8)) {
    var value = compactText(match[1] || match[0] || '');
    if (!value || seen.has(value)) continue;
    seen.add(value);
    matches.push(value);
  }
  return matches;
}

function normalizeFocusInsightList(value, limit, maxLen) {
  var rawList = Array.isArray(value) ? value : normalizeListField(value);
  return uniqStrings(rawList.map(function(item){
    var text = compactText(typeof item === 'string' ? item : flattenText(item))
      .replace(/^[\-•\d\.\)\(、:：\s]+/, '')
      .replace(/^[Qq]\d+\s*[:：]\s*/, '')
      .replace(/^["“”'`]+|["“”'`]+$/g, '');
    if (maxLen && text.length > maxLen) text = compactText(text.slice(0, maxLen));
    return text;
  }).filter(function(text){
    return text && !/^(无|暂无|none|null|n\/a)$/i.test(text);
  })).slice(0, limit || 6);
}

function normalizeFocusSearchQueries(value, limit) {
  var rawList = Array.isArray(value) ? value : normalizeListField(value);
  return uniqStrings(rawList.map(function(item){
    return compactText(typeof item === 'string' ? item : flattenText(item))
      .replace(/[?？]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^["“”'`]+|["“”'`]+$/g, '');
  }).map(function(text){
    return text.length > 72 ? compactText(text.slice(0, 72)) : text;
  }).filter(function(text){
    return text && text.length >= 4 && !isGenericFocusNewsCandidate(text);
  })).slice(0, limit || FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT);
}

function buildFocusSearchQueries(focusQuery, extraQueries, options) {
  options = options || {};
  var raw = normalizeFocusNewsText(focusQuery);
  var stripped = compactText(raw.replace(/(?:新闻|事件|问题|话题)$/g, ''));
  var anchorKeywords = buildFocusAnchorKeywords(raw);
  var fragments = splitFocusPhraseFragments(raw).slice(0, 3);
  var englishHint = buildFocusEnglishHint(raw);
  var baseQueries = [
    raw,
    stripped,
    anchorKeywords.length >= 2 ? anchorKeywords.join(' ') : '',
    fragments.length >= 2 ? fragments.join(' ') : '',
    englishHint
  ].map(compactText).filter(Boolean);
  var merged = (options.includeDefaultQueries === false ? [] : baseQueries)
    .concat(normalizeFocusSearchQueries(extraQueries || [], options.queryLimit || FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT));
  return uniqStrings(merged.map(compactText).filter(Boolean)).slice(0, options.queryLimit || FOCUS_NEWS_SEARCH_QUERY_LIMIT);
}

function buildFocusGoogleNewsUrl(query, locale) {
  var scopedQuery = compactText(query + ' when:' + FOCUS_NEWS_LOOKBACK_DAYS + 'd');
  return 'https://news.google.com/rss/search?q=' + encodeURIComponent(scopedQuery)
    + '&hl=' + encodeURIComponent(locale.hl)
    + '&gl=' + encodeURIComponent(locale.gl)
    + '&ceid=' + encodeURIComponent(locale.ceid);
}

function buildFocusBingNewsUrl(query) {
  return 'https://www.bing.com/news/search?q=' + encodeURIComponent(compactText(query)) + '&format=rss';
}

function safeDecodeFocusUrl(rawUrl) {
  try {
    return decodeURIComponent(String(rawUrl || ''));
  } catch (e) {
    return String(rawUrl || '');
  }
}

function extractFocusPublisherHint(title) {
  var cleanTitle = compactText(title || '');
  if (cleanTitle.indexOf(' - ') === -1) return '';
  return compactText(cleanTitle.split(' - ').slice(-1)[0]);
}

function isExcludedFocusSearchRow(item) {
  var rawUrl = String(item && item.url || '');
  var decodedUrl = safeDecodeFocusUrl(rawUrl).toLowerCase();
  var source = compactText(item && item.source || '').toLowerCase();
  var platform = compactText(item && item.platform || '').toLowerCase();
  var publisherHint = extractFocusPublisherHint(item && item.title || '').toLowerCase();
  return /(^|[\s.])bloomberg($|[\s.])/.test(source)
    || /(^|[\s.])bloomberg($|[\s.])/.test(publisherHint)
    || /bloomberg\.com/.test(decodedUrl)
    || platform === 'bloomberg';
}

function parseFocusSearchRss(xml, meta) {
  var items = String(xml || '').match(/<item\b[\s\S]*?<\/item>/gi) || [];
  return items.map(function(block, idx){
    var title = cleanRssText(extractXmlTag(block, 'title'), 220);
    if (!title) return null;
    var link = htmlDecode(cleanRssText(extractXmlTag(block, 'link'), 500));
    var desc = cleanRssHtmlText(extractXmlTag(block, 'description'), 260);
    var pub = cleanRssText(extractXmlTag(block, 'pubDate'), 120);
    var source = cleanRssText(extractXmlTag(block, 'source'), 80);
    var engine = compactText(meta && meta.engine || 'google');
    return {
      platform: engine === 'bing' ? 'BingNewsSearch' : 'GoogleNewsSearch',
      source: source || (engine === 'bing' ? 'Bing News' : 'Google News'),
      lang: meta && meta.lang || 'en',
      rank: idx + 1,
      title: title,
      url: link || null,
      desc: desc,
      pub: pub || '',
      src: engine === 'bing' ? 'focus_bing_news' : 'focus_google_news',
      focus_seed: true,
      focus_query_engine: engine,
      focus_query_variant: compactText(meta && meta.query || ''),
      focus_query_locale: compactText(meta && meta.locale || ''),
      focus_query_source: compactText(meta && meta.source || 'seed'),
      summary_zh: /[\u4e00-\u9fff]/.test(desc) ? desc : '',
      reason: compactText('聚焦扩搜：' + compactText(meta && meta.query || 'focus-news')),
      today_reason: compactText('聚焦扩搜：' + compactText(meta && meta.query || 'focus-news'))
    };
  }).filter(function(item){
    return !!item && !isExcludedFocusSearchRow(item);
  });
}

function scoreFocusSeedRow(item, focusQuery, queryText) {
  var text = flattenText([item && item.title, item && item.desc, queryText]);
  var keywords = buildFocusAnchorKeywords(focusQuery).concat(extractFocusKeywordTokens(queryText || '')).slice(0, 8);
  var matched = 0;
  if (focusTextContainsKeyword(text, focusQuery)) matched += 3;
  keywords.forEach(function(keyword){
    if (focusTextContainsKeyword(text, keyword)) matched += 1;
  });
  var base = 0.52 + matched * 0.07 - Math.max(0, Number(item && item.rank || 1) - 1) * 0.03;
  if (/[\u4e00-\u9fff]/.test(String(item && item.title || ''))) base += 0.02;
  return Math.max(0.34, Math.min(0.98, base));
}

async function fetchFocusSearchRows(focusQuery, options) {
  options = options || {};
  var queries = buildFocusSearchQueries(focusQuery, options.extraQueries || [], {
    includeDefaultQueries: options.includeDefaultQueries,
    queryLimit: options.queryLimit || (options.includeDefaultQueries === false ? FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT : FOCUS_NEWS_SEARCH_QUERY_LIMIT)
  });
  if (!queries.length) return { rows: [], queries: [], fetched: 0 };
  var locales = [
    { hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans', lang: 'zh', locale: 'zh-CN' },
    { hl: 'en-US', gl: 'US', ceid: 'US:en', lang: 'en', locale: 'en-US' }
  ];
  var engines = ['google', 'bing'];
  var tasks = [];
  queries.forEach(function(query){
    engines.forEach(function(engine){
      locales.forEach(function(locale){
        if (engine === 'bing' && locale.locale !== 'en-US') return;
        tasks.push((async function(){
          var url = engine === 'bing'
            ? buildFocusBingNewsUrl(query)
            : buildFocusGoogleNewsUrl(query, locale);
          try {
            var response = await httpGetText(url, FOCUS_NEWS_SEARCH_TIMEOUT_MS);
            if (!response || response.statusCode !== 200 || !response.body) return [];
            return parseFocusSearchRss(response.body, {
              engine: engine,
              query: query,
              lang: locale.lang,
              locale: locale.locale,
              source: options.querySource || (options.includeDefaultQueries === false ? 'analysis' : 'seed')
            }).slice(0, FOCUS_NEWS_SEARCH_RESULTS_PER_QUERY)
              .map(function(item){
                var sc = scoreFocusSeedRow(item, focusQuery, query);
                return Object.assign({}, item, {
                  sc: sc,
                  score: sc,
                  matchedHighKws: uniqStrings(buildFocusAnchorKeywords(focusQuery).concat(extractFocusKeywordTokens(query))).slice(0, 6),
                  priority: 'FOCUS_SEARCH',
                  priorityScore: 3.1
                });
              });
          } catch {
            return [];
          }
        })());
      });
    });
  });
  var settled = await Promise.allSettled(tasks);
  var rows = [];
  settled.forEach(function(result){
    if (result.status === 'fulfilled' && Array.isArray(result.value)) rows = rows.concat(result.value);
  });
  return {
    rows: dedupeNewsRows(rows),
    queries: queries,
    fetched: rows.length
  };
}

function mergeFocusSeedNews(baseNewsData, extraRows) {
  var baseRows = extractNewsRowsFromPayload(baseNewsData || {}, TODAY);
  var mergedRows = dedupeNewsRows(baseRows.concat(extraRows || []));
  return Object.assign({}, baseNewsData || {}, {
    date: snapshotHongKongDate(baseNewsData) || TODAY,
    news: mergedRows,
    all_news: mergedRows,
    merged_news: mergedRows,
    stats: Object.assign({}, baseNewsData && baseNewsData.stats || {}, {
      total: mergedRows.length,
      focus_seed_external: Array.isArray(extraRows) ? extraRows.length : 0
    })
  });
}

function selectFocusAnalysisContextRows(focusQuery, newsRows, limit) {
  var anchorKeywords = uniqStrings([focusQuery]
    .concat(buildFocusAnchorKeywords(focusQuery))
    .concat(extractFocusKeywordTokens(buildFocusEnglishHint(focusQuery)))
  ).filter(Boolean).slice(0, 8);
  return dedupeNewsRows(newsRows || []).map(function(item){
    var text = flattenText([item && item.title, item && item.desc, item && item.summary_zh, item && item.deep && item.deep.sum]);
    var title = flattenText(item && item.title);
    var score = focusTextContainsKeyword(text, focusQuery) ? 10 : 0;
    anchorKeywords.forEach(function(keyword){
      if (!focusTextContainsKeyword(text, keyword)) return;
      score += focusTextContainsKeyword(title, keyword) ? 3 : 1;
    });
    if (score > 0 && item && item.focus_seed) score += 2;
    var anchorDate = compactText(item && (item._pub_hk_date || item._fetch_hk_date || item._snapshot_date) || '');
    var dayDiff = anchorDate ? Math.abs(calendarDayDiff(anchorDate, TODAY)) : 99;
    if (dayDiff === 0) score += 3;
    else if (dayDiff <= 2) score += 2;
    else if (dayDiff <= FOCUS_NEWS_LOOKBACK_DAYS) score += 1;
    return { item: item, score: score };
  }).filter(function(entry){
    return entry.score > 0;
  }).sort(function(a, b){
    return b.score - a.score;
  }).slice(0, limit || FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT).map(function(entry){
    return entry.item;
  });
}

function buildFocusAnalysisContextBlock(rows) {
  return (rows || []).slice(0, FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT).map(function(item, idx){
    return '[' + (idx + 1) + '] ' + compactText(item && item.title || 'Untitled')
      + ' | 来源:' + compactText(item && (item.source || item.platform || '—'))
      + ' | 日期:' + compactText(item && (item._pub_hk_date || item._fetch_hk_date || item._snapshot_date || '—'))
      + '\n摘要:' + pickNewsSummary(item, 180);
  }).join('\n\n');
}

function detectFocusEventType(focusQuery) {
  var raw = compactText(focusQuery).toLowerCase();
  if (/(斩首|暗杀|遇刺|定点清除|assassination|targeted killing|decapitation)/i.test(raw)) return 'decapitation';
  if (/(封锁|关闭|封闭|blockade|closure|海峡|航道)/i.test(raw)) return 'blockade';
  if (/(停火|ceasefire|停战|和谈|会谈|谈判|truce|deal)/i.test(raw)) return 'ceasefire';
  if (/(制裁|禁运|sanction|embargo|tariff)/i.test(raw)) return 'sanctions';
  if (/(政变|夺权|接班|succession|coup)/i.test(raw)) return 'power_shift';
  if (/(空袭|袭击|打击|strike|attack|bombing)/i.test(raw)) return 'strike';
  return 'generic';
}

function isFocusMechanismFragment(text) {
  return /^(封锁|blockade|closure|护航|escort|监督|monitoring|停火|ceasefire|会谈|talks?|谈判|和谈|制裁|sanctions?|袭击|strike|attack|bombing|战争|war|冲突|conflict|协议|deal|truce|危机|crisis|夺权|power shift|接班|succession|暗杀|assassination|斩首|decapitation|报复|retaliation|恢复|recovery|油价|oil price|燃油价格)$/i.test(compactText(text));
}

function isFocusPlaceFragment(text) {
  return /(?:海峡|海湾|港口|机场|边境|基地|首都|湾|群岛|通道|港|河谷|港湾|地区|城市|省|州|岛|半岛|走廊|水道|领空|领海|海域|山谷|口岸|Strait|Gulf|Port|Harbor|Bay|Airport|Base|Border|Sea|Channel|Region|Province|State|City|Island|Islands|Peninsula|Corridor|Passage|Waters|Airspace|Territory)$/i.test(compactText(text));
}

function scoreFocusEntityCandidate(candidate, focusQuery, rows) {
  var normalized = compactAnchorLabel(candidate) || compactText(candidate);
  if (!normalized || !isFocusEntityFragment(normalized) || isFocusMechanismFragment(normalized)) return 0;
  var score = focusTextContainsKeyword(focusQuery, normalized) ? 8 : 0;
  (rows || []).forEach(function(item){
    var title = flattenText(item && item.title);
    var body = flattenText([item && item.summary_zh, item && item.desc, item && item.deep && item.deep.sum]);
    if (focusTextContainsKeyword(title, normalized)) score += 4;
    else if (focusTextContainsKeyword(body, normalized)) score += 2;
  });
  if (/[\u4e00-\u9fff]/.test(normalized)) score += 1;
  if (/[A-Z][a-z]+/.test(normalized) || /^[A-Z]{2,}$/.test(normalized)) score += 1;
  if (normalized.length <= 2) score -= 2;
  if (normalized.length >= 18) score -= 1;
  return score;
}

function rankFocusEntityCandidates(candidates, focusQuery, rows, limit) {
  return uniqStrings((candidates || []).map(function(text){
    var normalized = compactAnchorLabel(text) || compactText(text);
    return compactText(normalized);
  }).filter(function(text){
    return text && isFocusEntityFragment(text) && !isFocusMechanismFragment(text);
  })).map(function(candidate){
    return {
      candidate: candidate,
      score: scoreFocusEntityCandidate(candidate, focusQuery, rows)
    };
  }).filter(function(entry){
    return entry.score > 0;
  }).sort(function(a, b){
    return b.score - a.score || b.candidate.length - a.candidate.length;
  }).map(function(entry){
    return entry.candidate;
  }).slice(0, limit || 6);
}

function buildFocusEntityHints(focusQuery, newsRows) {
  var scopedRows = selectFocusAnalysisContextRows(focusQuery, newsRows, FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT);
  var scopedText = flattenText([focusQuery].concat((scopedRows || []).map(function(item){
    return [item && item.title, item && item.summary_zh, item && item.desc];
  })));
  var queryFragments = uniqStrings(buildFocusAnchorKeywords(focusQuery)
    .concat(splitFocusPhraseFragments(focusQuery))
  ).map(function(text){
    return compactAnchorLabel(text) || compactText(text);
  }).filter(function(text){
    return text && isFocusEntityFragment(text) && compactText(text).length <= 18;
  });
  var actors = rankFocusEntityCandidates(
    queryFragments.filter(function(text){
      return !isFocusPlaceFragment(text) && !isFocusMechanismFragment(text);
    }).concat(collectRegexMatches(scopedText, /(?:[\u4e00-\u9fff]{2,18}(?:总统|总理|首相|王储|国王|女王|政府|军|军方|海军|空军|陆军|外交部|国防部|内政部|革命卫队|议会|国会|法院|武装|司令部|委员会|内阁|总统府|情报部门|检察官|部长|官员|联盟|组织|集团|部队|政府军|反对派|民兵|党|议员|首脑|军政府|王室|宫|使馆|大使馆)|(?:White House|Pentagon|State Department|Justice Department|Defense Department|Foreign Ministry|Foreign Office|Parliament|Congress|Senate|Supreme Court|Cabinet|National Security Council|Coast Guard|Revolutionary Guard|Guard Corps|United Nations|European Union|US Navy|U\\.S\\. Navy|US military|U\\.S\\. military|Ministry of [A-Z][A-Za-z-]+(?: [A-Z][A-Za-z-]+){0,3}|(?:President|Prime Minister|King|Queen|Crown Prince) [A-Z][a-z]+(?: [A-Z][a-z]+){0,2}|[A-Z][a-z]+(?: [A-Z][a-z]+){0,2} (?:government|administration|military|army|navy|air force|rebels|guard|coalition|parliament|cabinet|court|ministry|command|forces)))/g, 24)),
    focusQuery,
    scopedRows,
    8
  );
  var places = rankFocusEntityCandidates(
    queryFragments.filter(isFocusPlaceFragment).concat(collectRegexMatches(scopedText, /(?:[\u4e00-\u9fff]{2,18}(?:海峡|海湾|港口|机场|边境|基地|首都|湾|群岛|通道|港|河谷|港湾|地区|城市|省|州|岛|半岛|走廊|水道|领空|领海|海域|山谷|口岸)|(?:Strait of [A-Z][A-Za-z-]+(?: [A-Z][A-Za-z-]+){0,2}|Gulf of [A-Z][A-Za-z-]+(?: [A-Z][A-Za-z-]+){0,2}|[A-Z][a-z]+(?: [A-Z][a-z]+){0,2} (?:Strait|Gulf|Port|Harbor|Bay|Airport|Base|Border|Sea|Channel|Region|Province|State|City|Island|Islands|Peninsula|Corridor|Passage|Waters|Airspace|Territory)))/g, 24)),
    focusQuery,
    scopedRows,
    8
  );
  var fragments = uniqStrings([focusQuery]
    .concat(buildFocusAnchorKeywords(focusQuery))
    .concat(splitFocusPhraseFragments(focusQuery))
    .concat(actors)
    .concat(places)
    .concat((scopedRows || []).reduce(function(list, item){
      return list.concat(extractFocusKeywordTokens(flattenText([item && item.title, item && item.summary_zh, item && item.desc])));
    }, []))
    .map(function(text){
      var anchor = compactAnchorLabel(text);
      if (anchor) return anchor;
      var compact = compactText(text);
      return compact.length <= 18 ? compact : '';
    })
    .filter(function(text){
      return isFocusEntityFragment(text) && compactText(text).length <= 18;
    })
  );
  return {
    actors: uniqStrings(actors),
    places: uniqStrings(places),
    anchors: fragments.slice(0, 12)
  };
}

function buildFallbackFocusAnalysis(focusQuery, newsRows, seedQueries) {
  var eventType = detectFocusEventType(focusQuery);
  var englishHint = buildFocusEnglishHint(focusQuery);
  var hints = buildFocusEntityHints(focusQuery, newsRows);
  var timeline = selectFocusAnalysisContextRows(focusQuery, newsRows, 4).map(function(item){
    return compactText((item && (item._pub_hk_date || item._fetch_hk_date || item._snapshot_date || '')) + ' ' + truncateText(item && item.title || '', 66));
  }).filter(Boolean);
  var config = {
    blockade: {
      event_essence: '争夺交通咽喉与谈判筹码，把航运通道变成政治施压工具',
      analysis_frame: ['航道控制', '能源 chokepoint', '军事护航/封锁', '供应链绕行', '价格与保险传导'],
      spiritual_axes: ['被围困感与求生意志', '控制欲与主权焦虑', '危机中的威慑人格', '秩序失灵时的恐慌与硬撑'],
      deep_questions: [
        focusQuery + '是谁推动、下令或执行的',
        focusQuery + '为什么偏偏在现在升级，想逼谁让步',
        focusQuery + '发生在什么水域、港口、航线和时间节点',
        focusQuery + '过去有哪些同类封锁、护航或油运危机前史',
        focusQuery + '具体通过海军、港口检查、保险或制裁怎样落地',
        focusQuery + '对手如何恢复通航、绕行或夺回主动权',
        focusQuery + '油价、运费、保险、盟友补给承担了什么代价',
        focusQuery + '谁从替代航线、替代产油国或军售中受益'
      ],
      mechanisms: ['海军封控/护航', '港口与航线再分配', '保险与运价跳升', '替代港口与绕航', '能源价格外溢'],
      aftermath_paths: ['谈判换局部解封', '护航联盟升级', '替代港口分流', '海上摩擦外溢'],
      power_recovery_paths: ['恢复通航', '重建护航秩序', '替代航线接管', '用谈判换回控制权'],
      costs: ['油价与燃料成本上行', '航运延误', '保险费攀升', '盟友补给压力', '误判升级为直接冲突'],
      search_queries: [
        focusQuery + ' 谁推动 谁执行',
        focusQuery + ' 为什么 历史背景',
        focusQuery + ' 油价 航运 保险',
        focusQuery + ' 护航 恢复通航 替代港口'
      ].concat(englishHint ? [
        englishHint + ' who ordered',
        englishHint + ' history',
        englishHint + ' shipping costs',
        englishHint + ' escort rerouting'
      ] : [])
    },
    decapitation: {
      event_essence: '通过定点清除打断对手指挥链，并触发接班、报复与合法性修复博弈',
      analysis_frame: ['指挥链断裂', '定点清除', '接班/夺权', '报复升级', '合法性修复'],
      spiritual_axes: ['斩首后的失序与复仇冲动', '继任者的合法性焦虑', '哀悼被转化为动员', '个人牺牲被神话化'],
      deep_questions: [
        focusQuery + '是谁批准、谁执行的',
        focusQuery + '为什么选择现在进行斩首或定点清除',
        focusQuery + '行动发生在何时何地，执行路径是什么',
        focusQuery + '类似斩首行动在历史上造成过什么后果',
        focusQuery + '斩首后谁来恢复指挥链与统治合法性',
        focusQuery + '权力真空里谁在接班、夺权或争抢话语权',
        focusQuery + '报复、威慑与升级的代价分别落在谁身上',
        focusQuery + '外围盟友、代理人网络如何重组'
      ],
      mechanisms: ['定点清除', '情报与执行链', '接班合法性', '报复威慑', '代理人网络重组'],
      aftermath_paths: ['报复升级', '权力重组', '指挥链修复', '代理人再分工'],
      power_recovery_paths: ['接班安排', '军政整合', '合法性重建', '清洗与再分权'],
      costs: ['指挥链震荡', '报复循环', '地区升级风险', '统治合法性受损'],
      search_queries: [
        focusQuery + ' 谁执行 为什么现在',
        focusQuery + ' 历史背景',
        focusQuery + ' 接班 夺权',
        focusQuery + ' 报复 代价 恢复控制'
      ].concat(englishHint ? [
        englishHint + ' who ordered',
        englishHint + ' why now',
        englishHint + ' succession',
        englishHint + ' retaliation costs'
      ] : [])
    },
    ceasefire: {
      event_essence: '以停火换时间窗口，但把监督、边界与代理人问题后置',
      analysis_frame: ['停火监督', '谈判杠杆', '边界控制', '代理人博弈', '破局成本'],
      spiritual_axes: ['疲惫之后的暂时克制', '停火中的互不信任', '求生愿望与报复冲动并存', '和平叙事与权力计算拉扯'],
      deep_questions: [
        focusQuery + '是谁主导、谁背书的',
        focusQuery + '为什么此刻能停火或重启谈判',
        focusQuery + '停火线、缓冲区和监督机制设在哪里',
        focusQuery + '历史上类似停火为什么破裂',
        focusQuery + '谁在利用停火重整兵力或争取筹码',
        focusQuery + '哪些群体承担停火失灵的代价',
        focusQuery + '停火后如何恢复统治、秩序或地盘控制'
      ],
      mechanisms: ['停火监督', '谈判换时间', '缓冲区安排', '代理人重整', '破裂再升级'],
      aftermath_paths: ['停火失灵', '局部试探', '人道通道再开', '谈判筹码再分配'],
      power_recovery_paths: ['缓冲区控场', '重新部署', '监督机制托底', '权力再平衡'],
      costs: ['停火失灵成本', '难民与人道压力', '监督成本', '边境误判'],
      search_queries: [
        focusQuery + ' 谁主导 为什么现在',
        focusQuery + ' 监督机制 边界',
        focusQuery + ' 历史破裂',
        focusQuery + ' 代理人 筹码'
      ].concat(englishHint ? [
        englishHint + ' mediators',
        englishHint + ' monitoring mechanism',
        englishHint + ' history collapse',
        englishHint + ' proxy leverage'
      ] : [])
    },
    sanctions: {
      event_essence: '通过金融与物流窒息施压，同时逼出绕行、替代供应与灰色通道',
      analysis_frame: ['经济战', '金融通道', '绕行机制', '替代供应', '黑市与执法'],
      spiritual_axes: ['窒息感与顽强求生', '被围堵后的隐秘反弹', '体制压力下的灰色伦理', '稀缺时代的尊严与屈服'],
      deep_questions: [
        focusQuery + '是谁拍板与执行的',
        focusQuery + '为什么现在升级制裁',
        focusQuery + '针对的是哪些行业、港口、金融与运输节点',
        focusQuery + '历史上同类制裁如何被绕开',
        focusQuery + '谁在填补供应缺口、建立替代通道',
        focusQuery + '制裁代价转嫁给了谁'
      ],
      mechanisms: ['金融封锁', '物流切断', '灰色贸易', '替代供应', '执法升级'],
      aftermath_paths: ['绕行通道扩张', '替代供应崛起', '地下市场增长', '反制性制裁'],
      power_recovery_paths: ['供应链重搭', '灰色结算', '盟友替代', '政策反制'],
      costs: ['物价上涨', '贸易迟滞', '执法摩擦', '黑市外溢'],
      search_queries: [
        focusQuery + ' 谁执行',
        focusQuery + ' 历史 绕开',
        focusQuery + ' 替代供应 成本',
        focusQuery + ' 金融 物流 节点'
      ].concat(englishHint ? [
        englishHint + ' enforcement',
        englishHint + ' evasion history',
        englishHint + ' supply replacement',
        englishHint + ' financial logistics nodes'
      ] : [])
    },
    generic: {
      event_essence: '围绕权力、执行链和代价转移的一次事件升级',
      analysis_frame: ['谁推动', '为何现在', '如何执行', '历史前史', '代价与恢复'],
      spiritual_axes: ['失控与自我修复', '恐惧与威慑', '忠诚与背叛', '求生与代价'],
      deep_questions: [
        focusQuery + '是谁推动和执行的',
        focusQuery + '为什么在现在爆发或升级',
        focusQuery + '发生在何时何地，关键节点在哪里',
        focusQuery + '历史背景和上一轮类似事件是什么',
        focusQuery + '具体通过什么手段执行',
        focusQuery + '之后如何恢复秩序、填补真空或夺回主导权',
        focusQuery + '谁承担代价、谁因此获益'
      ],
      mechanisms: ['执行链', '权力分配', '历史惯性', '代价转嫁'],
      aftermath_paths: ['秩序修复', '报复/谈判', '权力再分配'],
      power_recovery_paths: ['恢复控制', '接班/整合', '谈判修复'],
      costs: ['政治成本', '经济成本', '安全外溢'],
      search_queries: [
        focusQuery + ' 谁执行',
        focusQuery + ' 为什么现在',
        focusQuery + ' 历史背景',
        focusQuery + ' 如何执行 代价'
      ].concat(englishHint ? [
        englishHint + ' who why how',
        englishHint + ' history background',
        englishHint + ' power recovery',
        englishHint + ' costs aftermath'
      ] : [])
    }
  }[eventType] || {};

  return {
    core_event: compactText(focusQuery),
    event_type: eventType,
    event_essence: compactText(config.event_essence || focusQuery),
    analysis_frame: normalizeFocusInsightList(config.analysis_frame || [], 6, 24),
    spiritual_axes: normalizeFocusInsightList(config.spiritual_axes || [], 6, 24),
    deep_questions: normalizeFocusInsightList(config.deep_questions || [], 10, 42),
    actors: normalizeFocusInsightList(hints.actors || [], 6, 24),
    places: normalizeFocusInsightList(hints.places || [], 6, 24),
    timeline_points: normalizeFocusInsightList(timeline || [], 6, 72),
    mechanisms: normalizeFocusInsightList(config.mechanisms || [], 6, 24),
    aftermath_paths: normalizeFocusInsightList(config.aftermath_paths || [], 6, 24),
    power_recovery_paths: normalizeFocusInsightList(config.power_recovery_paths || [], 6, 24),
    costs: normalizeFocusInsightList(config.costs || [], 6, 24),
    search_queries: normalizeFocusSearchQueries((seedQueries || []).concat(config.search_queries || []), FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT),
    keywords: uniqStrings([focusQuery]
      .concat(hints.anchors || [])
      .concat(config.analysis_frame || [])
      .concat(config.mechanisms || [])
      .concat(config.costs || [])
      .concat(config.power_recovery_paths || [])
      .map(function(text){
        return compactAnchorLabel(text) || compactText(text);
      })
      .filter(isUsefulFocusKeyword)
    ).slice(0, 16),
    source: 'fallback'
  };
}

async function analyzeFocusEvent(focusQuery, newsRows, seedQueries) {
  var fallback = buildFallbackFocusAnalysis(focusQuery, newsRows, seedQueries);
  var contextRows = selectFocusAnalysisContextRows(focusQuery, newsRows, FOCUS_NEWS_ANALYSIS_CONTEXT_LIMIT);
  if (!contextRows.length) return fallback;

  var prompt = '你是林影研报流的“事件深挖器”。你的任务不是复述新闻现象，而是先看本质，再提出新的可搜问题。\n\n'
    + '【聚焦事件】\n' + focusQuery + '\n\n'
    + '【已有基础搜词】\n' + ((seedQueries || []).join(' / ') || '—') + '\n\n'
    + '【已有邻近报道】\n' + buildFocusAnalysisContextBlock(contextRows) + '\n\n'
    + '【必须完成】\n'
    + '1. 用一句话写出事件本质，要落到权力、利益、执行链或代价转移，不能只重复标题\n'
    + '2. 给出 6-10 个深挖问题，优先覆盖：谁执行/谁授权、为什么现在、何时何地、历史背景、如何执行、如何恢复或反制、谁接班或夺权、谁承担代价、谁获益\n'
    + '3. 提炼 actors / places / timeline_points / mechanisms / aftermath_paths / power_recovery_paths / costs\n'
    + '4. 额外提炼 4-6 条 spiritual_axes，描述这件事里的人物精神状态、角色弧光、价值冲突、命运结构或心理张力，供后续电影关联优先使用\n'
    + '5. 生成 6-10 条新闻搜索 query，必须短、像搜索词，不要整句问句，可中英混用，但不能脱离这个事件\n'
    + '6. keywords 是后续电影关联和新闻扩搜要反复盯住的知识点，优先具体实体和机制，不要月份、媒体名、空泛泛词\n\n'
    + '【限制】\n'
    + '1. 只能基于给定报道与稳妥常识，不要编造不确定的具体细节\n'
    + '2. 如果证据不足，可以抽象，但仍要给出可继续搜索的方向\n'
    + '3. 只输出 JSON\n\n'
    + '【输出格式】\n'
    + '{\n'
    + '  "core_event":"",\n'
    + '  "event_essence":"",\n'
    + '  "analysis_frame":[""],\n'
    + '  "spiritual_axes":[""],\n'
    + '  "deep_questions":[""],\n'
    + '  "actors":[""],\n'
    + '  "places":[""],\n'
    + '  "timeline_points":[""],\n'
    + '  "mechanisms":[""],\n'
    + '  "aftermath_paths":[""],\n'
    + '  "power_recovery_paths":[""],\n'
    + '  "costs":[""],\n'
    + '  "search_queries":[""],\n'
    + '  "keywords":[""]\n'
    + '}';

  var raw = await agent(prompt, 'FOCUS-ANALYSIS', 3600);
  var parsed = parseJSON(raw) || {};
  if (raw && !Object.keys(parsed).length) {
    var repairPrompt = '请把下面这段“事件深挖”结果整理成严格 JSON，只保留信息，不要解释，不要代码块。\n\n'
      + '【聚焦事件】\n' + focusQuery + '\n\n'
      + '【目标字段】\n'
      + '{"core_event":"","event_essence":"","analysis_frame":[""],"spiritual_axes":[""],"deep_questions":[""],"actors":[""],"places":[""],"timeline_points":[""],"mechanisms":[""],"aftermath_paths":[""],"power_recovery_paths":[""],"costs":[""],"search_queries":[""],"keywords":[""]}\n\n'
      + '【待整理内容】\n' + raw;
    var repairedRaw = await agent(repairPrompt, 'FOCUS-ANALYSIS-REPAIR', 2600);
    var repaired = parseJSON(repairedRaw) || {};
    if (Object.keys(repaired).length) {
      raw = repairedRaw;
      parsed = repaired;
    }
  }

  return {
    core_event: compactText(parsed.core_event || fallback.core_event || focusQuery),
    event_type: fallback.event_type,
    event_essence: compactText(parsed.event_essence || fallback.event_essence),
    analysis_frame: uniqStrings(normalizeFocusInsightList(parsed.analysis_frame || [], 6, 24).concat(fallback.analysis_frame || [])).slice(0, 6),
    spiritual_axes: uniqStrings(normalizeFocusInsightList(parsed.spiritual_axes || [], 6, 24).concat(fallback.spiritual_axes || [])).slice(0, 6),
    deep_questions: uniqStrings(normalizeFocusInsightList(parsed.deep_questions || [], 10, 42).concat(fallback.deep_questions || [])).slice(0, 10),
    actors: uniqStrings(normalizeFocusInsightList(parsed.actors || [], 8, 24).concat(fallback.actors || [])).slice(0, 8),
    places: uniqStrings(normalizeFocusInsightList(parsed.places || [], 8, 24).concat(fallback.places || [])).slice(0, 8),
    timeline_points: uniqStrings(normalizeFocusInsightList(parsed.timeline_points || [], 8, 72).concat(fallback.timeline_points || [])).slice(0, 8),
    mechanisms: uniqStrings(normalizeFocusInsightList(parsed.mechanisms || [], 8, 24).concat(fallback.mechanisms || [])).slice(0, 8),
    aftermath_paths: uniqStrings(normalizeFocusInsightList(parsed.aftermath_paths || [], 8, 24).concat(fallback.aftermath_paths || [])).slice(0, 8),
    power_recovery_paths: uniqStrings(normalizeFocusInsightList(parsed.power_recovery_paths || [], 8, 24).concat(fallback.power_recovery_paths || [])).slice(0, 8),
    costs: uniqStrings(normalizeFocusInsightList(parsed.costs || [], 8, 24).concat(fallback.costs || [])).slice(0, 8),
    search_queries: uniqStrings(normalizeFocusSearchQueries(parsed.search_queries || [], FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT).concat(fallback.search_queries || [])).slice(0, FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT),
    keywords: uniqStrings(normalizeFocusInsightList(parsed.keywords || [], 18, 28)
      .concat(normalizeFocusInsightList(parsed.actors || [], 8, 24))
      .concat(normalizeFocusInsightList(parsed.places || [], 8, 24))
      .concat(normalizeFocusInsightList(parsed.mechanisms || [], 8, 24))
      .concat(normalizeFocusInsightList(parsed.costs || [], 8, 24))
      .concat(normalizeFocusInsightList(parsed.power_recovery_paths || [], 8, 24))
      .concat(fallback.keywords || [])
      .map(function(text){
        return compactAnchorLabel(text) || compactText(text);
      })
      .filter(isUsefulFocusKeyword)
    ).slice(0, 18),
    seed_context_titles: contextRows.map(function(item){
      return compactText(item && item.title || '');
    }).filter(Boolean).slice(0, 8),
    source: raw && Object.keys(parsed).length ? 'minimax+fallback' : 'fallback'
  };
}

function focusTextContainsKeyword(text, keyword) {
  var rawText = compactText(text).toLowerCase();
  var rawKeyword = compactText(keyword).toLowerCase();
  if (!rawText || !rawKeyword) return false;
  if (/^[a-z0-9][a-z0-9\s-]*$/.test(rawKeyword)) {
    var pattern = new RegExp('(^|[^a-z0-9])' + escapeRegExp(rawKeyword).replace(/\s+/g, '[\\s-]+') + '([^a-z0-9]|$)', 'i');
    return pattern.test(rawText);
  }
  return normalizeNewsLookupKey(rawText).indexOf(normalizeNewsLookupKey(rawKeyword)) !== -1;
}

function extractNewsRowsFromPayload(payload, fallbackDate) {
  var rows = Array.isArray(payload && payload.all_news) ? payload.all_news : Array.isArray(payload && payload.news) ? payload.news : [];
  var snapshotDate = snapshotHongKongDate(payload) || fallbackDate || TODAY;
  return rows.map(function(item){
    return Object.assign({}, item, {
      _snapshot_date: snapshotDate,
      _pub_hk_date: getHongKongDateFrom(item && item.pub),
      _fetch_hk_date: getHongKongDateFrom(item && item.fetch_time) || snapshotHongKongDate(item)
    });
  });
}

function dedupeNewsRows(rows) {
  var map = new Map();
  (rows || []).forEach(function(item){
    var key = normalizeNewsLookupKey([item && item.url, item && item.title, item && item.summary_zh].join(' '));
    if (!key) return;
    var existing = map.get(key);
    if (!existing) {
      map.set(key, item);
      return;
    }
    var existingDate = compactText(existing._pub_hk_date || existing._fetch_hk_date || existing._snapshot_date || '');
    var nextDate = compactText(item._pub_hk_date || item._fetch_hk_date || item._snapshot_date || '');
    var existingScore = Number(existing.focus_score || existing.priorityScore || existing.sc || existing.score || 0);
    var nextScore = Number(item.focus_score || item.priorityScore || item.sc || item.score || 0);
    if (nextDate > existingDate || (nextDate === existingDate && nextScore >= existingScore)) map.set(key, item);
  });
  return Array.from(map.values());
}

function loadRecentArchiveNewsRows(lookbackDays) {
  if (!exists(RAW_NEWS)) return [];
  var files = fs.readdirSync(RAW_NEWS).filter(function(name){
    return /_initial_news\.json$/.test(name);
  }).sort().reverse();
  var rows = [];
  files.forEach(function(name){
    var dateMatch = /^(\d{4}-\d{2}-\d{2})_initial_news\.json$/.exec(name);
    if (!dateMatch) return;
    if (Math.abs(calendarDayDiff(dateMatch[1], TODAY)) > (lookbackDays || FOCUS_NEWS_LOOKBACK_DAYS)) return;
    try {
      rows = rows.concat(extractNewsRowsFromPayload(readJson(path.join(RAW_NEWS, name)), dateMatch[1]));
    } catch {}
  });
  return rows;
}

function buildFocusQueryKeywords(focusQuery, newsRows, focusAnalysis) {
  var seeds = uniqStrings([focusQuery]
    .concat(extractFocusKeywordTokens(focusQuery))
    .concat(normalizeListField(focusQuery))
    .concat(extractAnchorFragments(focusQuery, 10))
    .map(compactText)
    .filter(Boolean));
  var analysis = focusAnalysis || {};
  seeds = uniqStrings(seeds
    .concat(normalizeListField(analysis.event_essence || ''))
    .concat(extractFocusKeywordTokens(analysis.event_essence || ''))
    .concat(analysis.keywords || [])
    .concat(analysis.actors || [])
    .concat(analysis.places || [])
    .concat(analysis.analysis_frame || [])
    .concat(analysis.spiritual_axes || [])
    .concat(analysis.mechanisms || [])
    .concat(analysis.aftermath_paths || [])
    .concat(analysis.costs || [])
    .concat(analysis.power_recovery_paths || [])
  );
  var matchedRows = selectFocusAnalysisContextRows(focusQuery, newsRows || [], 12).map(function(item){
    return { item: item };
  });

  var fragments = [];
  matchedRows.forEach(function(entry){
    fragments = fragments
      .concat(extractFocusKeywordTokens(flattenText([entry.item && entry.item.title, entry.item && entry.item.summary_zh, entry.item && entry.item.desc])))
      .concat(extractAnchorFragments(flattenText([entry.item && entry.item.title, entry.item && entry.item.summary_zh, entry.item && entry.item.desc]), 10))
      .concat(normalizeListField(flattenText([entry.item && entry.item.title, entry.item && entry.item.summary_zh])));
  });

  return uniqStrings(seeds.concat(fragments).map(function(text){
    var compact = compactAnchorLabel(text) || compactText(text);
    return compact;
  }).map(compactText).filter(function(text){
    return text
      && isUsefulFocusKeyword(text)
      && text.length >= 2
      && text.length <= 36
      && !/^(新闻|报道|今天|今日|进行研报流|围绕|这个新闻|事件|相关)$/.test(text);
  })).slice(0, 16);
}

function scoreFocusedNewsItem(item, focusQuery, keywords) {
  var text = flattenText([
    item && item.title,
    item && item.desc,
    item && item.summary_zh,
    item && item.deep && item.deep.sum
  ]);
  var titleText = flattenText(item && item.title);
  var anchorKeywords = buildFocusAnchorKeywords(focusQuery);
  var score = 0;
  var exact = false;
  var matched = [];
  var anchorMatches = [];
  var titleMatchCount = 0;
  var bodyMatchCount = 0;

  if (focusTextContainsKeyword(text, focusQuery)) {
    score += 120;
    exact = true;
  }

  (keywords || []).forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw) return;
    if (!focusTextContainsKeyword(text, raw)) return;
    matched.push(raw);
    if (focusTextContainsKeyword(titleText, raw)) titleMatchCount += 1;
    else bodyMatchCount += 1;
  });
  score += Math.min(72, titleMatchCount * 18 + bodyMatchCount * 10);

  anchorKeywords.forEach(function(keyword){
    if (!focusTextContainsKeyword(text, keyword)) return;
    anchorMatches.push(keyword);
    score += 16;
  });

  var anchorDate = compactText(item && (item._pub_hk_date || item._fetch_hk_date || item._snapshot_date) || '');
  var dayDiff = anchorDate ? Math.abs(calendarDayDiff(anchorDate, TODAY)) : 9999;
  if (dayDiff === 0) score += 18;
  else if (dayDiff === 1) score += 12;
  else if (dayDiff <= 3) score += 8;
  else if (dayDiff <= FOCUS_NEWS_LOOKBACK_DAYS) score += 4;

  if (matched.length >= 3) score += 12;
  if (matched.length >= 5) score += 8;
  if (/FOCUS|REWORK_HINT|TRUMP|US_POLITICS|INT_CONFLICT|SANCTIONS/.test(String(item && item.priority || ''))) score += 6;

  return {
    score: score,
    exact: exact,
    matched: uniqStrings(matched).slice(0, 8),
    anchor_matches: uniqStrings(anchorMatches).slice(0, 4),
    day_diff: dayDiff
  };
}

function buildFocusedNewsLibrary(focusQuery, baseNewsData, keywords, maxItems) {
  var anchorKeywords = buildFocusAnchorKeywords(focusQuery);
  var corpus = dedupeNewsRows(
    extractNewsRowsFromPayload(baseNewsData || {}, TODAY).concat(loadRecentArchiveNewsRows(FOCUS_NEWS_LOOKBACK_DAYS))
  );
  var scored = corpus.map(function(item){
    var relevance = scoreFocusedNewsItem(item, focusQuery, keywords);
    return Object.assign({}, item, {
      focus_score: relevance.score,
      focus_exact: relevance.exact,
      focus_matched_keywords: relevance.matched,
      focus_anchor_matches: relevance.anchor_matches,
      focus_day_diff: relevance.day_diff
    });
  }).filter(function(item){
    var anchorGate = anchorKeywords.length
      ? (item.focus_exact || (item.focus_anchor_matches || []).length >= 1 || (item.focus_matched_keywords || []).length >= Math.min(2, Math.max(1, anchorKeywords.length)))
      : (item.focus_exact || (item.focus_matched_keywords || []).length >= 1);
    return item.focus_score >= 24 && anchorGate;
  }).sort(function(a, b){
    return (b.focus_score - a.focus_score)
      || ((b.priorityScore || b.sc || b.score || 0) - (a.priorityScore || a.sc || a.score || 0));
  });

  var primary = scored.filter(function(item){ return item.focus_exact || item.focus_score >= 120; });
  var nearby = scored.filter(function(item){ return !item.focus_exact && item.focus_score >= 36; });
  var selected = dedupeNewsRows(primary.concat(nearby).concat(scored)).slice(0, maxItems || FOCUS_NEWS_MAX_ITEMS).map(function(item, idx){
    var priority = item.focus_exact ? 'FOCUS_PRIMARY' : 'FOCUS_NEARBY';
    var reasonParts = uniqStrings((item.focus_matched_keywords || []).slice(0, 5));
    return Object.assign({}, item, {
      rank: idx + 1,
      priority: priority,
      priorityScore: item.focus_exact ? 3.4 : Math.max(1.6, Math.min(3.0, item.focus_score / 24)),
      matchedHighKws: uniqStrings((item.matchedHighKws || []).concat(reasonParts)).slice(0, 8),
      reason: compactText((item.reason || item.today_reason || '') + (reasonParts.length ? (' | 聚焦命中：' + reasonParts.join(' / ')) : '')),
      today_reason: compactText((item.today_reason || item.reason || '') + (reasonParts.length ? (' | 聚焦命中：' + reasonParts.join(' / ')) : ''))
    });
  });

  return {
    date: TODAY,
    focus_mode: true,
    focus_query: focusQuery,
    focus_keywords: keywords,
    focus_anchor_keywords: anchorKeywords,
    stats: {
      total: selected.length,
      primary_hits: selected.filter(function(item){ return item.priority === 'FOCUS_PRIMARY'; }).length,
      nearby_hits: selected.filter(function(item){ return item.priority === 'FOCUS_NEARBY'; }).length,
      archive_lookback_days: FOCUS_NEWS_LOOKBACK_DAYS
    },
    priority_summary: {
      FOCUS_PRIMARY: selected.filter(function(item){ return item.priority === 'FOCUS_PRIMARY'; }).length,
      FOCUS_NEARBY: selected.filter(function(item){ return item.priority === 'FOCUS_NEARBY'; }).length
    },
    news: selected,
    all_news: selected,
    merged_news: selected
  };
}

function buildFocusedNewsMarkdown(focusedData) {
  var items = pickNewsList(focusedData).slice(0, FOCUS_NEWS_MAX_ITEMS);
  var analysis = focusedData && focusedData.focus_analysis || {};
  var md = '# 林影研报 · 聚焦新闻库\n\n';
  md += '日期：' + TODAY + '\n';
  md += '聚焦新闻：' + compactText(focusedData && focusedData.focus_query || '') + '\n';
  md += '关键词：' + ((focusedData && focusedData.focus_keywords || []).join(' / ') || '—') + '\n';
  if (focusedData && focusedData.focus_anchor_keywords && focusedData.focus_anchor_keywords.length) md += '锚定词：' + focusedData.focus_anchor_keywords.join(' / ') + '\n';
  md += '命中：主事件' + Number(focusedData && focusedData.stats && focusedData.stats.primary_hits || 0) + '条 | 近邻报道' + Number(focusedData && focusedData.stats && focusedData.stats.nearby_hits || 0) + '条\n\n';
  if (compactText(analysis.event_essence || '')) md += '## 事件本质\n\n' + compactText(analysis.event_essence) + '\n\n';
  if (Array.isArray(analysis.analysis_frame) && analysis.analysis_frame.length) md += '分析框架：' + analysis.analysis_frame.join(' / ') + '\n';
  if (Array.isArray(analysis.spiritual_axes) && analysis.spiritual_axes.length) md += '精神/弧光：' + analysis.spiritual_axes.join(' / ') + '\n';
  if (Array.isArray(analysis.actors) && analysis.actors.length) md += '关键角色：' + analysis.actors.join(' / ') + '\n';
  if (Array.isArray(analysis.places) && analysis.places.length) md += '关键地点：' + analysis.places.join(' / ') + '\n';
  if (Array.isArray(analysis.mechanisms) && analysis.mechanisms.length) md += '执行/机制：' + analysis.mechanisms.join(' / ') + '\n';
  if (Array.isArray(analysis.power_recovery_paths) && analysis.power_recovery_paths.length) md += '恢复/夺权：' + analysis.power_recovery_paths.join(' / ') + '\n';
  if (Array.isArray(analysis.costs) && analysis.costs.length) md += '代价链：' + analysis.costs.join(' / ') + '\n';
  if (Array.isArray(analysis.timeline_points) && analysis.timeline_points.length) md += '时间线：' + analysis.timeline_points.join(' / ') + '\n';
  if (Array.isArray(analysis.analysis_frame) && analysis.analysis_frame.length) md += '\n';
  if (Array.isArray(analysis.deep_questions) && analysis.deep_questions.length) {
    md += '## 深挖问题\n\n';
    analysis.deep_questions.forEach(function(question){
      md += '- ' + question + '\n';
    });
    md += '\n';
  }
  if (Array.isArray(analysis.search_queries) && analysis.search_queries.length) {
    md += '## 扩搜词\n\n';
    analysis.search_queries.forEach(function(query){
      md += '- ' + query + '\n';
    });
    md += '\n';
  }
  items.forEach(function(item, idx){
    md += '## ' + (idx + 1) + '. ' + compactText(item.title || 'Untitled') + '\n\n';
    md += '- 类型：' + compactText(item.priority || 'FOCUS_NEARBY') + '\n';
    md += '- 命中词：' + (((item.focus_matched_keywords || []).join(' / ')) || '—') + '\n';
    if (item.focus_anchor_matches && item.focus_anchor_matches.length) md += '- 锚定命中：' + item.focus_anchor_matches.join(' / ') + '\n';
    md += '- 日期：' + compactText(item._pub_hk_date || item._fetch_hk_date || item._snapshot_date || '—') + '\n';
    md += '- 说明：' + compactText(item.reason || item.today_reason || '—') + '\n';
    md += '- 摘要：' + pickNewsSummary(item, 180) + '\n';
    md += '- 链接：' + compactText(item.url || '—') + '\n\n';
  });
  return md;
}

function buildFocusFallbackHints(newsData) {
  var items = pickNewsList(newsData).slice(0, 8);
  var analysis = newsData && newsData.focus_analysis || {};
  var fragments = []
    .concat((newsData && newsData.focus_anchor_keywords) || [])
    .concat((newsData && newsData.focus_keywords) || [])
    .concat(normalizeListField(analysis.event_essence || ''))
    .concat(extractFocusKeywordTokens(analysis.event_essence || ''))
    .concat(analysis.keywords || [])
    .concat(analysis.actors || [])
    .concat(analysis.places || [])
    .concat(analysis.analysis_frame || [])
    .concat(analysis.spiritual_axes || [])
    .concat(analysis.mechanisms || [])
    .concat(analysis.aftermath_paths || [])
    .concat(analysis.costs || [])
    .concat(analysis.power_recovery_paths || []);
  items.forEach(function(item){
    fragments = fragments
      .concat(extractAnchorFragments(flattenText([item && item.title, item && item.summary_zh, item && item.desc]), 8))
      .concat(extractFocusKeywordTokens(flattenText([item && item.title, item && item.summary_zh])));
  });
  return uniqStrings(fragments.map(compactText).filter(function(text){
    return text
      && isUsefulFocusKeyword(text)
      && text.length >= 2
      && text.length <= 24
      && !/^(新闻|报道|事件|聚焦|研报|进行研报流|围绕)$/.test(text);
  })).slice(0, 18);
}

function focusFallbackEventTypeSignals(eventType) {
  return {
    blockade: ['封锁', 'blockade', '海上通道', '咽喉', '航道', 'shipping', '航运', '护航', 'escort', '海峡', 'strait', '油运', '能源', '保险', '运费', 'chokepoint'],
    decapitation: ['斩首', 'decapitation', '暗杀', 'assassination', '指挥链', 'succession', '接班', '夺权', '合法性', '报复', 'retaliation', '复仇'],
    ceasefire: ['停火', 'ceasefire', '和谈', 'talks', '谈判', 'mediation', '边界', '监督机制', 'monitoring', '缓冲区', 'truce'],
    sanctions: ['制裁', 'sanction', '禁运', 'embargo', '灰色贸易', 'gray market', '黑市', 'smuggling', '绕行', '金融封锁'],
    power_shift: ['政变', 'coup', '夺权', 'succession', '接班', '军政府', 'legitimacy', '权力真空'],
    strike: ['空袭', 'strike', '袭击', 'attack', '轰炸', 'bombing', '威慑', '报复', '防空'],
    generic: []
  }[eventType] || [];
}

function isGenericFocusFallbackEvidence(text) {
  return /^(能源|energy|保险|insurance|封锁|blockade|危机|crisis|谈判|talks?|停火|ceasefire|制裁|sanctions?|报复|retaliation|恢复|recovery|控制|control|代价|costs?)$/i.test(compactText(text));
}

function scoreLibraryForFocusFallback(record, newsData, hintKeywords) {
  var text = flattenText([
    record && record.movie_title_cn,
    record && record.movie_title_en,
    record && record.anchor_points,
    record && record.geographic_prototype,
    record && record.social_mechanism,
    record && record.power_structure,
    record && record.emotional_resonance,
    record && record.symbolic_system,
    record && record.base_knowledge,
    record && record.summary,
    record && record.possible_angles
  ]);
  var emotionalText = flattenText([
    record && record.emotional_resonance,
    record && record.symbolic_system,
    record && record.possible_angles,
    record && record.summary
  ]);
  var structuralText = flattenText([
    record && record.geographic_prototype,
    record && record.social_mechanism,
    record && record.power_structure,
    record && record.base_knowledge,
    record && record.anchor_points
  ]);
  var evidence = [];
  var dimensions = new Set();
  var score = Number(record && record.quality_score || 0) * 6;
  var focusQuery = compactText(newsData && newsData.focus_query || '');
  var analysis = newsData && newsData.focus_analysis || {};
  var eventType = compactText(analysis.event_type || detectFocusEventType(focusQuery));
  var anchorHints = (newsData && newsData.focus_anchor_keywords) || [];
  var spiritualHints = uniqStrings((analysis.spiritual_axes || [])
    .concat(normalizeListField(analysis.event_essence || ''))
    .concat(analysis.analysis_frame || [])
    .map(function(text){
      return compactAnchorLabel(text) || compactText(text);
    })
  ).filter(isUsefulFocusKeyword).slice(0, 12);
  var eventSignals = focusFallbackEventTypeSignals(eventType);

  (hintKeywords || []).forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw || !focusTextContainsKeyword(text, raw)) return;
    evidence.push(raw);
    if (anchorHints.includes(raw)) {
      score += 24;
      if (focusTextContainsKeyword(structuralText, raw)) dimensions.add(isFocusPlaceFragment(raw) ? '地理原型' : '原型锚点');
    } else {
      score += 8;
    }
    if (focusTextContainsKeyword(structuralText, raw)) dimensions.add('制度机制');
    if (focusTextContainsKeyword(emotionalText, raw)) dimensions.add('精神弧光');
  });

  spiritualHints.forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw || !focusTextContainsKeyword(emotionalText, raw)) return;
    evidence.push(raw);
    score += 9;
    dimensions.add('精神弧光');
  });

  eventSignals.forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw || !focusTextContainsKeyword(text, raw)) return;
    evidence.push(raw);
    score += focusTextContainsKeyword(structuralText, raw) ? 7 : 4;
    if (focusTextContainsKeyword(structuralText, raw)) dimensions.add('制度机制');
    if (focusTextContainsKeyword(emotionalText, raw)) dimensions.add('精神弧光');
  });

  return {
    score: score,
    evidence: uniqStrings(evidence).slice(0, 6),
    dimensions: Array.from(dimensions).slice(0, 3)
  };
}

function buildFocusModeFallbackLocalMatches(newsData, reusableLibrary) {
  var hintKeywords = buildFocusFallbackHints(newsData);
  var topNews = pickNewsList(newsData).slice(0, 4);
  var sourceNews = topNews.map(function(item){ return compactText(item && item.title); }).filter(Boolean).slice(0, 2).join(' / ') || compactText(newsData && newsData.focus_query || 'focus-news');
  var maxResults = Math.max(1, Number(arguments[2] || 8));
  var scored = (reusableLibrary || []).map(function(record){
    var result = scoreLibraryForFocusFallback(record, newsData, hintKeywords);
    return {
      record: record,
      score: result.score,
      evidence: result.evidence,
      dimensions: result.dimensions
    };
  }).sort(function(a, b){
    return (b.score - a.score) || ((b.record && b.record.quality_score || 0) - (a.record && a.record.quality_score || 0));
  });

  var strict = scored.filter(function(entry){
    var evidence = entry.evidence || [];
    var hasSpecificEvidence = evidence.some(function(text){
      var raw = compactText(text);
      return raw && !isGenericFocusFallbackEvidence(raw) && (!isFocusMechanismFragment(raw) || isFocusPlaceFragment(raw) || /[\u4e00-\u9fff]{2,}/.test(raw));
    });
    return entry.score >= 28 && (hasSpecificEvidence || evidence.length >= 2);
  });

  if (strict.length < Math.min(4, maxResults)) {
    scored.forEach(function(entry){
      if (strict.length >= maxResults) return;
      var duplicated = strict.some(function(existing){ return existing.record && entry.record && existing.record.code === entry.record.code; });
      if (duplicated) return;
      if (entry.score < 22) return;
      if (!entry.evidence.length) return;
      strict.push(entry);
    });
  }

  return strict.slice(0, maxResults).map(function(entry, idx){
    var bucket = idx < 2 ? 'A' : idx < 5 ? 'B' : 'C';
    return {
      rank: idx + 1,
      code: entry.record.code,
      movie_title_cn: entry.record.movie_title_cn,
      movie_title_en: entry.record.movie_title_en,
      year: entry.record.year || 2016,
      studio: entry.record.studio || '',
      candidate_bucket: bucket,
      matched_news: sourceNews,
      news_priority: 'FOCUS_NEARBY',
      match_score: Math.min(0.96, 0.58 + entry.score / 100),
      match_dimensions: uniqStrings(['聚焦新闻回退'].concat(entry.dimensions || []).concat(bucket === 'A' ? ['地理原型', '制度机制'] : ['原型锚点'])).slice(0, 3),
      local_anchor_evidence: entry.evidence.length ? entry.evidence : (entry.record.anchor_points || []).slice(0, 4),
      reuse_action: 'reuse',
      reason: '聚焦新闻模式下模型候选为空，已根据本地电影库锚点回退补位',
      micro_hook: entry.evidence.slice(0, 2).join(' / ') || truncateText(entry.record.summary || entry.record.geographic_prototype || '', 40)
    };
  });
}

function buildAutoFallbackThemeSignals(item) {
  var text = flattenText([
    item && item.title,
    item && item.summary_zh,
    item && item.desc,
    item && item.reason,
    item && item.today_reason,
    item && item.tags
  ]);
  var signals = [];
  if (/(war|military|navy|army|air force|blockade|closure|strait|hormuz|missile|strike|attack|bombing|ceasefire|sanction|escort|shipping|oil|gas|energy|troop|iran|israel|russia|ukraine|封锁|护航|海峡|海军|空军|导弹|袭击|打击|轰炸|停火|制裁|航运|油价|天然气|战争|冲突|伊朗|以色列)/i.test(text)) {
    signals = signals.concat(['封锁', '护航', '制裁', '谈判', '报复', '威慑', '能源', '指挥链', '海峡', '主权']);
  }
  if (/(president|trump|biden|white house|congress|senate|cabinet|election|vote|court|justice department|government|prime minister|no-confidence|总统|白宫|国会|参议院|政府|司法部|法院|大选|投票|总理|倒阁)/i.test(text)) {
    signals = signals.concat(['权力结构', '合法性', '治理危机', '司法', '舆论', '继任']);
  }
  if (/(ai|chatbot|algorithm|surveillance|platform|cyber|deepfake|人工智能|算法|平台|监控|深伪|网络犯罪)/i.test(text)) {
    signals = signals.concat(['技术监管', '平台权力', '身份伪装', '算法治理', '舆论']);
  }
  if (/(fuel|price|inflation|shortage|supply|tariff|trade|market|economy|cost|燃油|油价|通胀|短缺|供应|关税|贸易|市场|经济|代价)/i.test(text)) {
    signals = signals.concat(['资源稀缺', '价格传导', '供应链', '经济压力', '代价转移']);
  }
  if (/(protest|riot|activist|demonstration|march|strike|abortion|抗议|示威|罢工|维权|堕胎)/i.test(text)) {
    signals = signals.concat(['社会动员', '公共空间', '道德恐慌', '规训']);
  }
  return uniqStrings(signals);
}

function buildAutoFallbackNewsHints(newsData) {
  return pickNewsList(newsData).slice().sort(function(a, b){
    return ((b && b.priorityScore || 0) - (a && a.priorityScore || 0))
      || ((b && (b.sc || b.score) || 0) - (a && (a.sc || a.score) || 0));
  }).slice(0, 10).map(function(item){
    var summary = pickNewsSummary(item, 180).replace(/<[^>]+>/g, ' ');
    var text = flattenText([
      item && item.title,
      summary,
      item && item.reason,
      item && item.today_reason,
      item && item.tags
    ]);
    var keywords = uniqStrings(
      normalizeListField(item && item.matchedHighKws)
        .concat(normalizeListField(item && item.tags && item.tags.cat || []))
        .concat(normalizeListField(item && item.tags && item.tags.con || []))
        .concat(extractAnchorFragments(text, 10))
        .concat(buildAutoFallbackThemeSignals(item))
    ).map(function(keyword){
      return compactAnchorLabel(keyword) || compactText(keyword);
    }).filter(function(keyword){
      return isUsefulFocusKeyword(keyword)
        && keyword.length <= 28
        && !/^<|>$/.test(keyword)
        && !/[<>]/.test(keyword)
        && !/["'“”`]/.test(keyword)
        && !/\.$/.test(keyword)
        && !/^(u\.s\.|us|new|more|people|person|your|now|has|have|had|by|for|with|from|into|about|after|before|just|still|will|would|should|could|there|their|they|them|this|that|these|those|never|go|no|you|a>|<a)$/i.test(keyword)
        && !(/^[A-Za-z-]+$/.test(keyword) && keyword.length < 4)
        && !(/^[A-Z.]{2,4}$/.test(keyword) && !/^(DOJ|CIA|NATO|IRGC)$/i.test(keyword));
    });
    var priorityWeight = Math.max(1, Math.min(3.2, Number(item && item.priorityScore || 1)));
    return {
      item: item,
      title: compactText(item && item.title || ''),
      priority: compactText(item && item.priority || 'NORMAL'),
      priorityWeight: priorityWeight,
      keywords: keywords.slice(0, 18)
    };
  }).filter(function(entry){
    return entry.keywords.length;
  });
}

function isGenericAutoFallbackEvidence(text) {
  return /^(美国|政府|总统|法院|战争|冲突|危机|政治|司法|外交|制裁|能源|经济|市场|社会|抗议|技术|人工智能|platform|government|president|court|war|conflict|crisis|politics|justice|diplomatic|sanctions?|energy|economy|market|society|protest|technology|ai)$/i.test(compactText(text));
}

function scoreLibraryForAutoFallback(record, newsHints) {
  var text = flattenText([
    record && record.movie_title_cn,
    record && record.movie_title_en,
    record && record.anchor_points,
    record && record.geographic_prototype,
    record && record.social_mechanism,
    record && record.power_structure,
    record && record.emotional_resonance,
    record && record.symbolic_system,
    record && record.base_knowledge,
    record && record.summary,
    record && record.possible_angles
  ]);
  var emotionalText = flattenText([
    record && record.emotional_resonance,
    record && record.symbolic_system,
    record && record.possible_angles,
    record && record.summary
  ]);
  var structuralText = flattenText([
    record && record.geographic_prototype,
    record && record.social_mechanism,
    record && record.power_structure,
    record && record.base_knowledge,
    record && record.anchor_points
  ]);
  var evidence = [];
  var dimensions = new Set();
  var score = Number(record && record.quality_score || 0) * 3.8;
  var bestNews = '';
  var bestPriority = 'NORMAL';
  var bestNewsScore = 0;

  (newsHints || []).forEach(function(entry){
    var localScore = 0;
    var localEvidence = [];
    (entry.keywords || []).forEach(function(keyword){
      var raw = compactText(keyword);
      if (!raw || !focusTextContainsKeyword(text, raw)) return;
      localEvidence.push(raw);
      var generic = isGenericAutoFallbackEvidence(raw) || (/^[A-Za-z-]+$/.test(raw) && raw.length <= 5);
      var bonus = generic ? 1 : 3;
      if (focusTextContainsKeyword(structuralText, raw)) {
        bonus += generic ? 1 : (isFocusPlaceFragment(raw) ? 6 : 4);
        dimensions.add(isFocusPlaceFragment(raw) ? '地理原型' : '制度机制');
      }
      if (focusTextContainsKeyword(emotionalText, raw)) {
        bonus += generic ? 1 : 3;
        dimensions.add('精神弧光');
      }
      if (isFocusMechanismFragment(raw)) bonus += generic ? 1 : 2;
      if (raw.length >= 4 || /[\u4e00-\u9fff]{2,}/.test(raw)) bonus += 1;
      localScore += bonus * (generic ? Math.max(0.5, entry.priorityWeight - 0.8) : entry.priorityWeight);
    });
    if (localEvidence.length) {
      if (localEvidence.length >= 2) localScore += 4 * entry.priorityWeight;
      if (localEvidence.some(isFocusPlaceFragment)) dimensions.add('原型锚点');
      if (/TRUMP|US_POLITICS|INT_CONFLICT|SANCTIONS|REWORK_HINT/.test(entry.priority)) localScore += 5;
      evidence = evidence.concat(localEvidence.slice(0, 4));
    }
    if (localScore > bestNewsScore) {
      bestNewsScore = localScore;
      bestNews = entry.title;
      bestPriority = entry.priority || 'NORMAL';
    }
    score += localScore;
  });

  return {
    score: score,
    evidence: uniqStrings(evidence).slice(0, 8),
    dimensions: Array.from(dimensions).slice(0, 3),
    matched_news: bestNews,
    news_priority: bestPriority,
    best_news_score: bestNewsScore
  };
}

function buildAutoModeFallbackLocalMatches(newsData, reusableLibrary, limit) {
  var newsHints = buildAutoFallbackNewsHints(newsData);
  var topNews = pickNewsList(newsData).slice(0, 4);
  var sourceNews = topNews.map(function(item){ return compactText(item && item.title); }).filter(Boolean).slice(0, 2).join(' / ') || 'top-news';
  var maxResults = Math.max(1, Number(limit || 8));
  var scored = (reusableLibrary || []).map(function(record){
    var result = scoreLibraryForAutoFallback(record, newsHints);
    return {
      record: record,
      score: result.score,
      evidence: result.evidence,
      dimensions: result.dimensions,
      matched_news: result.matched_news,
      news_priority: result.news_priority,
      best_news_score: result.best_news_score
    };
  }).filter(function(entry){
    var evidence = entry.evidence || [];
    var hasSpecificEvidence = evidence.some(function(text){
      var raw = compactText(text);
      return raw && !isGenericAutoFallbackEvidence(raw) && (!isFocusMechanismFragment(raw) || isFocusPlaceFragment(raw) || raw.length >= 4 || /[\u4e00-\u9fff]{2,}/.test(raw));
    });
    return entry.score >= 30 && (hasSpecificEvidence || entry.best_news_score >= 18 || evidence.length >= 3);
  }).sort(function(a, b){
    return (b.score - a.score) || ((b.record && b.record.quality_score || 0) - (a.record && a.record.quality_score || 0));
  });

  if (!scored.length && reusableLibrary && reusableLibrary.length) {
    scored = reusableLibrary.slice(0, Math.min(maxResults, 6)).map(function(record){
      return {
        record: record,
        score: Number(record.quality_score || 0) * 4,
        evidence: (record.anchor_points || []).slice(0, 4),
        dimensions: ['库内复用'],
        matched_news: sourceNews,
        news_priority: 'NORMAL',
        best_news_score: 0
      };
    });
  }

  return scored.slice(0, maxResults).map(function(entry, idx){
    var bucket = idx < 2 ? 'A' : idx < 5 ? 'B' : 'C';
    return {
      rank: idx + 1,
      code: entry.record.code,
      movie_title_cn: entry.record.movie_title_cn,
      movie_title_en: entry.record.movie_title_en,
      year: entry.record.year || 2016,
      studio: entry.record.studio || '',
      candidate_bucket: bucket,
      matched_news: entry.matched_news || sourceNews,
      news_priority: entry.news_priority || 'NORMAL',
      match_score: Math.min(0.93, 0.38 + entry.score / 180),
      match_dimensions: uniqStrings(['普通新闻回退'].concat(entry.dimensions || []).concat(bucket === 'A' ? ['制度机制'] : ['原型锚点'])).slice(0, 3),
      local_anchor_evidence: entry.evidence.length ? entry.evidence : (entry.record.anchor_points || []).slice(0, 4),
      reuse_action: 'reuse',
      reason: '普通新闻模式下模型候选为空，已根据当天新闻与本地电影库锚点回退补位',
      micro_hook: entry.evidence.slice(0, 2).join(' / ') || truncateText(entry.record.summary || entry.record.social_mechanism || '', 40)
    };
  });
}

async function applyFocusNewsMode(focusQuery, newsData) {
  var slug = focusNewsSlug(focusQuery);
  log('FOCUS', '🎯 聚焦新闻模式：' + focusQuery);
  state('FOCUS', { focus_query: focusQuery, focus_slug: slug });

  var seedCorpus = dedupeNewsRows(
    extractNewsRowsFromPayload(newsData || {}, TODAY).concat(loadRecentArchiveNewsRows(FOCUS_NEWS_LOOKBACK_DAYS))
  );
  var seedSearch = await fetchFocusSearchRows(focusQuery, { querySource: 'seed' });
  if (seedSearch.fetched) log('FOCUS', '🔎 聚焦首轮扩搜：' + seedSearch.fetched + '条 | ' + seedSearch.queries.join(' / '));
  var focusAnalysis = await analyzeFocusEvent(focusQuery, seedCorpus.concat(seedSearch.rows), seedSearch.queries);
  if (compactText(focusAnalysis && focusAnalysis.event_essence || '')) log('FOCUS', '🧠 事件拆解：' + compactText(focusAnalysis.event_essence));
  var deepSearch = await fetchFocusSearchRows(focusQuery, {
    includeDefaultQueries: false,
    extraQueries: focusAnalysis.search_queries || [],
    queryLimit: FOCUS_NEWS_DEEP_SEARCH_QUERY_LIMIT,
    querySource: 'analysis'
  });
  if (deepSearch.fetched) log('FOCUS', '🛰️ 深挖扩搜：' + deepSearch.fetched + '条 | ' + deepSearch.queries.join(' / '));
  var mergedFocusRows = dedupeNewsRows((seedSearch.rows || []).concat(deepSearch.rows || []));
  var searchSeedNews = mergeFocusSeedNews(newsData, mergedFocusRows);
  var focusKeywords = buildFocusQueryKeywords(focusQuery, seedCorpus.concat(mergedFocusRows), focusAnalysis);
  if (!focusKeywords.length) focusKeywords = uniqStrings([focusQuery].concat(extractAnchorFragments(focusQuery, 8))).slice(0, 10);

  var annotated = await stepB({
    keywords: focusKeywords,
    reason: 'focus_news',
    focus_query: focusQuery,
    focus_analysis: focusAnalysis
  }, searchSeedNews);
  var focusedData = buildFocusedNewsLibrary(focusQuery, annotated, focusKeywords, Number(CLI_ARGS['focus-news-limit']) || FOCUS_NEWS_MAX_ITEMS);
  focusedData.focus_slug = slug;
  focusedData.focus_analysis = focusAnalysis;
  focusedData.focus_search_meta = {
    query_count: uniqStrings((seedSearch.queries || []).concat(deepSearch.queries || [])).length,
    queries: uniqStrings((seedSearch.queries || []).concat(deepSearch.queries || [])),
    seed_queries: seedSearch.queries || [],
    analysis_queries: deepSearch.queries || [],
    fetched_count: Number(seedSearch.fetched || 0) + Number(deepSearch.fetched || 0),
    seed_fetched_count: seedSearch.fetched || 0,
    analysis_fetched_count: deepSearch.fetched || 0
  };
  focusedData.stats.focus_search_external = Number(seedSearch.fetched || 0) + Number(deepSearch.fetched || 0);

  var jsonPath = sp('focus_news', slug + '.json', focusedData);
  var mdPath = `${STAGES}/focus_news/${slug}.md`;
  fs.writeFileSync(mdPath, buildFocusedNewsMarkdown(focusedData), 'utf8');
  log('FOCUS', '✅ 聚焦新闻库：' + focusedData.stats.total + '条 | ' + jsonPath);
  return focusedData;
}

function buildExpansionFallbackHints(movie, profile, research) {
  var angleReserve = buildAngleReserveList(research, 4);
  var anchorHints = uniqStrings(
    normalizeListField(movie && movie.local_anchor_evidence)
      .concat(normalizeListField(profile && profile.anchor_points))
      .concat(extractAnchorFragments(flattenText([
        profile && profile.geographic_prototype,
        profile && profile.base_knowledge,
        profile && profile.symbolic_system
      ]), 14))
      .concat(extractAnchorFragments(compactText(movie && movie.source_news || ''), 4))
  ).map(function(item){
    return compactAnchorLabel(item) || compactText(item);
  }).filter(function(item){
    return isUsefulFocusKeyword(item) && item.length <= 32;
  }).slice(0, 18);

  var mechanismHints = uniqStrings(
    normalizeListField(movie && movie.match_dimensions)
      .concat(extractFocusKeywordTokens(flattenText([
        movie && movie.match_logic,
        profile && profile.power_structure,
        profile && profile.social_mechanism,
        profile && profile.emotional_resonance,
        angleReserve.join('；')
      ])))
  ).map(function(item){
    return compactAnchorLabel(item) || compactText(item);
  }).filter(function(item){
    return isUsefulFocusKeyword(item) && item.length <= 28 && !/^(匹配|库内复用|普通新闻回退|聚焦新闻回退|原型锚点|制度机制|精神弧光)$/.test(item);
  }).slice(0, 18);

  return {
    anchor_hints: anchorHints,
    mechanism_hints: mechanismHints,
    angle_reserve: angleReserve
  };
}

function scoreNewsItemForExpansionFallback(item, movie, hints) {
  var title = compactText(item && item.title || '');
  var summary = pickNewsSummary(item, 180);
  var text = flattenText([
    title,
    summary,
    item && item.reason,
    item && item.today_reason,
    item && item.tags
  ]);
  var anchorMatches = [];
  var mechanismMatches = [];
  (hints.anchor_hints || []).forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw || !focusTextContainsKeyword(text, raw)) return;
    anchorMatches.push(raw);
  });
  (hints.mechanism_hints || []).forEach(function(keyword){
    var raw = compactText(keyword);
    if (!raw || !focusTextContainsKeyword(text, raw)) return;
    mechanismMatches.push(raw);
  });

  var sourceNews = compactText(movie && movie.source_news || '');
  var titleKey = normalizeNewsLookupKey(title);
  var sourceKey = normalizeNewsLookupKey(sourceNews);
  var exactSource = !!(titleKey && sourceKey && (titleKey === sourceKey || titleKey.indexOf(sourceKey) !== -1 || sourceKey.indexOf(titleKey) !== -1));
  var microAnchors = uniqStrings(anchorMatches
    .concat(extractAnchorFragments([title, summary].join(' '), 6))
    .map(function(item){ return compactAnchorLabel(item) || compactText(item); })
    .filter(Boolean)
  ).slice(0, 4);

  var score = anchorMatches.length * 14 + mechanismMatches.length * 7 + Number(item && item.priorityScore || 1) * 5;
  if (exactSource) score += 24;
  if (anchorMatches.some(function(keyword){ return focusTextContainsKeyword(title, keyword); })) score += 8;
  if (microAnchors.length >= 2) score += 6;
  if (anchorMatches.some(isFocusPlaceFragment)) score += 4;
  if (mechanismMatches.length >= 2) score += 4;

  return {
    score: score,
    exact_source: exactSource,
    anchor_matches: uniqStrings(anchorMatches).slice(0, 4),
    mechanism_matches: uniqStrings(mechanismMatches).slice(0, 4),
    micro_anchors: microAnchors,
    title: title,
    priority: compactText(item && item.priority || 'NORMAL')
  };
}

function buildFallbackBindingAngle(movie, hints, scoreInfo) {
  var direct = uniqStrings((scoreInfo && scoreInfo.mechanism_matches || []).concat(normalizeListField(movie && movie.match_dimensions || []))).filter(Boolean);
  if (direct.length) return truncateText(direct.slice(0, 2).join(' / '), 60);
  if (hints && hints.angle_reserve && hints.angle_reserve.length) return truncateText(hints.angle_reserve[0], 60);
  return truncateText(compactText(movie && movie.match_logic || '现实机制回退匹配'), 60);
}

function buildRuleFallbackExpansion(movie, profile, research, newsData) {
  var hints = buildExpansionFallbackHints(movie, profile, research);
  var scored = pickNewsList(newsData).slice(0, 24).map(function(item){
    var result = scoreNewsItemForExpansionFallback(item, movie, hints);
    return { item: item, result: result };
  }).filter(function(entry){
    return entry.result.score >= 16 && (entry.result.anchor_matches.length || entry.result.exact_source || entry.result.mechanism_matches.length >= 2);
  }).sort(function(a, b){
    return b.result.score - a.result.score;
  });

  var strong = [];
  var weak = [];
  var seen = new Set();
  scored.forEach(function(entry){
    var item = entry.item;
    var result = entry.result;
    var title = compactText(item && item.title || '');
    var key = normalizeNewsLookupKey(title);
    if (!key || seen.has(key)) return;
    seen.add(key);

    var microParts = uniqStrings(result.micro_anchors.concat(result.anchor_matches).map(function(fragment){
      return compactAnchorLabel(fragment) || compactText(fragment);
    }).filter(Boolean)).slice(0, 3);
    var angle = buildFallbackBindingAngle(movie, hints, result);
    var binding = {
      news_title: title,
      news_priority: result.priority || 'NORMAL',
      binding_angle: angle || '现实机制回退匹配',
      binding_strength: result.score >= 34 ? '强' : result.score >= 24 ? '中' : '弱',
      binding_level: microParts.length >= 2 ? 'hybrid' : (microParts.length ? 'micro' : 'macro'),
      micro_hook: microParts.length ? microParts.join(' / ') : truncateText(pickNewsSummary(item, 90), 60)
    };
    if ((result.score >= 28 && (result.anchor_matches.length || result.exact_source)) || microParts.length >= 2) strong.push(binding);
    else weak.push(binding);
  });

  strong = strong.slice(0, 3);
  weak = weak.slice(0, 3);
  var fragments = uniqStrings(strong.concat(weak).map(function(binding){
    return extractAnchorFragments([(binding && binding.micro_hook) || '', (binding && binding.binding_angle) || ''].join(' | '), 6);
  }).flat().map(compactAnchorLabel).filter(Boolean));
  var total = strong.length + weak.length;
  var worth = strong.length >= 1 || (total >= 2 && fragments.length >= 2);
  var reason = total
    ? '扩展模型输出不足，已根据当天新闻池与影片锚点规则回退补出' + total + '条关联，其中强绑定' + strong.length + '条。'
    : '扩展模型输出不足，规则回退也未找到足够的微观锚点。';

  return {
    movie_title_cn: movie.movie_title_cn,
    movie_title_en: movie.movie_title_en,
    total_bound: total,
    strong_bindings: strong,
    weak_bindings: weak,
    expansion_verdict: {
      total_connections: total,
      adsorbed_more_news: total >= 2,
      new_angles_found: total >= 1,
      worth_doing_updated: worth,
      confidence_change: total >= 2 ? 'SAME' : 'DOWN',
      micro_anchor_count: fragments.length,
      final_reason: reason
    }
  };
}

function expansionFallbackScore(exp) {
  if (!exp) return -1;
  var strong = Array.isArray(exp.strong_bindings) ? exp.strong_bindings.length : 0;
  var weak = Array.isArray(exp.weak_bindings) ? exp.weak_bindings.length : 0;
  var verdict = Object.assign({}, exp.expansion_verdict || {});
  return strong * 4 + weak * 2 + (verdict.worth_doing_updated !== false ? 3 : 0) + Math.min(Number(verdict.micro_anchor_count || 0), 6);
}

// ─── E. 深研（movie_library 持久化）───────────────────
async function stepE(movies) {
  log('E', `深研（${movies.length}部）...`);
  state('E');
  const results = [];

  for (const movie of movies) {
    const { hit, code, profilePath, researchPath, profile: existingProfile, research: existingResearch, incremental } = libCheck(movie);
    log('E', `[${movie.movie_title_en}] 缓存命中: ${hit} | 增量补充: ${incremental}`);

    try {
      let profile, research, dailyResearch;

      if (hit && !incremental) {
        // 缓存命中，固定层完整，动态层有效 → 直接用缓存
        log('E', `📦 ${movie.movie_title_cn} 直接读取缓存（固定层+动态层完整）`);
        profile = libWriteProfile(code, existingProfile, movie);
        research = existingResearch;
        // 仍生成当日动态用于绑定
        dailyResearch = await runDailyResearch(movie, profile);
      } else if (hit && incremental) {
        // 固定层完整，动态层缺失 → 只跑动态层
        log('E', `🔄 ${movie.movie_title_cn} 增量补充动态层`);
        profile = libWriteProfile(code, existingProfile, movie);
        const { dynamic, daily } = await runResearchWithProfile(movie, profile);
        research = libWriteDynamic(code, dynamic, movie);
        dailyResearch = daily;
      } else {
        // 无缓存或固定层不完整 → 跑完整研究
        if (!isCandidateResearchable(movie)) { log('E', `⏭️ 跳过可疑候选：${movie.movie_title_en}`); continue; }
        log('E', `🆕 ${movie.movie_title_cn} 全新研究`);
        const { fixed, dynamic, daily } = await runFullResearch(movie);
        profile = libWriteProfile(code, fixed, movie);
        research = libWriteDynamic(code, dynamic, movie);
        dailyResearch = daily;
      }

      results.push({ movie, profile, research, dailyResearch });
    } catch (e) {
      log('E', `❌ ${movie.movie_title_en} 研究失败，跳过: ${e.message}`);
    }
  }

  writeJson(`${STAGES}/deep_research/combined_v5.json`, { date: TODAY, results, run_id: RUN_ID });
  return results;
}

/**
 * 全新研究（固定层 + 动态层）
 */
async function runFullResearch(movie) {
  const prompt = `对电影《${movie.movie_title_cn}》（${movie.movie_title_en}，${movie.year}）做完整深度研究。

【固定层研究（电影知识库，不随新闻变化，必须具体）】
1. 权力结构：电影中的权力运作（腐败/斗争/背叛/野心/制度失控）
2. 地理/文化原型：必须尽量写出具体地名、城市、机构、建筑、历史事件原型；不要只写“某国社会/东亚政治”这种空话
3. 社会机制：电影揭示的组织/社会运作规律
4. 情绪共鸣：激发什么核心情绪
5. 符号体系：标志性意象/台词/画面
6. anchor_points：4-8条短锚点，优先写地名、机构、历史节点、现实原型、人名或标志性空间

【硬性深度要求】
1. fixed 里的 6 个主字段都要写成 2-4 句完整中文，不要只给一句简介
2. power_structure / geographic_prototype / social_mechanism / symbolic_system / base_knowledge 每项尽量达到 180-320 字
3. geographic_prototype 必须至少出现 3 个具体地名/机构/历史节点/建筑原型
4. base_knowledge 不只写上映年份，还要补导演/改编来源/产业背景/争议或奖项中的至少 2 项
5. 如果信息不足，也要给出保守但具体的推断，不能退化成空泛概括

【动态层研究（随每天新闻更新）】
英文知识点（5个，避免good/bad/love等基础词）：时间戳、原文、中文、深度、类型
角度发散：3-5个映后点评角度，每个的深度上限；至少2个角度要能落到具体地名/机构/历史原型
depth_verdict.reason 需要写成 80-160 字的完整判断，concerns 给出 1-3 条真实风险

【输出格式】（只JSON）
{
  "fixed":{"power_structure":"","geographic_prototype":"","social_mechanism":"","emotional_resonance":"","symbolic_system":"","base_knowledge":"","anchor_points":["具体锚点"]},
  "dynamic":{"english_points":[{"time":"","english":"","chinese":"","depth_level":"进阶|深度","knowledge_type":"词汇|习语|双关|文化"}],"possible_angles":[{"angle":"","depth_ceiling":"","news_connection_potential":""}]},
  "depth_verdict":{"adsorb_more_news":true,"multiple_angles":true,"worth_doing":true,"confidence":"HIGH|MEDIUM|LOW","reason":"","concerns":[]}
}`;

  const raw = await agent(prompt, `E-full-${movie.movie_title_en}`, 6500);
  const parsed = parseJSON(raw) || {};
  const dynamic = Object.assign({}, parsed?.dynamic || {}, {
    depth_verdict: (parsed && parsed.depth_verdict) || ((parsed && parsed.dynamic && parsed.dynamic.depth_verdict) || {})
  });
  return {
    fixed: parsed?.fixed || {},
    dynamic: dynamic,
    daily: null  // 将在stepF填充
  };
}

/**
 * 已有固定层，补充动态层
 */
async function runResearchWithProfile(movie, profile) {
  const prompt = `为电影《${movie.movie_title_cn}》（${movie.movie_title_en}）补充今日动态层研究。

【固定层（已有，不重写）】
权力结构：${profile.power_structure||'—'}
地理原型：${profile.geographic_prototype||'—'}
社会机制：${profile.social_mechanism||'—'}
情绪共鸣：${profile.emotional_resonance||'—'}
符号体系：${profile.symbolic_system||'—'}
本地锚点：${formatAnchorList(profile.anchor_points || [], 8)}

【动态层任务（每日更新）】
英文知识点（5个）：时间戳、原文、中文、深度（进阶/深度）、类型（词汇/习语/双关/文化）
角度发散：3-5个映后点评角度，判断每个深度上限；至少2个角度要能落到具体地名/机构/历史原型
depth_verdict.reason 需要写成 80-160 字的完整判断，不要只写“值得做/不值得做”

【输出格式】（只JSON）
{
  "english_points":[{"time":"","english":"","chinese":"","depth_level":"进阶|深度","knowledge_type":"词汇|习语|双关|文化"}],
  "possible_angles":[{"angle":"","depth_ceiling":""}],
  "depth_verdict":{"adsorb_more_news":true,"multiple_angles":true,"worth_doing":true,"confidence":"HIGH|MEDIUM|LOW","reason":""}
}`;

  const raw = await agent(prompt, `E-dynamic-${movie.movie_title_en}`, 5000);
  const parsed = parseJSON(raw) || {};
  return { dynamic: parsed, daily: null };
}

/**
 * 跑当日新闻绑定（stepF前调用）
 */
async function runDailyResearch(movie, profile) {
  // 这个在stepF中做，这里只返回null占位
  return null;
}

function bindingHasConcreteAnchor(binding) {
  var text = compactText([(binding && binding.micro_hook) || '', (binding && binding.binding_angle) || ''].join(' | '));
  if (!text) return false;
  if (extractAnchorFragments(text, 6).length >= 2) return true;
  return ANCHOR_HINT_RE.test(text) || /[0-9]{2,}/.test(text);
}

function enforceExpansionQuality(movie, profile, research, exp) {
  var strong = Array.isArray(exp.strong_bindings) ? exp.strong_bindings : [];
  var weak = Array.isArray(exp.weak_bindings) ? exp.weak_bindings : [];
  var normalizedStrong = [];
  var normalizedWeak = [];

  strong.forEach(function(binding){
    var item = Object.assign({}, binding);
    if (!bindingHasConcreteAnchor(item)) {
      normalizedWeak.push(Object.assign({}, item, {
        binding_strength: '弱',
        binding_level: item.binding_level || 'macro'
      }));
      return;
    }
    if (!item.binding_level || item.binding_level === 'macro') item.binding_level = 'hybrid';
    normalizedStrong.push(item);
  });

  weak.forEach(function(binding){
    normalizedWeak.push(Object.assign({}, binding));
  });

  var fragments = [];
  normalizedStrong.concat(normalizedWeak).forEach(function(binding){
    fragments = fragments.concat(extractAnchorFragments([(binding && binding.micro_hook) || '', (binding && binding.binding_angle) || ''].join(' | '), 6));
  });
  fragments = uniqStrings(fragments);
  var localAnchors = uniqStrings(normalizeListField(profile.anchor_points));
  var geoPrototypeAnchors = uniqStrings(fragments.concat(localAnchors).filter(function(item){ return ANCHOR_HINT_RE.test(item); }));

  var verdict = Object.assign({}, exp.expansion_verdict || {});
  verdict.total_connections = normalizedStrong.length + normalizedWeak.length;
  verdict.adsorbed_more_news = verdict.total_connections >= 2 ? true : !!verdict.adsorbed_more_news;
  verdict.new_angles_found = normalizedStrong.length >= 1 ? true : !!verdict.new_angles_found;
  verdict.micro_anchor_count = fragments.length;
  verdict.geo_prototype_anchor_count = geoPrototypeAnchors.length;

  if (!normalizedStrong.length && fragments.length === 0) {
    verdict.worth_doing_updated = false;
    verdict.confidence_change = 'DOWN';
    verdict.final_reason = ((verdict.final_reason || '') + ' 当前输出缺少可落地的地名/机构/历史原型等微观锚点，已降级为暂不建议继续扩展。').trim();
  } else if (verdict.worth_doing_updated == null) {
    verdict.worth_doing_updated = true;
  }

  return Object.assign({}, exp, {
    total_bound: normalizedStrong.length + normalizedWeak.length,
    strong_bindings: normalizedStrong,
    weak_bindings: normalizedWeak,
    expansion_verdict: verdict
  });
}

// ─── F. 新闻扩展 ──────────────────────────
async function stepF(results, newsData) {
  log('F', '新闻扩展...');
  state('F');
  const expansions = [];
  const focusAnalysisBlock = buildFocusAnalysisPromptBlock(newsData);

  for (const item of results) {
    const movie = item.movie;
    const profile = item.profile;
    const research = item.research;
    const verdict = { ...(research.depth_verdict || {}) };
    const code = movieCode(movie.movie_title_en);
    if (verdict.worth_doing === false) {
      log('F', '\u23ed ' + movie.movie_title_cn + ' 不值得，跳过扩展');
      const skipped = {
        movie_title_cn: movie.movie_title_cn,
        movie_title_en: movie.movie_title_en,
        total_bound: 0,
        strong_bindings: [],
        weak_bindings: [],
        expansion_verdict: Object.assign({}, verdict, {
          total_connections: 0,
          adsorbed_more_news: false,
          new_angles_found: false,
          worth_doing_updated: false
        }),
        skip: true
      };
      const updatedResearch = libWriteDynamic(code, {
        english_points: research.english_points || [],
        possible_angles: research.possible_angles || [],
        depth_verdict: Object.assign({}, verdict, skipped.expansion_verdict || {})
      }, movie);
      const exportInfo = libPersistFinalResearchMD(code, movie, profile, updatedResearch, skipped);
      libArchiveSnapshot(code, profile, updatedResearch, movie, skipped, exportInfo);
      item.research = updatedResearch;
      item.dailyResearch = skipped;
      expansions.push(skipped);
      continue;
    }

    const possibleAngles = (research.possible_angles || []).map(function(a){return a.angle;}).join('\uff1b') || '';
    const fixedSummary = '权力:' + (profile.power_structure||'').slice(0,60) + ' | 地理:' + (profile.geographic_prototype||'').slice(0,60) + ' | 机制:' + (profile.social_mechanism||'').slice(0,60) + ' | 情绪:' + (profile.emotional_resonance||'').slice(0,60);
    const prototypeSummary = '原型/地名线索:' + [profile.geographic_prototype||'', profile.symbolic_system||'', profile.base_knowledge||''].filter(Boolean).join(' | ').slice(0,180);
    const storedAnchors = formatAnchorList(profile.anchor_points || [], 8);
    const bridgeHints = expansionBridgeHints(movie);
    const holidayContext = nearbyHolidayContextText(TODAY, HOLIDAY_WINDOW_DAYS);
    const newsPool = pickNewsList(newsData).slice(0,40).map(function(n,i){
      return (i+1) + '. [' + (n.priority || 'NORMAL') + '] ' + n.title
        + '\n   标签:' + [...(n.tags&&n.tags.cat||[]),...(n.tags&&n.tags.con||[])].join('|')
        + '\n   理由:' + (n.reason || n.today_reason || '—')
        + '\n   摘要:' + pickNewsSummary(n, 140);
    }).join('\n\n');

    const prompt = '为电影《' + movie.movie_title_cn + '》（' + movie.movie_title_en + '）在新闻池中寻找更多联系。\n\n【固定层摘要（不重写）】\n' + fixedSummary + '\n' + prototypeSummary + '\n本地已存锚点：' + storedAnchors + '\n角度候选：' + possibleAngles + '\n桥接提示：' + bridgeHints + '\n临近节日线索：' + holidayContext + '\n\n' + focusAnalysisBlock + '【今日新闻池】\n' + newsPool + '\n\n【扩展任务】\n1. 先从本地已存锚点出发，再找新闻里的对应人名、地名、机构、历史原型、道具或主题句\n2. 若事件里有人物精神状态、信念转折、复仇/恢复/继任焦虑，要优先判断它与电影角色弧光、精神气质、命运结构是否同构\n创造性要求：不要只重复固定层和已有角度里已经出现过的旧联系；优先寻找当天新闻带来的全新切入路径、反向隐喻或未使用过的子角度。\n3. 不准只停在宏观机制层，至少为每部电影找出 1-3 个微观锚点：人名、地名、国家、机构、职业、原型、道具、标志性意象、主题句、现实映射中的任意一种\n4. strong_bindings 里的每条都必须尽量给出具体地名/机构/历史原型；做不到就降到 weak_bindings\n5. 对动画片，优先找制度、身份、家庭、舆论、城市治理层面的机制相似，但仍要努力补出微观锚点\n6. 中国政治冲突：用「讽刺/隐喻/机制 + 微观符号」软性切入\n7. 若当前处于聚焦事件模式，要优先沿着事件本质、执行链、历史前史、代价与恢复路径继续扩展，不能只抄标题\n8. 若只有宏观空泛联系，没有微观锚点，必须在 expansion_verdict 里把 worth_doing_updated 设为 false\n9. 若是动画片，除非完全找不到机制相似点，否则不要轻易输出0绑定\n10. 当前日期前后10天内的重要节日可作为次级时点锚点，帮助解释 why-now，但节日不能替代新闻链、人名地名或微观锚点，更不能单独把弱关联抬成强关联\n\n重要输出约束：\n1. 只输出严格 JSON，不要 markdown，不要解释\n2. 所有字符串里不要出现未转义的英文双引号\n3. binding_angle、micro_hook、final_reason 里不要写内嵌双引号，用「」或直接改写\n\n【输出格式】（只JSON）\n{\n  "movie_title_cn":"' + movie.movie_title_cn + '",\n  "total_bound":0,\n  "strong_bindings":[{"news_title":"","news_priority":"","binding_angle":"","binding_strength":"强|中|弱","binding_level":"macro|micro|hybrid","micro_hook":"具体微观关联点"}],\n  "weak_bindings":[{"news_title":"","binding_angle":"弱关联","binding_strength":"弱","binding_level":"macro|micro|hybrid","micro_hook":"若无则写空字符串"}],\n  "expansion_verdict":{"total_connections":0,"adsorbed_more_news":true,"new_angles_found":true,"worth_doing_updated":true,"confidence_change":"UP|DOWN|SAME","micro_anchor_count":0,"final_reason":""}\n}';

    let raw = '';
    try {
      raw = await agent(prompt, 'F-' + movie.movie_title_en, 4000);
    } catch (e) {
      log('F', `❌ ${movie.movie_title_en} 扩展调用失败: ${e.message}`);
    }
    let exp = parseJSON(raw) || {};
    if (!isUsableExpansion(exp)) {
      log('F', '⚠️ 首次扩展输出不可用，重试一次：' + movie.movie_title_en);
      raw = await agent(prompt + '\n\n补充要求：若无法找到微观锚点，也必须返回完整JSON，strong_bindings可为空，但不能输出非JSON文本。', 'F-retry-' + movie.movie_title_en, 4000);
      exp = parseJSON(raw) || {};
    }
    if (!isUsableExpansion(exp)) {
      var invalidFallback = buildRuleFallbackExpansion(movie, profile, research, newsData);
      if ((invalidFallback.total_bound || 0) > 0) {
        log('F', '⚠️ 扩展模型输出无效，已启用规则回退：' + movie.movie_title_en + ' -> ' + invalidFallback.total_bound + '条');
        exp = invalidFallback;
      } else {
        exp = { movie_title_cn: movie.movie_title_cn, total_bound: 0, strong_bindings: [], weak_bindings: [], expansion_verdict: { total_connections: 0, adsorbed_more_news: false, new_angles_found: false, worth_doing_updated: false, confidence_change: 'DOWN', micro_anchor_count: 0, final_reason: '扩展输出无效，已降级为不可用结果，等待后续重跑。' } };
      }
    }
    exp = Object.assign({}, exp, { movie_title_cn: movie.movie_title_cn, raw: raw });
    exp = enforceExpansionQuality(movie, profile, research, exp);
    var fallbackExp = enforceExpansionQuality(movie, profile, research, buildRuleFallbackExpansion(movie, profile, research, newsData));
    if (expansionFallbackScore(fallbackExp) > expansionFallbackScore(exp)) {
      log('F', '⚠️ 规则回退覆盖模型扩展：' + movie.movie_title_en + ' -> ' + fallbackExp.total_bound + '条');
      exp = Object.assign({}, fallbackExp, { raw: raw });
    }
    const updatedResearch = libWriteDynamic(code, { english_points: research.english_points || [], possible_angles: research.possible_angles || [], depth_verdict: Object.assign({}, verdict, exp.expansion_verdict||{}) }, movie);

    fs.mkdirSync(DAILY_LINKS + '/' + TODAY, { recursive: true });
    writeJson(DAILY_LINKS + '/' + TODAY + '/' + code + '_links.json', Object.assign({ movie_title_cn: movie.movie_title_cn, movie_title_en: movie.movie_title_en }, exp));

    const exportInfo = libPersistFinalResearchMD(code, movie, profile, updatedResearch, exp);
    libArchiveSnapshot(code, profile, updatedResearch, movie, exp, exportInfo);
    const summary = summarizeForPush(`🎬 电影深研摘要 · ${movie.movie_title_cn}`, `绑定新闻数：${exp.total_bound || 0}；强绑定：${(exp.strong_bindings||[]).length}；最终判断：${(exp.expansion_verdict&&exp.expansion_verdict.final_reason) || (research.depth_verdict&&research.depth_verdict.reason) || '—'}；角度：${(research.possible_angles||[]).map(function(a){return a.angle;}).slice(0,2).join('；') || '—'}`, 260);
    push(summary);
    if (exportInfo && exportInfo.exportPath && exists(exportInfo.exportPath)) {
      sendFile(exportInfo.exportPath, `林影电影深研终稿 ${TODAY} · ${movie.movie_title_cn} | 绑定${exp.total_bound || 0}条 | 强绑定${(exp.strong_bindings || []).length}条`);
    } else if (exportInfo && exportInfo.mdPath && exists(exportInfo.mdPath)) {
      sendFile(exportInfo.mdPath, `林影电影深研终稿 ${TODAY} · ${movie.movie_title_cn}`);
    }

    item.research = updatedResearch;
    item.dailyResearch = exp;
    expansions.push(exp);
    log('F', '\u2705 ' + movie.movie_title_cn + ' 绑定' + (exp.total_bound||0) + '条 + 深研稿附件已推送');
  }

  writeJson(STAGES + '/news_expand/combined.json', { date: TODAY, expansions: expansions, run_id: RUN_ID });
  writeJson(`${STAGES}/deep_research/combined_v5.json`, { date: TODAY, results: results, run_id: RUN_ID });
  return expansions;
}

function generateResearchMD(movie, profile, research, exp) {
  return buildResearchMarkdown(movie, profile, research, exp);
}

// ─── G. 角度验证 + 最终判断（5问版）────────────
async function stepG(results, expansions) {
  log('G', '\u89c2\u5bdf\u9a8c\u8bc1\uff085\u95ee\uff09...');
  state('G');

  var holidayContext = nearbyHolidayContextText(TODAY, HOLIDAY_WINDOW_DAYS);
  var matLines = results.map(function(item, i){
    var movie = item.movie, profile = item.profile, research = item.research;
    var exp = (expansions||[])[i] || {};
    var v = Object.assign({}, research.depth_verdict||{}, exp.expansion_verdict||{});
    var evidence = buildEvidenceLinesFromExpansion(exp, 2, profile).join(' | ') || '—';
    var microFocus = buildMicroAnchorFocus(exp, profile, 4).join(' / ') || '—';
    return '【方案' + (i + 1) + '】《' + movie.movie_title_cn + '》（' + movie.movie_title_en + '）\n'
      + '  来自新闻：' + compactText((movie.source_news||'').slice(0, 80)) + '\n'
      + '  ①匹配类型：' + ((movie.match_dimensions||[]).join('、') || '待补充') + '\n'
      + '  ②新闻吸附：' + (exp.total_bound||0) + '条（强绑定' + (exp.strong_bindings||[]).length + '条）\n'
      + '  ③深研后新联系：' + (v.new_angles_found ? '有' : v.adsorbed_more_news ? '有' : '待确认') + '\n'
      + '  ④观点数：' + (research.possible_angles||[]).length + '\n'
      + '  ⑤独立价值：' + (v.worth_doing_updated !== false ? '值得做' : v.worth_doing !== false ? '值得做' : '不值得做') + '\n'
      + '  微观锚点：' + microFocus + '\n'
      + '  最强证据：' + evidence + '\n'
      + '  自信度：' + (v.confidence_change||v.confidence||'SAME') + ' | 理由：' + (v.final_reason||v.reason||'—');
  });

  var prompt = `您是林影频道总编辑。请用以下5个问题审核每部电影是否值得做。

【5个核心问题】
① 这条新闻推荐这部电影，是机制匹配、原型匹配，还是只是概念相似？
② 这部电影是否被一条新闻带出来，还是能继续吸附更多相关新闻？
③ 电影深研后，是否真的长出了新的现实联系？
④ 这部电影最终能否形成至少2个以上有区分度的观点？
⑤ 如果去掉这条初始新闻，这部电影今天还值得做吗？

【当前日期附近节日】
${holidayContext}

【审核材料】
${matLines.join('\n\n')}

【研报设计任务】（对判断值得做的电影）
请输出适合最终研报的结构，不要写成口播脚本卡。
1. main_thesis：研报主论点标题，必须是普通论点，不要写开场钩子
2. entry_point：今天最适合下刀的切口，必须落到具体新闻对象 / 地名 / 机构 / 道具，不要写空泛感受
3. why_now：说明为什么是今天，先写新闻链，再视情况引用当前日期附近节日作为次级时点锚点；节日不能替代新闻与微观锚点
   只有当节日与影片中的仪式、牺牲、家庭、纪念、节庆符号存在明确对应时，才允许写入 why_now
   若节日距今天超过3天，必须说明「节日引发的持续讨论/余波/后续报道仍在发酵」；否则不要写节日
   不要为了凑相关性而机械附会复活节、清明等节日
   若新闻发生在最近72小时内，尽量直接写绝对日期，如 4月12日、4月10日；不要只写「今天/近期」
4. relation_hooks：2-3条「新闻 -> 电影机制 / 对象 -> 微观锚点」短链，便于最终拍板时一眼看出联系
5. correlation_analysis：说明电影机制 / 原型 / 地名 / 机构如何与今日新闻对应，80-180字
6. strongest_evidence：2-3条最强证据链，每条写成“日期 + 新闻 -> 对应机制或原型 -> 微观锚点”
7. micro_anchor_focus：2-4个地名、机构、历史原型、道具或标志性对象
8. distinctive_value：1句说明为什么今天更值得做这部，而不是相邻的类似题材
9. angle_reserve：2-3个后续可继续扩展的相关角度
10. english_points：选2个英文知识点（进阶/深度）
11. caveat：最多1句校准提示，若无明显硬伤则留空

动画片额外判断规则：
1. 若动画片已在 stepF 绑定出 2 条及以上相关新闻，且能形成制度/身份/家庭/舆论/城市治理中的任一稳定机制角度，则不要因它是动画片就默认压低 q5 独立价值
2. 对动画片，q5 是否值得，优先看机制延展性与英文知识点承载力，不要只看初始新闻的硬政治强度
3. 若动画片已吸附到多条现实新闻，并能产出 2 个以上区分度观点，默认倾向 DO，除非存在明确硬伤

重要输出约束：
1. 只输出严格 JSON，不要 markdown，不要解释
2. 所有字符串里不要出现未转义的英文双引号
3. 不要输出 opening_hook、closing_suspense、risk_notes 这类脚本字段
4. report_design.main_thesis 必须是普通字符串，不要输出对象

【输出格式】（只JSON）
{
  "decisions": [
    {
      "movie_title_cn":"中文","movie_title_en":"EN","decision":"DO|DO_NOT",
      "q1_match_type":"机制匹配|原型匹配|概念相似",
      "q2_news_adsorption":"一条新闻带出|能吸附更多相关新闻",
      "q3_new_contacts":"有|无",
      "q4_angle_count":2,
      "q5_standalone_value":"值得|不值得",
      "overall_verdict":"综合一句话判断",
      "confidence":"HIGH|MEDIUM|LOW",
      "report_design":{
        "main_thesis":"字符串",
        "entry_point":"字符串",
        "why_now":"字符串",
        "relation_hooks":["短链"],
        "correlation_analysis":"字符串",
        "strongest_evidence":["证据链"],
        "micro_anchor_focus":["锚点"],
        "distinctive_value":"字符串",
        "angle_reserve":["角度"],
        "english_points":[{"time":"00:30","english":"term","chinese":"中文释义","depth":"进阶|深度"}],
        "caveat":"字符串"
      }
    }
  ]
}`;

  const raw = await agent(prompt, 'G-decision', 5000);
  sp('final_decision', 'raw.json', raw);
  const parsed = parseJSON(raw);
  const decisions = (parsed&&parsed.decisions||[]).map(function(d){
    var angleDesign = Object.assign({}, d.angle_design || {});
    var reportDesign = Object.assign({}, d.report_design || {});
    if (!compactText(angleDesign.main_angle || '') && compactText(reportDesign.main_thesis || '')) angleDesign.main_angle = compactText(reportDesign.main_thesis);
    if ((!Array.isArray(angleDesign.english_points) || !angleDesign.english_points.length) && Array.isArray(reportDesign.english_points)) angleDesign.english_points = reportDesign.english_points;
    return normalizeDecisionRecord(Object.assign({}, d, { angle_design: angleDesign, report_design: reportDesign }));
  });
  sp('final_decision', 'decisions.json', decisions);
  log('G', '\u2705 ' + decisions.filter(function(d){return d.decision==='DO';}).length + '\u90e8\u503c\u5f97\u505a');
  return decisions;
}

function buildFinalBriefingMarkdown(decisions, results, expansions) {
  var resultMap = buildMovieArtifactMap(results, function(item){
    return item && item.movie || {};
  });
  var expansionMap = buildMovieArtifactMap(expansions, function(item){
    return item || {};
  });
  var normalizedDecisions = (decisions || []).map(function(decision){
    var cleanDecision = normalizeDecisionRecord(decision);
    return enrichDecisionForBriefing(cleanDecision, lookupMovieArtifact(resultMap, cleanDecision), lookupMovieArtifact(expansionMap, cleanDecision));
  });
  normalizedDecisions = curateDecisionPortfolio(normalizedDecisions, expansions);
  var doList = normalizedDecisions.filter(function(d){ return d.decision === 'DO' && d.portfolio_status === 'KEEP'; });
  var md = '# 📋 林影研报 · ' + TODAY + ' 最终筹报\n\n';
  md += '生成时间：' + new Date().toISOString().slice(11,19) + '\n\n---\n\n';

  if (doList.length) {
    md += '## 今日可执行方向（共' + doList.length + '部）\n\n';
    doList.forEach(function(d){
      var report = d.report_design || {};
      md += '### 《' + d.movie_title_cn + '》（' + d.movie_title_en + '）\n\n';
      md += '**主论点：** ' + (report.main_thesis || '待定') + '\n\n';
      if (report.entry_point) md += '**今天从哪一刀切：** ' + report.entry_point + '\n\n';
      if (report.relation_hooks && report.relation_hooks.length) {
        md += '**核心关联抓手：**\n';
        report.relation_hooks.forEach(function(line){ md += '- ' + line + '\n'; });
        md += '\n';
      }
      if (report.distinctive_value) md += '**为什么是这部：** ' + report.distinctive_value + '\n\n';
      md += '**今日研判：** ' + (d.overall_verdict || '—') + '\n\n';
      md += '**新鲜度：** 当天锚点' + (report.same_day_binding_count || 0) + '条 | 近两日锚点' + (report.recent_binding_count || 0) + '条 | 历史尾巴' + (report.historical_tail_count || 0) + '处\n\n';
      md += '**结构信号：** '
        + (d.q1_match_type || '待补充')
        + ' | ' + (d.q2_news_adsorption || '待补充')
        + ' | 观点' + (d.q4_angle_count || 0) + '个'
        + ' | Q5：' + (d.q5_standalone_value || '—')
        + ' | 绑定' + (report.total_bound || 0) + '条（强' + (report.strong_binding_count || 0) + ' / 弱' + (report.weak_binding_count || 0) + '）'
        + ' | 微观锚点' + (report.micro_anchor_count || 0)
        + ' | 地名/原型' + (report.geo_prototype_anchor_count || 0)
        + '\n\n';
      if (report.why_now) md += '**为什么是今天：** ' + report.why_now + '\n\n';
      if (report.correlation_analysis) md += '**关联展开：** ' + report.correlation_analysis + '\n\n';
      if (report.strongest_evidence && report.strongest_evidence.length) {
        md += '**最强证据链：**\n';
        report.strongest_evidence.forEach(function(line){ md += '- ' + line + '\n'; });
        md += '\n';
      }
      if (report.micro_anchor_focus && report.micro_anchor_focus.length) md += '**微观锚点 / 原型：** ' + report.micro_anchor_focus.join(' / ') + '\n\n';
      if (report.angle_reserve && report.angle_reserve.length) {
        md += '**角度储备：**\n';
        report.angle_reserve.forEach(function(angle){ md += '- ' + angle + '\n'; });
        md += '\n';
      }
      if (report.english_points && report.english_points.length) {
        md += '**英文知识点：**\n';
        report.english_points.forEach(function(ep){
          md += '- ' + (ep.time || '—') + ' ' + ep.english + ' - ' + ep.chinese + ' [' + (ep.depth || '进阶') + ']\n';
        });
        md += '\n';
      }
      if (report.caveat) md += '**校准提示：** ' + report.caveat + '\n\n';
      md += '---\n\n';
    });
  } else {
    md += '## 今日无可执行方案\n\n';
    var noPlanReason = uniqStrings((normalizedDecisions || []).map(function(item){
      return compactText(item && item.portfolio_reason || '');
    }).filter(Boolean)).slice(0, 2).join('；')
      || ((((normalizedDecisions || [])[0]) || {}).overall_verdict)
      || '无标册电影';
    md += '原因：' + noPlanReason + '\n\n---\n\n';
  }

  md += '## 拍板\n\n';
  if (doList.length) {
    doList.forEach(function(d){
      md += '- [ ] **做《' + d.movie_title_cn + '》** | ' + (((d.report_design || {}).main_thesis) || d.overall_verdict || '') + '\n';
    });
  } else {
    md += '- [ ] **跳过今日**\n';
  }
  md += '\n---\n*林影研报v5 | ' + RUN_ID + '*\n';

  return { md: md, doList: doList, decisions: normalizedDecisions };
}

// ─── H. 最终审核 + 简报组装 ─────────────────
async function stepH(decisions, results, expansions) {
  log('H', '\u5ba1\u6838 + \u7b80\u62a5...');
  state('H');

  if ((!decisions || !decisions.length) && results && results.length) {
    decisions = (results||[]).map(function(item, i){
      var movie = item.movie, research = item.research || {};
      var exp = (expansions||[])[i] || {};
      var v = Object.assign({}, research.depth_verdict||{}, exp.expansion_verdict||{});
      var angle = compactText((research.possible_angles||[]).map(function(entry){
        return typeof entry === 'string' ? entry : entry && entry.angle;
      }).filter(Boolean)[0] || '');
      var shouldDo = (research.possible_angles||[]).length >= 2 && (exp.total_bound||0) >= 1 && (v.worth_doing_updated !== false && v.worth_doing !== false);
      return {
        movie_title_cn: movie.movie_title_cn,
        movie_title_en: movie.movie_title_en,
        decision: shouldDo ? 'DO' : 'DO_NOT',
        q1_match_type: (movie.match_dimensions||[]).join('、') || '待补充',
        q2_news_adsorption: (exp.total_bound||0) > 1 ? '能吸附更多相关新闻' : '一条新闻带出',
        q3_new_contacts: v.new_angles_found || v.adsorbed_more_news ? '有' : '无',
        q4_angle_count: (research.possible_angles||[]).length,
        q5_standalone_value: shouldDo ? '值得' : '不值得',
        overall_verdict: v.final_reason || v.reason || '模型决策为空，已回退到规则判定',
        confidence: 'MEDIUM',
        angle_design: { main_angle: angle, english_points: [] },
        report_design: {
          main_thesis: angle,
          entry_point: '',
          why_now: '',
          relation_hooks: [],
          correlation_analysis: v.final_reason || v.reason || '',
          strongest_evidence: [],
          micro_anchor_focus: [],
          distinctive_value: '',
          angle_reserve: buildAngleReserveList(research, 3),
          english_points: [],
          caveat: shouldDo ? '' : '模型决策为空，使用规则回退'
        }
      };
    });
    sp('final_decision', 'decisions_fallback.json', decisions);
    log('G', '⚠️ 模型 decisions 为空，已使用规则回退生成 ' + decisions.length + ' 条');
  }

  var resultMap = buildMovieArtifactMap(results, function(item){
    return item && item.movie || {};
  });
  var expansionMap = buildMovieArtifactMap(expansions, function(item){
    return item || {};
  });
  decisions = (decisions || []).map(function(decision){
    var cleanDecision = normalizeDecisionRecord(decision);
    return enrichDecisionForBriefing(cleanDecision, lookupMovieArtifact(resultMap, cleanDecision), lookupMovieArtifact(expansionMap, cleanDecision));
  });
  decisions = curateDecisionPortfolio(decisions, expansions);
  sp('final_decision', 'decisions_curated.json', decisions);
  var reviewDecisions = decisions.filter(function(item){ return item.decision === 'DO' && item.portfolio_status === 'KEEP'; });
  if (!reviewDecisions.length) reviewDecisions = decisions.filter(function(item){ return item.decision === 'DO'; });

  for (var round = 1; round <= 2; round++) {
    var decisionLines = (reviewDecisions||[]).map(function(d,i){
      var report = d.report_design || {};
      return '【' + (i + 1) + '】《' + d.movie_title_cn + '》\n'
        + '  判断：' + d.decision + ' | ' + (d.overall_verdict || '—') + '\n'
        + '  固定层：' + (d.q1_match_type || '—') + ' | ' + (d.q2_news_adsorption || '—') + '\n'
        + '  动态层：吸附' + (d.q3_new_contacts || '?') + ' | 观点' + (d.q4_angle_count || 0) + '个 | 独立价值：' + (d.q5_standalone_value || '—') + '\n'
        + '  切口：' + (report.entry_point || '—') + '\n'
        + '  关联抓手：' + ((report.relation_hooks || []).join(' | ') || '—') + '\n'
        + '  为什么今天：' + (report.why_now || '—') + '\n'
        + '  相关性：' + (report.correlation_analysis || '—') + '\n'
        + '  差异化：' + (report.distinctive_value || '—') + '\n'
        + '  新鲜度：当天' + (report.same_day_binding_count || 0) + '条 | 近两日' + (report.recent_binding_count || 0) + '条 | 历史尾巴' + (report.historical_tail_count || 0) + '处\n'
        + '  证据：' + ((report.strongest_evidence || []).join(' | ') || '—') + '\n'
        + '  锚点：' + ((report.micro_anchor_focus || []).join(' / ') || '—')
        + (d.portfolio_reason ? '\n  编辑说明：' + d.portfolio_reason : '');
    });

    var reviewPrompt = '您是林影频道总编辑。按固定层 × 动态层结构审核今日最终选题。\n\n【当前日期附近节日】\n' + nearbyHolidayContextText(TODAY, HOLIDAY_WINDOW_DAYS) + '\n\n【选题结果】\n' + decisionLines.join('\n\n') + '\n\n【审核要点】\n1. 固定层：深度分析是否有实质内容\n2. 动态层：是否形成「今日新闻 -> 微观锚点 -> 电影原型」的具体相关性链条，且切口清晰、关联抓手不少于2条\n3. why-now 是否成立；尽量看是否写出了绝对日期；节日只能作辅因，不能替代证据链\n4. 5问回答质量（尽量重Q5独立价值），并判断是否说清了为什么今天是这部而不是相邻类似题材\n5. 是否有至少1部DO，英文知识点是否为进阶/深度\n\n【输出格式】（只JSON）\n{\n  "verdict":"PASS|CONDITIONAL_PASS|FAIL",\n  "fixed_layer_issues":["固定层问题"],\n  "dynamic_layer_issues":["动态层问题"],\n  "q5_issues":["Q5独立价值判断问题"],\n  "action":"执行全部|执行部分|跳过今日"\n}';

    const raw = await agent(reviewPrompt, 'H-review-' + round, 3000);
    const parsed = parseJSON(raw);
    var issues = [...(parsed&&parsed.fixed_layer_issues||[]),...(parsed&&parsed.dynamic_layer_issues||[]),...(parsed&&parsed.q5_issues||[])];
    writeJson(REVIEW_LOGS + '/' + TODAY + '_final_review_r' + round + '.json', {
      step:'final_review', round: round, verdict: (parsed&&parsed.verdict)||'UNKNOWN',
      issues: issues, action: (parsed&&parsed.action)||'',
      timestamp: new Date().toISOString(), run_id: RUN_ID
    });
    log('H', '\ud83d\udccb R' + round + '\u2192' + ((parsed&&parsed.verdict)||'UNKNOWN'));
    if ((parsed&&parsed.verdict)==='PASS' || round===2) break;
  }

  var rendered = buildFinalBriefingMarkdown(decisions, results, expansions);
  var doList = rendered.doList;
  var md = rendered.md;
  decisions = rendered.decisions;

  var bf = BRIEFINGS + '/' + TODAY + '_briefing_v5.json';
  var tf = BRIEFINGS + '/' + TODAY + '_briefing_v5.md';
  writeJson(bf, { date: TODAY, generated_at: new Date().toISOString(), run_id: RUN_ID, decisions: decisions });
  fs.writeFileSync(tf, md, 'utf8');
  var _ds = doList.length + '个方案：' + (doList.slice(0,3).map(function(d){ return d.movie_title_cn; }).join('、') || '无');
  sendFile(tf, '林影研报最终筹报 ' + TODAY + ' | ' + _ds);
  log('H', '\u2705 \u7b79\u62a5\u843d\u76d8\uff1a' + tf);

  var p = '📋 *林影研报 · ' + TODAY + ' 最终筹报*\n\n';
  if (!doList.length) {
    p += '今日无可执行方向\n';
    p += '原因：' + ((((decisions || [])[0]) || {}).overall_verdict || '无标册电影') + '\n\n';
  } else {
    p += '共 ' + doList.length + ' 个方向\n\n';
    doList.forEach(function(d){
      var report = d.report_design || {};
      p += '*' + d.movie_title_cn + '*（' + d.movie_title_en + '）\n';
      p += '主论点：' + (report.main_thesis || '—') + '\n';
      if (report.entry_point) p += '切口：' + truncateText(report.entry_point, 110) + '\n';
      if (report.relation_hooks && report.relation_hooks.length) p += '关联：' + truncateText(report.relation_hooks[0], 120) + '\n';
      if (report.why_now) p += '为什么今天：' + truncateText(report.why_now, 110) + '\n';
      if (report.distinctive_value) p += '差异化：' + truncateText(report.distinctive_value, 90) + '\n';
      if (report.micro_anchor_focus && report.micro_anchor_focus.length) p += '锚点：' + report.micro_anchor_focus.slice(0, 3).join(' / ') + '\n';
      if (report.caveat) p += '校准：' + truncateText(report.caveat, 60) + '\n';
      p += '\n';
    });
  }
  p += '\n📂 ' + tf;
  pushMd(p, 1400);
  return {
    doList: doList,
    decisions: decisions,
    md: md,
    briefing_json_path: bf,
    briefing_md_path: tf
  };
}

async function runFromStepE(movies, newsData, deadline) {
  if (!movies.length) { await stepH([], [], []); return; }
  if (new Date() >= deadline) { await stepH([], [], []); return; }
  var workingMovies = dedupeSelectedMovies(movies);
  var workingNewsData = newsData;
  var newsRefreshCount = 0;
  var reworkHistory = [];
  var finalRendered = null;

  for (var round = 1; round <= MAX_REWORK_ROUNDS; round += 1) {
    log('MASTER', '🔁 返工轮次 ' + round + '/' + MAX_REWORK_ROUNDS + ' | 当前片单 ' + workingMovies.length + ' 部');
    sp('movie_candidates', 'rework_round_' + round + '_movies.json', workingMovies);

    var results = await stepE(workingMovies);
    if (new Date() >= deadline) {
      finalRendered = await stepH([], results, []);
      break;
    }

    var expansions = await stepF(results, workingNewsData);
    var decisions = await stepG(results, expansions);
    finalRendered = await stepH(decisions, results, expansions);

    var keepCount = finalRendered && Array.isArray(finalRendered.doList) ? finalRendered.doList.length : 0;
    reworkHistory.push({
      round: round,
      movie_count: workingMovies.length,
      keep_count: keepCount,
      kept: (finalRendered && finalRendered.doList || []).map(function(item){ return item.movie_title_cn; }),
      news_refresh_count: newsRefreshCount,
      rework_keywords: buildReworkKeywordHints(finalRendered && finalRendered.decisions || decisions, workingMovies, 8)
    });
    writeJson(REVIEW_LOGS + '/' + TODAY + '_rework_rounds.json', {
      date: TODAY,
      target: MIN_FINAL_BRIEFING_COUNT,
      max_rounds: MAX_REWORK_ROUNDS,
      rounds: reworkHistory,
      generated_at: new Date().toISOString(),
      run_id: RUN_ID
    });

    if (keepCount >= MIN_FINAL_BRIEFING_COUNT) break;
    if (round >= MAX_REWORK_ROUNDS) break;
    if (new Date() >= deadline) break;

    var refreshOutcome = await refreshNewsForRework(workingNewsData, finalRendered && finalRendered.decisions || decisions, workingMovies, round, newsRefreshCount);
    if (refreshOutcome && refreshOutcome.newsData) {
      workingNewsData = refreshOutcome.newsData;
      newsRefreshCount = refreshOutcome.refreshCount || newsRefreshCount;
    }

    var refillMovies = await buildRefillMovies(workingMovies, workingNewsData, round, MIN_FINAL_BRIEFING_COUNT - keepCount);
    if (!refillMovies.length) {
      log('MASTER', '⚠️ 未找到新的补位电影，结束返工');
      break;
    }
    workingMovies = dedupeSelectedMovies(workingMovies.concat(refillMovies));
    sp('movie_candidates', 'rework_round_' + round + '_refill_selected.json', refillMovies);
  }

  return finalRendered;
}

async function runResumeFromArgs(deadline) {
  if (!CLI_ARGS['resume-after']) return false;
  var resumeAfter = String(CLI_ARGS['resume-after'] || '').toUpperCase();
  if (resumeAfter !== 'D') throw new Error('当前仅支持 --resume-after D');

  var newsPath = CLI_ARGS['news-data'] || `${STAGES}/news_priority/annotated.json`;
  if (!exists(newsPath)) throw new Error('续跑缺少新闻数据: ' + newsPath);

  var movies = parseJsonArg(CLI_ARGS.movies || '[]', '--movies');
  var candidates = parseJsonArg(CLI_ARGS.candidates || '[]', '--candidates') || [];
  if (!Array.isArray(movies) || !movies.length) throw new Error('续跑缺少可执行电影列表 --movies');

  var newsData = readJson(newsPath);
  log('MASTER', '♻️ 续跑模式 | resume-after ' + resumeAfter + ' | news=' + path.basename(newsPath) + ' | candidates=' + candidates.length + ' | movies=' + movies.length);
  state('RESUME', {
    resume_after: resumeAfter,
    news_data: newsPath,
    candidate_count: candidates.length,
    movie_count: movies.length
  });

  var finalRendered = await runFromStepE(movies, newsData, deadline);
  return {
    resumed: true,
    resume_after: resumeAfter,
    finalRendered: finalRendered
  };
}

// ─── MAIN ──────────────────────────────────
async function main() {
  var t0 = new Date();
  log('MASTER', '\ud83d\udccb v5 \u542f\u52a8 | ' + t0.toISOString().slice(11,19));
  state('STARTING');
  var now = new Date();
  var deadline = new Date(now);
  deadline.setHours(8, 0, 0, 0);
  if (now >= deadline) deadline.setDate(deadline.getDate() + 1);

  var resumeInfo = await runResumeFromArgs(deadline);
  if (resumeInfo) {
    var resumeDur = ((new Date() - t0) / 60000).toFixed(1);
    maybeSyncActiveProjectHandoff(resumeInfo.finalRendered);
    await notifyWorkflowComplete(resumeInfo.finalRendered, { durationText: resumeDur, resume: true });
    state('DONE', {
      resume: true,
      duration_minutes: resumeDur,
      result_count: Array.isArray(resumeInfo.finalRendered && resumeInfo.finalRendered.doList) ? resumeInfo.finalRendered.doList.length : 0,
      briefing_md_path: resumeInfo.finalRendered && resumeInfo.finalRendered.briefing_md_path || '',
      briefing_json_path: resumeInfo.finalRendered && resumeInfo.finalRendered.briefing_json_path || ''
    });
    log('MASTER', '\u2705 v5 续跑完成！耗时: ' + resumeDur + '\u5206\u949f');
    return;
  }

  const stopAfter = String(CLI_ARGS['stop-after'] || '').toUpperCase();
  const skipFetch = !!CLI_ARGS['skip-fetch'] || stopAfter === 'B' || stopAfter === 'C' || stopAfter === 'D';
  const injectedNewsPath = !CLI_ARGS['resume-after'] && CLI_ARGS['news-data'] ? String(CLI_ARGS['news-data']) : '';
  const focusNewsQuery = resolveFocusNewsQuery(CLI_ARGS);

  if (!skipFetch) await stepA();
  if (exists(NEWS_JSON)) {
    var news = readJson(NEWS_JSON);
    if (!skipFetch) await stepA2_initialArchive(news);
    var rawNewsPath = `${RAW_NEWS}/${TODAY}_initial_news.json`;
    var rawNews = exists(rawNewsPath) ? readJson(rawNewsPath) : news;
    var newsSummaryFile = buildNewsSummaryArtifact(rawNews);
    var _nc = pickNewsList(rawNews).length || 0;
    if (!skipFetch) sendFile(newsSummaryFile, "林影研报完整新闻摘要 " + TODAY + " | 共" + _nc + "条");
  }
  var newsData = injectedNewsPath ? null : await stepB();
  if (injectedNewsPath) {
    if (!exists(injectedNewsPath)) throw new Error('指定的新闻数据不存在: ' + injectedNewsPath);
    newsData = readJson(injectedNewsPath);
    log('MASTER', '🧭 使用外部新闻数据: ' + injectedNewsPath);
    if (!hasAnnotatedNewsPriority(newsData)) {
      log('MASTER', '🧹 外部新闻缺少优先级标注，自动补跑 stepB');
      newsData = await stepB(null, newsData);
    }
  }
  if (focusNewsQuery) {
    newsData = await applyFocusNewsMode(focusNewsQuery, newsData);
    log('MASTER', '🎯 聚焦新闻执行：' + focusNewsQuery + ' | 新闻库 ' + pickNewsList(newsData).length + ' 条');
  }
  var candidates = await stepC(newsData);
  if (!candidates.length) { log('MASTER', '\u274c \u65e0\u5019\u9009\u7535\u5f71'); return; }
  var exclusions = loadExclusions();
  var candidateKept = [];
  var candidateExcluded = [];
  for (const c of candidates) {
    var hitC = isExcludedMovie(c, exclusions);
    if (hitC) candidateExcluded.push({ movie:c, exclusion:hitC });
    else candidateKept.push(c);
  }
  if (candidateExcluded.length) {
    writeJson(`${STAGES}/movie_candidates/excluded_before_select.json`, { date: TODAY, excluded: candidateExcluded, run_id: RUN_ID });
    log('C', `⛔ 候选阶段已过滤 ${candidateExcluded.length} 部排除电影`);
  }
  if (!candidateKept.length) { log('MASTER', '\u274c \u6392\u9664\u540e\u65e0\u5019\u9009\u7535\u5f71'); return; }
  var movies = await stepD(candidateKept, newsData);
  var kept = [];
  var excluded = [];
  for (const m of movies) {
    var hit = isExcludedMovie(m, exclusions);
    if (hit) excluded.push({ movie:m, exclusion:hit });
    else kept.push(m);
  }
  if (excluded.length) {
    writeJson(`${STAGES}/movie_select/excluded.json`, { date: TODAY, excluded: excluded, run_id: RUN_ID });
    log('D', `⛔ 已排除 ${excluded.length} 部已完成/制作中的电影`);
  }
  movies = kept;
  if (stopAfter === 'D') { log('MASTER', '🛑 stop-after D'); return; }
  var finalRendered = await runFromStepE(movies, newsData, deadline);

  var dur = ((new Date() - t0) / 60000).toFixed(1);
  maybeSyncActiveProjectHandoff(finalRendered);
  await notifyWorkflowComplete(finalRendered, { durationText: dur });
  state('DONE', {
    duration_minutes: dur,
    result_count: Array.isArray(finalRendered && finalRendered.doList) ? finalRendered.doList.length : 0,
    briefing_md_path: finalRendered && finalRendered.briefing_md_path || '',
    briefing_json_path: finalRendered && finalRendered.briefing_json_path || ''
  });
  log('MASTER', '\u2705 v5 \u5b8c\u6210\uff01\u8017\u65f6: ' + dur + '\u5206\u949f');
}

if (require.main === module) {
  main().catch(function(e){ console.error('\u274c', e.message); state('ERROR', {error: e.message}); process.exit(1); });
} else {
  module.exports = {
    buildFinalBriefingMarkdown,
    buildResearchMarkdown,
    enrichDecisionForBriefing,
    nearbyHolidayContextText,
    nearbyHolidaySignals,
    extractFocusNewsQuery,
    resolveFocusNewsQuery,
    selectDecisionForActiveProjectSync,
    maybeSyncActiveProjectHandoff
  };
}
