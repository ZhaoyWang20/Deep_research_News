#!/usr/bin/env node
/**
 * 林影研报 · 续跑脚本
 * 触发条件：05:00 cron，03:00 任务卡在 step C
 * 动作：重跑 C（使用今日 annotated 新闻）→ D → E → F → G → H
 */
const https = require('https');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = path.resolve(__dirname, '../..');
const NEWS_JSON = `${BASE}/data/hotspot_news/latest.json`;
const STAGES = `${BASE}/projects/linying/deep_research/stages`;
const MOVIE_LIB = `${BASE}/projects/linying/deep_research/movie_library`;
const DAILY_LINKS = `${BASE}/projects/linying/deep_research/daily_links`;
const EXPORTS = `${BASE}/projects/linying/deep_research/exports`;
const REVIEW_LOGS = `${BASE}/projects/linying/deep_research/review_logs`;
const BRIEFINGS = `${BASE}/projects/linying/deep_research/briefings`;
const MOVIE_EXCLUSIONS = `${BASE}/projects/linying/deep_research/config/movie_exclusions.json`;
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
const TODAY = getHongKongDate();
const RUN_ID = `${TODAY}-${Date.now()}`;
const MOVIE_DEEP = 3;
const DIRECT_KEY = process.env.MINIMAX_API_KEY || '';
const DIRECT_MODEL = 'MiniMax-M2.7';
const DIRECT_BASE_URL = 'https://api.minimaxi.com/anthropic/v1/messages';
const ANIMATION_HINTS = ['animation','animated','pixar','disney','dreamworks','ghibli','illumination','laika','zootopia','inside out','coco','up','ratatouille','cars','monsters inc','monsters, inc.','kung fu panda','how to train your dragon','shrek','the croods','moana','frozen','soul','the incredibles','sing'];
const CLIMATE_HINTS = ['climate','气候','global warming','warming','carbon','emission','emissions','net zero','greenhouse','极端天气','减排','环保','环境危机'];
const SEQUEL_HINTS = ['2','ii','part 2','chapter 2','returns','again','reborn','resurrection','the final chapter','sequel','续作','第二部','前作'];
const DEFAULT_FEISHU_OPEN_ID = process.env.LINYING_FEISHU_OPEN_ID || process.env.FEISHU_OPEN_ID || '';
const DEFAULT_FEISHU_TARGET = process.env.LINYING_DEFAULT_FEISHU_TARGET || (DEFAULT_FEISHU_OPEN_ID ? `user:${DEFAULT_FEISHU_OPEN_ID}` : '');

const DELIVERY_CHANNEL = process.env.LINYING_DELIVERY_CHANNEL || 'feishu';
const DELIVERY_TARGET = process.env.LINYING_DELIVERY_TARGET || (DELIVERY_CHANNEL === 'feishu' ? DEFAULT_FEISHU_TARGET : '');

function parseArgs(argv) {
  var out = {};
  for (var i = 0; i < argv.length; i += 1) {
    var token = argv[i];
    if (!/^--/.test(token)) continue;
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
const CLI_ARGS = parseArgs(process.argv.slice(2));

const log = (s, m) => console.log(`[${new Date().toISOString().slice(11,19)}][${s}] ${m}`);
const exists = p => { try { fs.accessSync(p); return true; } catch { return false; } };
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(d, null, 2), 'utf8'); };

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
function runDelivery(args, successLabel, failureLabel) {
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
  var args = ['message', 'send', '--channel', DELIVERY_CHANNEL];
  if (DELIVERY_TARGET) args.push('--target', DELIVERY_TARGET);
  args.push('--message', msg);
  return runDelivery(args, '📨 已推送', '文本发送失败');
}
function sendFile(filePath, caption) {
  var args = ['message', 'send', '--channel', DELIVERY_CHANNEL];
  if (DELIVERY_TARGET) args.push('--target', DELIVERY_TARGET);
  args.push('--media', filePath, '--message', caption || '');
  return runDelivery(args, `📎 已发送：${filePath}`, '附件发送失败');
}

function callAPI(prompt, maxTokens = 4000) {
  return new Promise((res, rej) => {
    const body = JSON.stringify({ model: DIRECT_MODEL, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, temperature: 0.3 });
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
          res(ans || (p.error?.message || JSON.stringify(p)));
        } catch(e) { rej(new Error(d.slice(0, 200))); }
      });
    });
    req.on('error', rej);
    req.write(body); req.end();
  });
}

async function agent(prompt, label, maxTokens) {
  log(label, `🤖 调用 MiniMax-M2.7...`);
  const result = await callAPI(prompt, maxTokens);
  log(label, `✅ ${result.length} chars`);
  return result;
}

function parseJSON(raw) {
  try {
    const cleaned = raw.replace(/^\`\`\`json\n?/,'').replace(/\n?\`\`\`$/,'').replace(/\x00/,'').trim();
    return JSON.parse(cleaned);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) try { return JSON.parse(m[0]); } catch {}
    return null;
  }
}

function loadExclusions() {
  if (exists(MOVIE_EXCLUSIONS)) {
    try { return readJson(MOVIE_EXCLUSIONS); } catch {}
  }
  return { movies: [], reasons: {} };
}
function isExcludedMovie(movie, exclusions) {
  const en = (movie.movie_title_en||'').toLowerCase();
  for (const ex of (exclusions.movies||[])) {
    if (en.includes(ex.toLowerCase()) || ex.toLowerCase().includes(en)) return exclusions.reasons?.[ex] || ex;
  }
  return null;
}
function isAnimation(movie) {
  const s = JSON.stringify(movie).toLowerCase();
  return ANIMATION_HINTS.some(h => s.includes(h));
}
function isSequel(movie) {
  const s = JSON.stringify(movie).toLowerCase();
  return SEQUEL_HINTS.some(h => s.includes(h));
}
function animationBoost(movie) { return isAnimation(movie) ? 0.05 : 0; }
function upTargetBoost(movie) {
  const en = (movie.movie_title_en||'').toLowerCase();
  return en === 'up' || en.includes('up') ? 0.08 : 0;
}
function sequelLeadBoost(movie) { return isSequel(movie) ? 0.03 : 0; }
function isClimateTopic(item) {
  const s = JSON.stringify(item).toLowerCase();
  return CLIMATE_HINTS.some(h => s.includes(h));
}
function pickNewsList(newsData) {
  return (newsData && (newsData.merged_news || newsData.all_news || newsData.news)) || [];
}
function cleanSummary(s, maxLen) {
  var t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length > (maxLen || 180)) t = t.slice(0, (maxLen || 180)) + '...';
  return t || '—';
}
function pickNewsSummary(item, maxLen) {
  return cleanSummary((item && (item.summary_zh || (item.deep && item.deep.sum) || item.desc)) || '', maxLen || 180);
}
function sortCandidatesWithPreferences(candidates) {
  return candidates.map(c => ({
    ...c,
    _score: (c.match_score||0) + animationBoost(c) + upTargetBoost(c) + sequelLeadBoost(c)
  })).sort((a,b) => b._score - a._score);
}
function ensureAnimationSeat(candidates) {
  const idx = candidates.findIndex(c => isAnimation(c) && c._score !== undefined);
  if (idx > 2) {
    const anim = candidates.splice(idx, 1)[0];
    candidates.splice(2, 0, anim);
  }
  return candidates;
}

function movieCode(title_en) {
  return (title_en||'').toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,20);
}

// ─── C. 推荐电影 ───────────────────────────
async function stepC(newsData) {
  log('C', '推荐电影（续跑）...');
  state('C');
  const pool = pickNewsList(newsData);

  const prompt = `你是林影频道选片策划。林影讲解英文电影。

【匹配维度（按权重）】
1. 权力结构匹配（政治事件权力运作 → 电影权力结构）
2. 地理/原型匹配（事件发生地 → 电影文化/地理原型）
3. 机制匹配（事件背后机制 → 电影揭示的社会机制）
4. 情绪匹配（事件情绪 → 电影激发的情绪）
5. 符号匹配（标志性意象在事件和电影中的对应）

【每条高优先级新闻 → 1个主推荐 + 2个备选，共输出英文电影】
【新闻视角扩展】除特朗普/美国政治/国际冲突外，也要主动覆盖日本、韩国的政治、社会、文化、产业、外交、娱乐热点。
【硬过滤】气候 / climate 主题不作为今日优先选题方向。
【续作优先规则】若某系列续作即将上映且当下热度高，可优先推荐其前作，作为较高参考方向。
【日韩热点→英文动画桥接词】
- 日本政治/官僚/制度/产业：优先联想《Up》《The Incredibles》《Ratatouille》
- 日本城市/消费/老龄化/家庭代际：优先联想《Up》《Coco》《Inside Out》《Cars》
- 日本动漫/文化输出/IP产业：优先联想《Up》《Ratatouille》《Monsters, Inc.》《Cars》
- 韩国财阀/阶层/就业/教育竞争：优先联想《Up》《Inside Out》《Ratatouille》
- 韩国娱乐/K-pop/偶像/舆论：优先联想《Sing》《Up》《Inside Out》
- 韩国外交/安全/社会事件：在匹配度接近时，优先保留《Up》或其他英文动画片作为备选或主推

【高优先级新闻池（必须全部输出推荐）】
${pool.filter(n=>n.priorityScore>=1.2).slice(0,30).map((n,i)=>`[${n.priority}][${n.platform}] ${n.title}
  Score:${((n.sc||n.score||0)*100).toFixed(0)}% 原因:${n.reason||n.today_reason||'无'}
  标签:${[...(n.tags?.cat||[]),...(n.tags?.con||[])].join('|')||'其他'}`).join('\n\n')}

【英文电影推荐池】
疯狂动物城/飞屋环游记/寻梦环游记/心灵奇旅/超人特工队/美食总动员/赛车总动员/怪兽电力公司/功夫熊猫/驯龙高手/怪物史瑞克/疯狂原始人/海洋奇缘/冰雪奇缘/小丑/寄生虫/饥饿游戏/疯狂麦克斯/至暗时刻/血战钢铁岭/国王的演讲

【压缩要求】
- 最多返回 3 条 news recommendation
- 每条只允许 1 个 primary + 1 个 backup
- match_logic 最多 18 个字
- match_dimensions 最多 2 个
- 严禁输出解释文字、markdown、分析段落

【输出格式】（只JSON）
{
  "recommendations": [
    {
      "news_title":"新闻标题","news_priority":"TRUMP|US_POLITICS|INT_CONFLICT|SANCTIONS|DIPLOMATIC|EAST_ASIA",
      "primary":{"movie_title_cn":"中文","movie_title_en":"EN","year":年份,"studio":"公司","match_logic":"一句话","match_dimensions":["维度"],"match_score":0.85},
      "backups":[
        {"movie_title_cn":"中文","movie_title_en":"EN","year":年份,"match_logic":"一句话","match_dimensions":["维度"],"match_score":0.70}
      ]
    }
  ]
}`;

  const raw = await agent(prompt, 'C-recommend', 5000);
  sp('movie_recommend', 'raw.json', raw);
  const parsed = parseJSON(raw);
  const recs = parsed?.recommendations || [];

  const poolMap = new Map();
  for (const rec of recs) {
    for (const m of [rec.primary, ...(rec.backups||[])]) {
      if (!m?.movie_title_en) continue;
      if (!poolMap.has(m.movie_title_en) || poolMap.get(m.movie_title_en).match_score < (m.match_score||0)) {
        poolMap.set(m.movie_title_en, { ...m, source_news: rec.news_title, source_priority: rec.news_priority });
      }
    }
  }
  var candidates = Array.from(poolMap.values()).sort((a,b) => (b.match_score||0)-(a.match_score||0));
  candidates = ensureAnimationSeat(sortCandidatesWithPreferences(candidates));
  sp('movie_candidates', 'pool.json', candidates);
  log('C', `✅ 候选池：${candidates.length}部`);
  return candidates;
}

// ─── D. 选深研对象 ────────────────────────
async function stepD(candidates) {
  log('D', '选深研对象...');
  state('D');
  const exclusions = loadExclusions();

  const prompt = `你是林影频道总编辑。从候选池选最多3部英文电影做深度研究。

【选择标准】
1. 与高优先级新闻（Trump/美国政治/国际冲突）匹配度
2. 是否有潜力吸附更多相关新闻
3. 是否能长出多个不同角度
4. 越研究是否越值得做

【候选池（按匹配度排序）】
${candidates.slice(0,15).map((c,i)=>`${i+1}. 《${c.movie_title_cn}》（${c.movie_title_en}，${c.year||2016}）
   来自: ${c.source_news?.slice(0,50)} [${c.source_priority}]
   匹配分: ${((c.match_score||0)*100).toFixed(0)}%  维度:${(c.match_dimensions||[]).join('、')}`).join('\n\n')}

【输出格式】（只JSON）
{
  "selected": [
    {"rank":1,"movie_title_cn":"中文","movie_title_en":"EN","year":年份,"studio":"公司",
     "source_news":"来自新闻","match_dimensions":["维度"],"match_score":0.85,
     "depth_potential":"研究潜力说明","confidence":"HIGH|MEDIUM|LOW"}
  ],
  "not_selected":[{"movie_title_en":"EN","reason":"未选原因"}]
}`;

  const raw = await agent(prompt, 'D-select', 4000);
  sp('movie_candidates', 'select_raw.json', raw);
  const parsed = parseJSON(raw);

  let selected;
  if (parsed?.selected?.length) {
    selected = parsed.selected.slice(0, MOVIE_DEEP).map((m,i)=>({...m, rank:i+1}));
  } else {
    selected = candidates.slice(0, MOVIE_DEEP).map((c,i)=>({...c, rank:i+1, studio:c.studio||'', depth_potential:'默认候选', confidence:'MEDIUM'}));
  }

  var movies = [];
  for (const s of selected) {
    const hit = isExcludedMovie(s, exclusions);
    if (hit) { log('D', `⛔ ${s.movie_title_en} 已排除: ${hit}`); continue; }
    movies.push(s);
  }
  if (movies.length) sp('movie_candidates', 'selected.json', movies);
  log('D', `✅ 深研对象：${movies.map(m=>m.movie_title_cn).join(' / ')}`);
  return movies;
}

function runWorkflowMaster(args, label) {
  return new Promise((resolve, reject) => {
    const wf = spawn('node', [path.join(BASE, 'scripts/linying_workflow/workflow_master.js')].concat(args), { cwd: BASE });
    wf.stdout.on('data', d => process.stdout.write(d));
    wf.stderr.on('data', d => process.stderr.write(d));
    wf.on('error', reject);
    wf.on('close', code => {
      if (code === 0) {
        log('RESUME', `✅ workflow_master ${label} 完成`);
        resolve();
      } else {
        reject(new Error(`workflow_master ${label} 退出码: ${code}`));
      }
    });
  });
}

// ─── Main: load annotated news + run C→D→E→F→G→H ─────────────────────────
async function main() {
  log('RESUME', `=== 续跑开始：${TODAY} ===`);

  // Load today's annotated news (from step B output)
  const annotatedPath = `${STAGES}/news_priority/annotated.json`;
  if (!exists(annotatedPath)) {
    log('ERROR', 'annotated.json 不存在，需先完成步骤 A+B');
    return;
  }
  const newsData = readJson(annotatedPath);
  log('RESUME', `加载 annotated.json: ${(newsData.news||[]).length} 条新闻`);

  // 为避免续跑逻辑和主流程分叉，C→D 也直接交给 workflow_master。
  await runWorkflowMaster(['--skip-fetch', '--stop-after', 'D', '--news-data', annotatedPath], 'C-D');

  const candidatePath = `${STAGES}/movie_candidates/pool.json`;
  const selectedPath = `${STAGES}/movie_candidates/selected.json`;
  const candidateKept = exists(candidatePath) ? readJson(candidatePath) : [];
  const movies = exists(selectedPath) ? readJson(selectedPath) : [];

  if (!movies.length) {
    log('MASTER', '⛔ 无深研对象');
    push('⚠️ 林影研报 05:00：无深研对象，终止');
    return;
  }

  log('RESUME', `🎬 深研对象：${movies.map(m=>m.movie_title_cn).join(', ')}`);
  push(`🎬 林影研报续跑：深研对象 ${movies.map(m=>m.movie_title_cn).join(', ')}，开始深研...`);

  await runWorkflowMaster([
    '--resume-after', 'D',
    '--news-data', annotatedPath,
    '--movies', JSON.stringify(movies),
    '--candidates', JSON.stringify(candidateKept)
  ], 'E-H');
}

main().catch(e => { console.error('❌', e.message); state('ERROR', {error: e.message}); });
