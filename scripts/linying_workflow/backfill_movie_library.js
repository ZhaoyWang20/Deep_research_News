#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const BASE = path.resolve(__dirname, '../..');
const MOVIE_LIB = `${BASE}/projects/linying/deep_research/movie_library`;
const REPORT_DIR = `${BASE}/projects/linying/deep_research/stages/library_backfill`;
const PROFILE_FIELDS = [
  'power_structure',
  'geographic_prototype',
  'social_mechanism',
  'emotional_resonance',
  'symbolic_system',
  'base_knowledge'
];
const ANCHOR_HINT_RE = /(assembly|congress|senate|parliament|ministry|court|palace|white house|blue house|capitol|camp|border|strait|gulf|bay|bridge|airport|station|republic|kingdom|dynasty|coup|massacre|treaty|city|district|province|falls|tepui|zoo|society|explorer|retirement|academy|university|park|河|桥|瀑布|桌山|白宫|青瓦台|国防部|法院|大学|边境|海峡|港|湾|桥|河|宫|站|机场|共和国|王国|政变|遇刺|弹劾|屠杀|条约|总部|首都|公园|探险|协会|养老院)/i;

function getHongKongDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(function(part){ return [part.type, part.value]; }));
  return `${map.year}-${map.month}-${map.day}`;
}

const TODAY = getHongKongDate();
const RUN_ID = `${TODAY}-library-backfill-${Date.now()}`;

const METADATA_OVERRIDES = {
  up: { movie_title_cn: '飞屋环游记', movie_title_en: 'Up', year: 2009, studio: 'Pixar Animation Studios' },
  zootopia: { movie_title_cn: '疯狂动物城', movie_title_en: 'Zootopia', year: 2016, studio: 'Walt Disney Animation Studios' },
  ratatouille: { movie_title_cn: '美食总动员', movie_title_en: 'Ratatouille', year: 2007, studio: 'Pixar Animation Studios' }
};

const PROFILE_OVERRIDES = {
  up: {
    power_structure: '《飞屋环游记》把权力拆成三层：一是查尔斯·蒙兹依靠「Spirit of Adventure」飞艇、猎犬编队和私人纪律构成的小型探险帝国；二是 National Explorer\'s Society 通过会员资格和科学认证决定谁配被历史记住；三是卡尔在现实世界里遭遇法院、地产开发和 Shady Oaks 养老院的制度性收容。蒙兹从英雄到被协会除名，说明名望社会里的权力首先来自认证，其次才是冒险本身。',
    geographic_prototype: '核心地理原型是委内瑞拉 Canaima National Park 一带的桌山地貌，Paradise Falls 对应 Angel Falls（安赫尔瀑布）；皮克斯团队曾前往 Matawi Tepui / Angel Falls 实地考察。电影前史新闻片把蒙兹的英雄归航落点写成 New Hampshire，于是形成「美国本土英雄神话」与「南美失落世界」之间的强烈对照。',
    social_mechanism: '影片至少并置了三套社会机制：1. 媒体造英雄与协会认证，让蒙兹既能被神化，也能被瞬间逐出历史；2. Wilderness Explorer 徽章制度把儿童助人行为变成等级晋升与父辈认同的交换；3. 城市更新、法院判定和养老院移送构成对老年人的制度性驱离。卡尔带着房子起飞，本质上是在拒绝被开发逻辑和机构管理重写晚年。',
    emotional_resonance: '情绪核心不是「飞去远方」，而是 grief after promise。卡尔对艾丽的愧疚、对 Adventure Book 最后一页的迟读、以及最终学会把「共同生活本身」理解为冒险，构成了从丧失、执念到放下的完整情绪弧线。',
    symbolic_system: '关键符号包括：Adventure Book 负责把婚姻生活重新定义成真正的冒险；葡萄汽水瓶盖徽章是 Carl 与 Ellie 的私人誓约；成千上万个气球把「房子」从不动产变成会飞的记忆容器；Spirit of Adventure 飞艇对应 20 世纪前半叶的探险英雄神话；Wilderness Explorer 绶带和徽章承接 Russell 对父辈认可的渴望；Cone of Shame 让 Dug 的羞耻与归属困境具象化；Kevin 则是失落世界里最具体的生物学奇观。',
    base_knowledge: '本片最重要的现实锚点之一是 Paradise Falls 的原型 Angel Falls（安赫尔瀑布），位于委内瑞拉；制作团队曾在 Tepui 桌山地区做实地采风。Kevin 的设计参考来自 Sacramento Zoo 观察到的 Himalayan monal；Russell 的人物外形参考了 Pixar 故事板艺术家 Peter Sohn。片中的 National Explorer\'s Society、飞艇新闻片和 New Hampshire 归航桥段，则共同模拟了 20 世纪初美国探险英雄被媒体制造的舆论环境。',
    anchor_points: [
      'Paradise Falls / Angel Falls / 安赫尔瀑布',
      'Canaima National Park',
      'Matawi Tepui 桌山',
      'Charles Muntz',
      'National Explorer\'s Society',
      'Spirit of Adventure 飞艇',
      'New Hampshire',
      'Wilderness Explorer / Tribe 54 / Sweat Lodge 12',
      'Shady Oaks 养老院',
      '葡萄汽水瓶盖徽章'
    ]
  },
  zootopia: {
    symbolic_system: '《疯狂动物城》里的符号系统围绕“标签政治”展开：胡萝卜对应 Judy 的理想主义与农场出身，狐狸形象把 Nick 放进 trickster 传统，Night Howlers 是被政治操盘者放大的恐惧媒介，交通堵塞和站台安检暗示结构性流动受阻，警察徽章既是制度权力的象征，也是 Judy 渴望被认可的职业身份。整套视觉设计把身份、偏见、秩序与希望压缩进一座城市寓言。',
    base_knowledge: '《疯狂动物城》于 2016 年上映，由 Walt Disney Animation Studios 出品，核心创作者包括 Byron Howard、Rich Moore、Jared Bush。影片把 Judy Hopps、Nick Wilde、Mayor Lionheart、Bellwether、ZPD 等角色与机构放进一座借鉴纽约都市结构的动物城市中，通过 Night Howlers 事件讨论偏见政治、治安系统与恐惧动员，因此天然适合与移民、城市治理、警务争议、假新闻和群体标签化新闻做匹配。',
    anchor_points: [
      'Bunnyburrow',
      'Zootopia Police Department / ZPD',
      'Mayor Lionheart',
      'Bellwether',
      'Night Howlers',
      'Sahara Square',
      'Tundratown',
      'Little Rodentia',
      'Zootopia Station / Grand Central 原型',
      'Manhattan'
    ]
  },
  ratatouille: {
    symbolic_system: '影片的符号系统围绕“食物即身份”展开：Remy 让老鼠从下水道污名转成味觉天赋，Ratatouille 这道家常菜把朴素记忆压过高端权威，厨房里的刀、锅、出菜口和 pass 共同构成权力装置，Anton Ego 的黑衣、打字机和最终童年回忆则把批评家从审判者改写成被味道击中的普通人。片名 Ratatouille 本身就把 rat 与菜名缝在一起，指向“被低估者的创造力”。',
    base_knowledge: '《美食总动员》于 2007 年上映，由 Pixar Animation Studios 出品，导演 Brad Bird。故事以巴黎高端餐饮空间为核心，围绕 Remy、Linguini、Colette、Skinner、Anton Ego 与 Gusteau 餐厅展开；其厨房分工直接对应法式 brigade de cuisine 传统，Ratatouille 这道菜则来自法国普罗旺斯家常料理脉络。因此它特别适合和米其林体系、餐饮劳动、评论家权力、巴黎文化地标与工种等级制新闻形成匹配。',
    anchor_points: [
      'Paris Left Bank',
      'Gusteau\'s',
      'Le Procope',
      'Bistrot des Capucines',
      'brigade de cuisine',
      'Anton Ego',
      'Auguste Gusteau',
      'Remy',
      'Linguini',
      'Ratatouille 普罗旺斯炖菜'
    ]
  }
};

function compactText(value) {
  return String(value == null ? '' : value).replace(/\uFFFD/g, '�').replace(/\s+/g, ' ').trim();
}

function uniqStrings(list) {
  return Array.from(new Set((list || []).map(compactText).filter(Boolean)));
}

function normalizeListField(value) {
  if (Array.isArray(value)) return uniqStrings(value);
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
    if (part.length < 2 || part.length > 90) return false;
    return ANCHOR_HINT_RE.test(part) || /[A-Z][a-z]{2,}/.test(part) || /[\u4e00-\u9fff]{2,}/.test(part);
  })).slice(0, limit || 12);
}

function exists(filePath) {
  try { fs.accessSync(filePath); return true; } catch { return false; }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readText(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function humanizeCode(code) {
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

function parseMarkdownMetadata(text) {
  var out = {};
  var clean = String(text || '');
  var heading = clean.match(/^#\s*([^\n（(]+?)(?:[（(]([^）)\n]+)[）)])?(?:研究档案|深研)?/m);
  if (heading) {
    if (compactText(heading[1])) out.movie_title_cn = compactText(heading[1]);
    if (compactText(heading[2])) out.movie_title_en = compactText(heading[2]);
  }
  var year = clean.match(/(?:年份[:：]\*{0,2}\s*|\(|（)((?:19|20)\d{2})(?:\)|）|\s*\|)/);
  if (year) out.year = Number(year[1]);
  return out;
}

function resolveMetadata(code, sources) {
  var movie_title_cn = firstMeaningfulString(sources.map(function(src){ return src && src.movie_title_cn; }));
  var movie_title_en = firstMeaningfulString(sources.map(function(src){ return src && src.movie_title_en; })) || humanizeCode(code);
  var year = firstMeaningfulYear(sources.map(function(src){ return src && src.year; }));
  var studio = firstMeaningfulString(sources.map(function(src){ return src && src.studio; }));
  return {
    movie_title_cn: movie_title_cn,
    movie_title_en: movie_title_en,
    year: year,
    studio: studio
  };
}

function chooseText(primary, fallback) {
  var first = compactText(primary);
  var second = compactText(fallback);
  if (first && first.indexOf('�') < 0) return first;
  if (second) return second;
  return first;
}

function buildProfile(code, profile, research, legacyDynamic, legacyMd) {
  var override = PROFILE_OVERRIDES[code] || {};
  var metadata = resolveMetadata(code, [
    METADATA_OVERRIDES[code] || {},
    profile,
    research,
    legacyDynamic,
    parseMarkdownMetadata(legacyMd)
  ]);
  var symbolicSystem = chooseText(profile.symbolic_system, override.symbolic_system);
  var extraSymbolic = compactText(profile.additional_symbolic_notes);
  if (extraSymbolic && symbolicSystem.indexOf(extraSymbolic) < 0) symbolicSystem = [symbolicSystem, extraSymbolic].filter(Boolean).join(' ');

  var merged = Object.assign({}, profile || {}, {
    movie_title_cn: metadata.movie_title_cn,
    movie_title_en: metadata.movie_title_en,
    year: metadata.year,
    studio: metadata.studio,
    power_structure: chooseText(profile.power_structure, override.power_structure),
    geographic_prototype: chooseText(profile.geographic_prototype, override.geographic_prototype),
    social_mechanism: chooseText(profile.social_mechanism, override.social_mechanism),
    emotional_resonance: chooseText(profile.emotional_resonance, override.emotional_resonance),
    symbolic_system: symbolicSystem,
    base_knowledge: chooseText(profile.base_knowledge, override.base_knowledge),
    last_updated: new Date().toISOString(),
    run_id: RUN_ID
  });

  merged.anchor_points = uniqStrings(
    normalizeListField(override.anchor_points)
      .concat(normalizeListField(profile.anchor_points))
      .concat(extractAnchorFragments(merged.geographic_prototype, 6))
      .concat(extractAnchorFragments(merged.base_knowledge, 6))
      .concat(extractAnchorFragments(merged.symbolic_system, 4))
      .concat(extractAnchorFragments(legacyMd, 4))
  ).slice(0, 10);

  return merged;
}

function buildResearch(code, metadata, research, legacyDynamic) {
  var source = research && typeof research === 'object' ? research : {};
  var legacy = legacyDynamic && typeof legacyDynamic === 'object' ? legacyDynamic : {};
  return Object.assign({}, source, {
    movie_title_cn: firstMeaningfulString([source.movie_title_cn, legacy.movie_title_cn, metadata.movie_title_cn]),
    movie_title_en: firstMeaningfulString([source.movie_title_en, legacy.movie_title_en, metadata.movie_title_en]),
    year: firstMeaningfulYear([source.year, legacy.year, metadata.year]),
    studio: firstMeaningfulString([source.studio, legacy.studio, metadata.studio]),
    english_points: Array.isArray(source.english_points) && source.english_points.length ? source.english_points : (legacy.english_points || []),
    possible_angles: Array.isArray(source.possible_angles) && source.possible_angles.length ? source.possible_angles : (legacy.possible_angles || []),
    depth_verdict: (source.depth_verdict && Object.keys(source.depth_verdict).length) ? source.depth_verdict : (legacy.depth_verdict || {}),
    last_dynamic_update: source.last_dynamic_update || legacy.last_updated || new Date().toISOString(),
    run_id: RUN_ID
  });
}

function buildMarkdown(profile, research) {
  var md = `# 🎬 ${profile.movie_title_cn || '未命名电影'}（${profile.movie_title_en || 'Unknown'}）研究档案\n\n`;
  md += `**年份：** ${profile.year || research.year || '—'} | **公司：** ${profile.studio || research.studio || '—'}\n`;
  md += `**固定层更新：** ${(profile.last_updated || '').slice(0, 10) || TODAY}\n`;
  md += `**动态层更新：** ${(research.last_dynamic_update || '').slice(0, 10) || TODAY}\n\n`;
  md += `## 🔒 固定层\n\n`;
  PROFILE_FIELDS.forEach(function(field){
    if (compactText(profile[field])) md += `**${field}:** ${compactText(profile[field])}\n\n`;
  });
  if ((profile.anchor_points || []).length) md += `**anchor_points:** ${(profile.anchor_points || []).join(' / ')}\n\n`;
  md += `## 🔄 动态层\n\n`;
  md += `**英文知识点：** ${(research.english_points || []).length}\n`;
  md += `**可能角度：** ${(research.possible_angles || []).length}\n\n`;
  if ((research.english_points || []).length) {
    md += `**英文知识点样本：**\n`;
    (research.english_points || []).slice(0, 5).forEach(function(item){
      md += `• "${compactText(item.english)}" — ${compactText(item.chinese)} [${compactText(item.depth_level) || '基础'}]\n`;
    });
    md += '\n';
  }
  if ((research.possible_angles || []).length) {
    md += `**可能角度：**\n`;
    (research.possible_angles || []).slice(0, 5).forEach(function(item){
      md += `• ${compactText(item.angle)}（${compactText(item.depth_ceiling) || '—'}）\n`;
    });
    md += '\n';
  }
  md += `*林影研报v5 · library backfill · ${RUN_ID}*\n`;
  return md;
}

function isProfileReady(profile) {
  return PROFILE_FIELDS.every(function(field){ return !!compactText(profile[field]); });
}

function isResearchReady(research) {
  return Array.isArray(research.english_points) && research.english_points.length >= 3 &&
    Array.isArray(research.possible_angles) && research.possible_angles.length >= 2;
}

function parseCodesFromArgs(argv) {
  var codeArg = argv.find(function(arg){ return arg.indexOf('--codes=') === 0; });
  if (!codeArg) return [];
  return codeArg.replace(/^--codes=/, '').split(',').map(function(item){ return item.trim(); }).filter(Boolean);
}

function processMovie(code) {
  var dir = path.join(MOVIE_LIB, code);
  var profilePath = path.join(dir, 'profile.json');
  var researchPath = path.join(dir, 'research_full.json');
  var legacyDynamicPath = path.join(dir, 'dynamic.json');
  var legacyMdPath = path.join(dir, 'research.md');
  var hadResearchFull = exists(researchPath);
  var profile = exists(profilePath) ? readJson(profilePath) : {};
  var research = exists(researchPath) ? readJson(researchPath) : {};
  var legacyDynamic = exists(legacyDynamicPath) ? readJson(legacyDynamicPath) : {};
  var legacyMd = readText(legacyMdPath);

  var mergedProfile = buildProfile(code, profile, research, legacyDynamic, legacyMd);
  var metadata = resolveMetadata(code, [mergedProfile, research, legacyDynamic, METADATA_OVERRIDES[code] || {}]);
  var mergedResearch = buildResearch(code, metadata, research, legacyDynamic);
  var md = buildMarkdown(mergedProfile, mergedResearch);

  writeJson(profilePath, mergedProfile);
  writeJson(researchPath, mergedResearch);
  fs.writeFileSync(path.join(dir, 'research_full.md'), md, 'utf8');

  var sourcesPath = path.join(dir, 'sources.json');
  var sources = exists(sourcesPath) ? readJson(sourcesPath) : { sources: [] };
  sources.sources = Array.isArray(sources.sources) ? sources.sources : [];
  sources.sources.push({
    date: TODAY,
    run_id: RUN_ID,
    type: 'library_backfill',
    score: isProfileReady(mergedProfile) && isResearchReady(mergedResearch) ? 'PASS' : 'PARTIAL'
  });
  writeJson(sourcesPath, sources);

  var historyDir = path.join(dir, 'history');
  fs.mkdirSync(historyDir, { recursive: true });
  writeJson(path.join(historyDir, `${RUN_ID}_backfill_snapshot.json`), {
    date: TODAY,
    archived_at: new Date().toISOString(),
    run_id: RUN_ID,
    source: 'library_backfill',
    profile: mergedProfile,
    research: mergedResearch
  });
  fs.writeFileSync(path.join(historyDir, `${RUN_ID}_backfill_research.md`), md, 'utf8');

  return {
    code: code,
    movie_title_cn: mergedProfile.movie_title_cn || mergedResearch.movie_title_cn || '',
    movie_title_en: mergedProfile.movie_title_en || mergedResearch.movie_title_en || '',
    profile_ready: isProfileReady(mergedProfile),
    research_ready: isResearchReady(mergedResearch),
    created_research_full: !hadResearchFull && !!(legacyDynamic && Object.keys(legacyDynamic).length),
    has_legacy_dynamic: !!(legacyDynamic && Object.keys(legacyDynamic).length),
    anchor_count: (mergedProfile.anchor_points || []).length,
    english_points: (mergedResearch.english_points || []).length,
    possible_angles: (mergedResearch.possible_angles || []).length
  };
}

function main() {
  var selectedCodes = parseCodesFromArgs(process.argv.slice(2));
  var codes = selectedCodes.length
    ? selectedCodes
    : fs.readdirSync(MOVIE_LIB, { withFileTypes: true }).filter(function(entry){ return entry.isDirectory(); }).map(function(entry){ return entry.name; }).sort();

  var summary = {
    date: TODAY,
    run_id: RUN_ID,
    total: 0,
    ready: 0,
    incomplete: [],
    processed: []
  };

  codes.forEach(function(code){
    var item = processMovie(code);
    summary.total += 1;
    summary.processed.push(item);
    if (item.profile_ready && item.research_ready) summary.ready += 1;
    else summary.incomplete.push(item);
  });

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  writeJson(path.join(REPORT_DIR, `${TODAY}_summary.json`), summary);

  console.log(JSON.stringify({
    date: summary.date,
    run_id: summary.run_id,
    total: summary.total,
    ready: summary.ready,
    incomplete_count: summary.incomplete.length,
    incomplete: summary.incomplete.map(function(item){
      return {
        code: item.code,
        movie_title_cn: item.movie_title_cn,
        movie_title_en: item.movie_title_en,
        profile_ready: item.profile_ready,
        research_ready: item.research_ready,
        anchor_count: item.anchor_count,
        english_points: item.english_points,
        possible_angles: item.possible_angles
      };
    })
  }, null, 2));
}

main();
