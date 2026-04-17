#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const WORKSPACE = path.resolve(__dirname, '../..');
const DEFAULT_PRO_WRITER_SCRIPT = process.env.LINYING_PRO_WRITER_SCRIPT || 'skills/linying_pro_writer/scripts/gemini_pro_run.js';

function parseArgs(argv) {
  const args = { step: 'all' };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) args.step = rest.shift();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function exists(p) { return fs.existsSync(p); }
function now() { return new Date().toISOString(); }
function readJson(p, fallback = null) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function writeJson(p, data) { ensureDir(path.dirname(p)); fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8'); }
function writeText(p, s) { ensureDir(path.dirname(p)); fs.writeFileSync(p, s, 'utf8'); }
function readTextSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }
function resolveBool(v) { return ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase()); }
function shellQuote(s) { return `'${String(s).replace(/'/g, `'"'"'`)}'`; }

const STEP_CONFIG = {
  step1: {
    key: 'step1',
    statusStep: 'step1_fact_skeleton',
    stageDir: 'stage_1_fact_skeleton',
    providerKey: 'stage_1_fact_skeleton',
    requestFile: 'fact_skeleton.request.json',
    dispatchFile: 'fact_skeleton.request.dispatch.json',
    promptFile: 'fact_skeleton.prompt.md',
    mdFile: 'fact_skeleton.md',
    jsonFile: 'fact_skeleton.json'
  },
  step2: {
    key: 'step2',
    statusStep: 'step2_write_package',
    stageDir: 'stage_2_write_package',
    providerKey: 'stage_2_write_package',
    requestFile: null,
    dispatchFile: null,
    promptFile: 'write_package.prompt.md',
    mdFile: 'write_package.md',
    jsonFile: 'write_package.json'
  },
  step3: {
    key: 'step3',
    statusStep: 'step3_plot_script',
    stageDir: 'stage_3_plot_script',
    providerKey: 'stage_3_plot_script',
    requestFile: 'plot_script.request.json',
    dispatchFile: 'plot_script.request.dispatch.json',
    promptFile: 'plot_script.prompt.md',
    mdFile: 'plot_script_v1.md',
    jsonFile: 'plot_script_v1.json'
  }

};
// PRO strict-call states
const STATE_PRO_FAILED     = "PRO_CALL_FAILED";
const STATE_WAITING_MANUAL = "WAITING_MANUAL_PRO_OUTPUT";

function triggerManualFallback(ctx, files, stepKey, errorMessage, retryCount) {
  const stepCfg   = STEP_CONFIG[stepKey];
  const fbDir     = path.join(ctx.root, "manual_fallback");
  let inputFiles  = [];
  if (stepKey === "step1") {
    inputFiles = fs.readdirSync(ctx.inputDir)
      .filter(n => n !== "movie_meta.json")
      .map(n => path.join(ctx.inputDir, n));
  } else {
    inputFiles = [files.jsonFile];
  }
  const errorMsg  = String(errorMessage).slice(0, 500);
  const startedAt = (function() {
    try { return JSON.parse(fs.readFileSync(files.runLog, "utf8")).started_at || new Date().toISOString(); }
    catch { return new Date().toISOString(); }
  })();
  const argsList = [
    fbDir, stepCfg.statusStep, ctx.movieCode, ctx.date,
    "--prompt_file", files.promptFile,
    "--input_files", JSON.stringify(inputFiles),
    "--output_md",   files.mdFile,
    "--output_json", files.jsonFile,
    "--error_message", errorMsg,
    "--retry_count", String(retryCount),
    "--provider_script", DEFAULT_PRO_WRITER_SCRIPT
  ];
  const safeArgs = argsList.map(a => {
    const s = String(a);
    return (s.includes(" ") || s.includes("'") || s.includes("\n")) ? JSON.stringify(s) : s;
  });
  try {
    const sp = path.join(ctx.workspace, "scripts/plot_pipeline/manual_fallback_generator.js");
    const out = execSync("node " + sp + " " + safeArgs.join(" "),
      { cwd: ctx.workspace, encoding: "utf8", timeout: 30 });
    console.error("[manual_fallback] generated OK");
  } catch(e) { console.error("[manual_fallback] generator failed:", e.message); }
  updateStatus(ctx, {
    status: STATE_WAITING_MANUAL,
    current_step: stepCfg.statusStep,
    can_resume: true,
    last_completed_step: computeLastCompletedStep(ctx),
    error: { step: stepKey, message: errorMsg, type: STATE_PRO_FAILED },
    output_paths: collectOutputPaths(ctx),
    next_action: "PRO_CALL_FAILED: 手工模式已触发. " +
      "阅读 " + fbDir + "/manual_call_instructions.md, " +
      "完成后运行: node scripts/plot_pipeline/run.js resume " +
      "--movie_code " + ctx.movieCode + " --date " + ctx.date
  });
  try {
    const log = JSON.parse(fs.readFileSync(files.runLog, "utf8"));
    Object.assign(log, {
      provider: "linying_pro_writer",
      retry_count: retryCount,
      error_message: errorMsg,
      manual_fallback_triggered: true,
      repair_ticket_path: path.join(fbDir, "repair_ticket.md"),
      status: STATE_PRO_FAILED,
      started_at: startedAt,
      failed_at: new Date().toISOString()
    });
    fs.writeFileSync(files.runLog, JSON.stringify(log, null, 2), "utf8");
  } catch(e) { console.error("[manual_fallback] run_log update failed:", e.message); }
  console.error("\n[PRO_CALL_FAILED] " + stepCfg.statusStep + " after " + retryCount + " retries");
  console.error("  手工调用包: " + fbDir);
  console.error("  报修单: " + path.join(fbDir, "repair_ticket.md"));
}

function callProWithRetry(ctx, files, stepKey) {
  const stepCfg    = STEP_CONFIG[stepKey];
  const provConfig = ctx.providers[stepCfg.providerKey];
  const maxRetries = provConfig.retry ?? 1;
  let attempt = 0;
  let lastError = null;
  while (attempt <= maxRetries) {
    attempt++;
    try {
      const done = exists(files.jsonFile) && exists(files.mdFile);
      if (done) return { ok: true, attempt, cache_hit: false };
      lastError = new Error("output_not_ready");
    } catch(err) { lastError = err; }
    console.error("[PRO] attempt " + attempt + " output not ready");
    if (attempt > maxRetries) break;
  }
  triggerManualFallback(ctx, files, stepKey, lastError?.message || "unknown_error", attempt - 1);
  return { ok: false, attempt, manual_fallback: true };
}


function initLayout(root) {
  ensureDir(root);
  ['input', 'stage_1_fact_skeleton', 'stage_2_write_package', 'stage_3_plot_script', 'exports'].forEach(d => ensureDir(path.join(root, d)));
}

function copyIfExists(src, dest) {
  if (!exists(src)) return false;
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return true;
}

function appendHistoryCopy(src, historyDir, filename) {
  if (!exists(src)) return false;
  ensureDir(historyDir);
  fs.copyFileSync(src, path.join(historyDir, filename));
  return true;
}

function listInputFiles(inputDir) {
  return fs.readdirSync(inputDir)
    .filter(name => name !== 'movie_meta.json')
    .map(name => path.join(inputDir, name))
    .filter(p => fs.statSync(p).isFile())
    .sort();
}

function normalizeMovieMeta(movieMeta, movieCode) {
  return {
    movie_code: movieMeta.movie_code || movieCode,
    title_cn: movieMeta.title_cn || '',
    title_en: movieMeta.title_en || '',
    year: movieMeta.year || null,
    genre: Array.isArray(movieMeta.genre) ? movieMeta.genre : [],
    is_animation: !!movieMeta.is_animation
  };
}

function buildStep1Prompt(movieMeta, sourceFiles) {
  return `请基于我提供的多份材料，先不要写成稿，只整理出这部电影的【剧情事实骨架】。\n\n目标：\n1. 提炼稳定事实\n2. 尽量遵循电影原本的叙事顺序\n3. 标出来源冲突和不确定点\n4. 为后续生成剧情讲解稿做准备\n\n要求：\n1. 不写点评，不写主题分析，不写影评判断\n2. 优先吸收多个来源交叉一致的信息\n3. 如果不同来源对情节、顺序、动机、人物关系有冲突，要单独列出\n4. 不要脑补，不要把推测写成事实\n5. 尽量完整覆盖关键剧情，不要只写大纲\n\n请按以下格式输出：\n\n【影片基础信息】\n- 片名：\n- 年份：\n- 类型：\n- 是否动画：\n\n【主要角色】\n- ...\n\n【剧情时间顺序骨架】\n1. ...\n2. ...\n3. ...\n\n【关键剧情节点】\n- ...\n\n【不能遗漏的信息】\n- ...\n\n【来源冲突与不确定点】\n- ...\n\n【写作约束建议】\n- 哪些地方容易写错：\n- 哪些地方容易漏：\n- 哪些地方需要保守表述：\n\n电影基础信息：\n${JSON.stringify(movieMeta, null, 2)}\n\n参考材料文件：\n${sourceFiles.map(x => '- ' + path.basename(x)).join('\n')}`;
}

function buildStep3Prompt(step1Json, step2Json) {
  return `现在请基于我提供的【剧情事实骨架】和【写稿包】，写一篇只包含“电影剧情讲解”的完整口播稿。\n\n你的首要依据是我提供的【剧情事实骨架】与【写稿包】。\n除非我额外附上的“冲突校验材料”明确推翻，否则不要偏离这两份材料。\n\n任务目标：\n- 只写剧情，不写点评\n- 尽量保持电影原本的叙事顺序\n- 尽量不遗漏关键剧情和细节\n- 保证原创度高、低抄袭风险\n- 保证正文约 4000~5000 字\n- 适合 10~15 分钟口播\n\n写作要求：\n1. 不要重新模仿任何原始参考稿的句式和结构\n2. 以剧情事实骨架和写稿包为基础，从头原创写作\n3. 口语化、顺滑、有推进感\n4. 不写影评式判断，不上价值\n5. 优先保留主线推进、人物目标变化、关键转折、误会、危机、高潮和结局\n6. 如果某个点在骨架里被标记为不确定，请在【事实风险提示】中提示，并在正文里采用保守表达\n7. 不要为了悬念故意打乱叙事顺序\n8. 如果篇幅需要压缩，优先删减重复桥段和次要装饰细节，不要删掉关键逻辑节点\n\n请严格按以下格式输出：\n\n【事实风险提示】\n- ...\n- ...\n\n【剧情讲解脚本】\n（直接输出完整成稿，控制在 4000~5000 字左右）\n\n剧情事实骨架(JSON):\n${JSON.stringify(step1Json, null, 2)}\n\n写稿包(JSON):\n${JSON.stringify(step2Json, null, 2)}`;
}

function isCompleteFactSkeleton(json) {
  return !!(
    json && json.movie_code && json.movie_meta &&
    Array.isArray(json.characters) &&
    Array.isArray(json.timeline_skeleton) &&
    Array.isArray(json.key_nodes) &&
    json.must_keep && Array.isArray(json.must_keep.relations) &&
    Array.isArray(json.must_keep.motives) &&
    Array.isArray(json.must_keep.turning_points) &&
    Array.isArray(json.must_keep.ending_info) &&
    Array.isArray(json.conflicts_uncertainties) &&
    json.writing_constraints &&
    Array.isArray(json.writing_constraints.easy_to_get_wrong) &&
    Array.isArray(json.writing_constraints.easy_to_miss) &&
    Array.isArray(json.writing_constraints.need_conservative_wording)
  );
}

function isCompleteWritePackage(json) {
  return !!(
    json && json.movie_code && json.task_definition &&
    Array.isArray(json.recommended_order) &&
    Array.isArray(json.must_keep_nodes) &&
    Array.isArray(json.compressible_parts) &&
    Array.isArray(json.high_risk_facts) &&
    typeof json.prompt_for_step_3 === 'string' && json.prompt_for_step_3.trim()
  );
}

function isCompletePlotScript(json) {
  return !!(
    json && json.movie_code &&
    Array.isArray(json.fact_risk_notes) &&
    typeof json.script_text === 'string' && json.script_text.trim() &&
    typeof json.word_count === 'number' &&
    typeof json.estimated_reading_minutes === 'number' &&
    json.status === 'done'
  );
}

function parseStepOutput(stepKey, jsonPath) {
  const json = readJson(jsonPath, null);
  if (stepKey === 'step1') return isCompleteFactSkeleton(json);
  if (stepKey === 'step2') return isCompleteWritePackage(json);
  if (stepKey === 'step3') return isCompletePlotScript(json);
  return false;
}

function statusBase(ctx) {
  return {
    status: 'running',
    current_step: null,
    movie_code: ctx.movieCode,
    date: ctx.date,
    input_dir: ctx.inputDir,
    started_at: ctx.runStartedAt,
    updated_at: now(),
    can_resume: true,
    last_completed_step: null,
    error: null,
    output_paths: {},
    next_action: 'initializing'
  };
}

function updateStatus(ctx, patch) {
  const cur = readJson(ctx.statusFile, statusBase(ctx)) || statusBase(ctx);
  const next = {
    ...statusBase(ctx),
    ...cur,
    ...patch,
    updated_at: now()
  };
  writeJson(ctx.statusFile, next);
  return next;
}

function stepFileMap(ctx, stepKey) {
  const cfg = STEP_CONFIG[stepKey];
  const dir = path.join(ctx.root, cfg.stageDir);
  return {
    dir,
    runLog: path.join(dir, 'run_log.json'),
    promptFile: cfg.promptFile ? path.join(dir, cfg.promptFile) : null,
    requestFile: cfg.requestFile ? path.join(dir, cfg.requestFile) : null,
    dispatchFile: cfg.dispatchFile ? path.join(dir, cfg.dispatchFile) : null,
    mdFile: path.join(dir, cfg.mdFile),
    jsonFile: path.join(dir, cfg.jsonFile)
  };
}

function collectOutputPaths(ctx) {
  const s1 = stepFileMap(ctx, 'step1');
  const s2 = stepFileMap(ctx, 'step2');
  const s3 = stepFileMap(ctx, 'step3');
  return {
    step1: { markdown: exists(s1.mdFile) ? s1.mdFile : null, json: exists(s1.jsonFile) ? s1.jsonFile : null },
    step2: { markdown: exists(s2.mdFile) ? s2.mdFile : null, json: exists(s2.jsonFile) ? s2.jsonFile : null },
    step3: { markdown: exists(s3.mdFile) ? s3.mdFile : null, json: exists(s3.jsonFile) ? s3.jsonFile : null },
    exports: {
      markdown: exists(ctx.exportMd) ? ctx.exportMd : null,
      json: exists(ctx.exportJson) ? ctx.exportJson : null
    }
  };
}

function computeLastCompletedStep(ctx) {
  if (parseStepOutput('step3', stepFileMap(ctx, 'step3').jsonFile)) return 'step3';
  if (parseStepOutput('step2', stepFileMap(ctx, 'step2').jsonFile)) return 'step2';
  if (parseStepOutput('step1', stepFileMap(ctx, 'step1').jsonFile)) return 'step1';
  return null;
}

function buildNextAction(ctx) {
  const s1 = stepFileMap(ctx, 'step1');
  const s2 = stepFileMap(ctx, 'step2');
  const s3 = stepFileMap(ctx, 'step3');
  const s1Done = parseStepOutput('step1', s1.jsonFile);
  const s2Done = parseStepOutput('step2', s2.jsonFile);
  const s3Done = parseStepOutput('step3', s3.jsonFile);
  const s1Log = readJson(s1.runLog, null);
  const s3Log = readJson(s3.runLog, null);
  const exportReady = exists(ctx.exportMd) && exists(ctx.exportJson);
  if (!s1Done) {
    if (s1Log && s1Log.status === 'request_prepared' && s1.dispatchFile) return `dispatch provider using ${s1.dispatchFile}`;
    return 'run step1';
  }
  if (!s2Done) return 'run step2';
  if (!s3Done) {
    if (s3Log && s3Log.status === 'request_prepared' && s3.dispatchFile) return `dispatch provider using ${s3.dispatchFile}`;
    return 'run step3';
  }
  if (!exportReady) return 're-export step3 outputs';
  return 'none';
}

function writeRunLog(file, payload) {
  writeJson(file, payload);
}

function baseRunLog(ctx, stepKey, provider, files, inputs = []) {
  return {
    step: STEP_CONFIG[stepKey].statusStep,
    provider,
    started_at: now(),
    ended_at: null,
    duration_ms: null,
    exit_code: null,
    cache_hit: false,
    inputs,
    outputs: [],
    request_file: files.requestFile,
    dispatch_file: files.dispatchFile,
    status: 'running',
    error: null
  };
}

function finalizeRunLog(file, log, patch = {}) {
  const ended = now();
  const started = new Date(log.started_at).getTime();
  const finished = new Date(ended).getTime();
  const next = {
    ...log,
    ended_at: ended,
    duration_ms: Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : null,
    ...patch
  };
  writeRunLog(file, next);
  return next;
}

function updateStatusForStepStart(ctx, stepKey) {
  updateStatus(ctx, {
    status: 'running',
    current_step: STEP_CONFIG[stepKey].statusStep,
    can_resume: true,
    error: null,
    output_paths: collectOutputPaths(ctx),
    last_completed_step: computeLastCompletedStep(ctx),
    next_action: `execute ${stepKey}`
  });
}

function updateStatusAfterStep(ctx, stepKey, result) {
  const lastCompleted = computeLastCompletedStep(ctx);
  const isDone = exists(ctx.exportMd) && exists(ctx.exportJson) && parseStepOutput('step3', stepFileMap(ctx, 'step3').jsonFile);
  const status = result.status === 'failed' ? 'failed' : (isDone ? 'done' : 'ready_for_next');
  const canResume = status !== 'failed' || stepKey !== 'step1' ? true : true;
  const nextAction = status === 'failed'
    ? result.next_action || `retry ${stepKey}`
    : buildNextAction(ctx);
  updateStatus(ctx, {
    status,
    current_step: STEP_CONFIG[stepKey].statusStep,
    can_resume: canResume,
    last_completed_step: lastCompleted,
    error: result.error || null,
    output_paths: collectOutputPaths(ctx),
    next_action: nextAction
  });
}

function maybeInjectFailure(stepKey) {
  const failTarget = process.env.PLOT_PIPELINE_FAIL_STEP;
  if (failTarget && failTarget === stepKey) throw new Error(`Injected failure for ${stepKey}`);
}

function generateMockFactSkeleton(ctx) {
  const sources = listInputFiles(ctx.inputDir).map(p => ({ file: path.basename(p), text: readTextSafe(p) }));
  const combined = sources.map(x => x.text).join('\n');
  const title = ctx.movieMeta.title_cn || ctx.movieMeta.title_en || ctx.movieCode;
  const skeleton = {
    movie_code: ctx.movieCode,
    movie_meta: normalizeMovieMeta(ctx.movieMeta, ctx.movieCode),
    characters: [
      { name: '卡尔', description: `${title} 的核心主角，童年迷恋探险，成年后与艾丽共同生活。` },
      { name: '艾丽', description: '卡尔最重要的人生伴侣，她的离世构成剧情关键转折。' }
    ],
    timeline_skeleton: [
      { order: 1, event: '童年动机', description: '卡尔小时候就对探险产生强烈迷恋。' },
      { order: 2, event: '婚姻建立', description: '卡尔长大后与艾丽结婚，进入共同生活。' },
      { order: 3, event: '共同人生', description: '影片前半段集中展现两人共同度过的一生。' },
      { order: 4, event: '现实断裂', description: '艾丽去世，卡尔转入孤独生活。' },
      { order: 5, event: '飞屋冒险', description: '后半段由飞屋冒险推动剧情继续前进。' },
      { order: 6, event: '情感收束', description: '卡尔通过冒险逐步完成情感放下。' }
    ],
    key_nodes: [
      { node: '童年迷恋探险', description: '解释卡尔后续行动的深层动机。' },
      { node: '与艾丽共度一生', description: '构成情感主线基础。' },
      { node: '艾丽离世', description: '推动主角从静态生活进入冒险。' },
      { node: '飞屋冒险与放下', description: '后半段剧情和主角完成情感变化的核心。' }
    ],
    must_keep: {
      relations: ['卡尔与艾丽是一对共同生活多年的伴侣。'],
      motives: ['卡尔童年对探险的迷恋是后续行动的重要动机。'],
      turning_points: ['艾丽去世。', '飞屋冒险开启。'],
      ending_info: ['卡尔在冒险过程中逐步完成情感上的放下。']
    },
    conflicts_uncertainties: [
      { type: '材料范围限制', detail: '当前 mock 验收仅基于输入目录中的参考材料提炼，不主动补入外部剧情细节。' },
      { type: '保守表述', detail: combined.includes('飞屋') ? '已确认存在飞屋冒险，但不扩写未提供的具体配角与地理细节。' : '若输入未明确提及飞屋冒险细节，则保持概括层描述。' }
    ],
    writing_constraints: {
      easy_to_get_wrong: ['不要脑补输入材料之外的配角、反派或地理目的地。'],
      easy_to_miss: ['不要遗漏卡尔童年探险动机与艾丽离世这两个核心节点。'],
      need_conservative_wording: ['对输入中未给出的具体桥段使用保守表述。']
    }
  };
  const md = [
    '【影片基础信息】',
    `- 片名：${title}`,
    `- 年份：${ctx.movieMeta.year || ''}`,
    `- 类型：${(ctx.movieMeta.genre || []).join(' / ')}`,
    `- 是否动画：${ctx.movieMeta.is_animation ? '是' : '否'}`,
    '', '【主要角色】',
    ...skeleton.characters.map(x => `- ${x.name}：${x.description}`),
    '', '【剧情时间顺序骨架】',
    ...skeleton.timeline_skeleton.map(x => `${x.order}. ${x.event}：${x.description}`),
    '', '【关键剧情节点】',
    ...skeleton.key_nodes.map(x => `- ${x.node}：${x.description}`),
    '', '【不能遗漏的信息】',
    ...skeleton.must_keep.turning_points.map(x => `- ${x}`),
    '', '【来源冲突与不确定点】',
    ...skeleton.conflicts_uncertainties.map(x => `- ${x.type}：${x.detail}`),
    '', '【写作约束建议】',
    ...skeleton.writing_constraints.easy_to_get_wrong.map(x => `- 容易写错：${x}`),
    ...skeleton.writing_constraints.easy_to_miss.map(x => `- 容易漏：${x}`),
    ...skeleton.writing_constraints.need_conservative_wording.map(x => `- 需保守表述：${x}`)
  ].join('\n');
  return { json: skeleton, md };
}

function generateMockPlotScript(ctx, step1Json, step2Json) {
  const riskNotes = [
    '本次验收采用 mock provider 自动生成成稿，用于验证编排、状态、恢复与导出闭环。',
    '正文只基于 step1 骨架与 step2 写稿包，不补入额外人物与场景细节。'
  ];
  const ordered = (step2Json.recommended_order || []).map((item, idx) => {
    const desc = typeof item === 'string' ? item : `${item.event || `节点${idx + 1}`}：${item.description || ''}`;
    return `第${idx + 1}段，${desc}`;
  });
  const scriptText = [
    `今天要讲的是《${ctx.movieMeta.title_cn || ctx.movieMeta.title_en || ctx.movieCode}》的剧情线。`,
    '故事的起点，是主角卡尔小时候就对探险充满迷恋。这个动机没有立刻兑现，却决定了他后来的人生方向。',
    '长大之后，卡尔与艾丽结婚，两个人一起度过了漫长而普通的一生。影片前半段最重要的不是奇观，而是他们共同生活积累出的情感重量。',
    '随后剧情出现决定性的断裂：艾丽去世，卡尔被迫面对失去伴侣后的孤独。',
    '也正是在这样的处境里，卡尔开启了飞屋冒险。对他来说，这不仅是一次行动上的出发，更像是把过去的执念一并带上路。',
    '接下来的剧情推进，不靠点评，不靠主题分析，而是靠一段段事件把卡尔从停滞状态往前推。',
    ...ordered,
    '当冒险逐步走向终点时，卡尔终于开始理解，真正的纪念不是困在回忆里不动，而是承认失去之后仍然继续往前。',
    '所以这条剧情线最后完成的，不只是一次冒险，更是卡尔对过去情感的松手与收束。'
  ].join('\n\n');
  const json = {
    movie_code: ctx.movieCode,
    fact_risk_notes: riskNotes,
    script_text: scriptText,
    word_count: scriptText.length,
    estimated_reading_minutes: Number((scriptText.length / 330).toFixed(1)),
    status: 'done'
  };
  const md = ['【事实风险提示】', ...riskNotes.map(x => `- ${x}`), '', '【剧情讲解脚本】', scriptText].join('\n');
  return { json, md };
}

function exportOutputs(ctx) {
  const s3 = stepFileMap(ctx, 'step3');
  if (parseStepOutput('step3', s3.jsonFile) && exists(s3.mdFile)) {
    copyIfExists(s3.mdFile, ctx.exportMd);
    copyIfExists(s3.jsonFile, ctx.exportJson);
    copyIfExists(s3.mdFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_plot_script.md'));
    copyIfExists(s3.jsonFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_plot_script.json'));
    appendHistoryCopy(s3.mdFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'history'), `${ctx.date}_plot_script.md`);
    appendHistoryCopy(s3.jsonFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'history'), `${ctx.date}_plot_script.json`);
  }
  const s1 = stepFileMap(ctx, 'step1');
  if (parseStepOutput('step1', s1.jsonFile) && exists(s1.mdFile)) {
    copyIfExists(s1.mdFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_fact_skeleton.md'));
    copyIfExists(s1.jsonFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_fact_skeleton.json'));
    appendHistoryCopy(s1.mdFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'history'), `${ctx.date}_fact_skeleton.md`);
    appendHistoryCopy(s1.jsonFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'history'), `${ctx.date}_fact_skeleton.json`);
  }
  const s2 = stepFileMap(ctx, 'step2');
  if (parseStepOutput('step2', s2.jsonFile) && exists(s2.mdFile)) {
    copyIfExists(s2.mdFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_write_package.md'));
    copyIfExists(s2.jsonFile, path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_write_package.json'));
  }
}

function step1(ctx) {
  const files = stepFileMap(ctx, 'step1');
  updateStatusForStepStart(ctx, 'step1');
  const provider = ctx.providers.stage_1_fact_skeleton.provider;
  const sourceFiles = listInputFiles(ctx.inputDir);
  const log = baseRunLog(ctx, 'step1', provider, files, [path.join(ctx.inputDir, 'movie_meta.json'), ...sourceFiles]);
  writeRunLog(files.runLog, log);
  try {
    maybeInjectFailure('step1');
    const cacheJson = path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_fact_skeleton.json');
    const cacheMd = path.join(ctx.plotLibraryRoot, ctx.movieCode, 'latest_fact_skeleton.md');
    const cached = readJson(cacheJson, null);
    if (!ctx.forceStep1 && isCompleteFactSkeleton(cached) && exists(cacheMd)) {
      copyIfExists(cacheJson, files.jsonFile);
      copyIfExists(cacheMd, files.mdFile);
      finalizeRunLog(files.runLog, log, {
        exit_code: 0,
        cache_hit: true,
        outputs: [files.jsonFile, files.mdFile],
        status: 'done',
        error: null
      });
      exportOutputs(ctx);
      updateStatusAfterStep(ctx, 'step1', { status: 'done', error: null, next_action: buildNextAction(ctx) });
      return;
    }

    const prompt = buildStep1Prompt(ctx.movieMeta, sourceFiles);
    const request = {
      step: STEP_CONFIG.step1.statusStep,
      provider,
      fallback: ctx.providers.stage_1_fact_skeleton.fallback,
      movie_code: ctx.movieCode,
      attachments: sourceFiles,
      prompt_file: files.promptFile,
      output_markdown: files.mdFile,
      output_json: files.jsonFile,
      retry: ctx.providers.stage_1_fact_skeleton.retry,
      schema: {
        movie_code: '', movie_meta: {}, characters: [], timeline_skeleton: [], key_nodes: [],
        must_keep: { relations: [], motives: [], turning_points: [], ending_info: [] }, conflicts_uncertainties: [],
        writing_constraints: { easy_to_get_wrong: [], easy_to_miss: [], need_conservative_wording: [] }
      }
    };
    writeText(files.promptFile, prompt);
    writeJson(files.requestFile, request);
    writeJson(files.dispatchFile, {
      provider: 'linying_pro_writer',
      entry_script: 'scripts/plot_pipeline/provider_linying_pro_writer.js',
      request_file: files.requestFile
    });

    // PRO strict call (no silent fallback)
    if (ctx.providers.stage_1_fact_skeleton.provider === "linying_pro_writer") {
      const r1 = callProWithRetry(ctx, files, "step1");
      if (!r1.ok) { updateStatusAfterStep(ctx, "step1", { status: STATE_WAITING_MANUAL, error: { step: "step1", message: "PRO_CALL_FAILED" } }); return; }
    }

    if (ctx.mockProvider) {
      const mock = generateMockFactSkeleton(ctx);
      writeJson(files.jsonFile, mock.json);
      writeText(files.mdFile, mock.md);
      finalizeRunLog(files.runLog, log, {
        exit_code: 0,
        cache_hit: false,
        outputs: [files.promptFile, files.requestFile, files.dispatchFile, files.mdFile, files.jsonFile],
        status: 'done',
        error: null
      });
      exportOutputs(ctx);
      updateStatusAfterStep(ctx, 'step1', { status: 'done', error: null });
      return;
    }

    const outputReady = parseStepOutput('step1', files.jsonFile) && exists(files.mdFile);
    finalizeRunLog(files.runLog, log, {
      exit_code: outputReady ? 0 : 0,
      outputs: outputReady ? [files.promptFile, files.requestFile, files.dispatchFile, files.mdFile, files.jsonFile] : [files.promptFile, files.requestFile, files.dispatchFile],
      status: outputReady ? 'done' : 'request_prepared',
      error: null
    });
    exportOutputs(ctx);
    updateStatusAfterStep(ctx, 'step1', {
      status: outputReady ? 'done' : 'request_prepared',
      error: null,
      next_action: outputReady ? buildNextAction(ctx) : `dispatch provider using ${files.dispatchFile}`
    });
  } catch (error) {
    finalizeRunLog(files.runLog, log, {
      exit_code: 1,
      outputs: [files.promptFile, files.requestFile, files.dispatchFile].filter(Boolean).filter(exists),
      status: 'failed',
      error: { message: error.message }
    });
    updateStatusAfterStep(ctx, 'step1', { status: 'failed', error: { step: 'step1', message: error.message }, next_action: 'retry step1 after fixing input or provider' });
    throw error;
  }
}

function step2(ctx) {
  const files = stepFileMap(ctx, 'step2');
  updateStatusForStepStart(ctx, 'step2');
  const provider = ctx.providers.stage_2_write_package.provider;
  const log = baseRunLog(ctx, 'step2', provider, files, [stepFileMap(ctx, 'step1').jsonFile]);
  writeRunLog(files.runLog, log);
  try {
    maybeInjectFailure('step2');
    const skeleton = readJson(stepFileMap(ctx, 'step1').jsonFile, null);
    if (!isCompleteFactSkeleton(skeleton)) throw new Error(`step2 requires complete fact_skeleton.json: ${stepFileMap(ctx, 'step1').jsonFile}`);
    const taskDefinition = {
      goal: '生成一版只包含剧情讲解的原创口播稿',
      style: ['口语化', '推进感强', '只写剧情', '不写点评'],
      word_count: '4000-5000',
      time_order: 'keep_original_as_much_as_possible',
      completeness: 'high'
    };
    const writePackage = {
      movie_code: ctx.movieCode,
      task_definition: taskDefinition,
      recommended_order: skeleton.timeline_skeleton || [],
      must_keep_nodes: skeleton.key_nodes || [],
      compressible_parts: skeleton.must_keep?.relations || [],
      high_risk_facts: skeleton.conflicts_uncertainties || [],
      prompt_for_step_3: ''
    };
    writePackage.prompt_for_step_3 = buildStep3Prompt(skeleton, writePackage);
    const md = [
      '【写稿任务定义】',
      `- 这次稿件的目标：${taskDefinition.goal}`,
      `- 文体要求：${taskDefinition.style.join(' / ')}`,
      `- 字数要求：${taskDefinition.word_count}`,
      `- 顺序要求：${taskDefinition.time_order}`,
      `- 完整度要求：${taskDefinition.completeness}`,
      '', '【推荐叙事顺序】', ...(writePackage.recommended_order || []).map((x, i) => `${i + 1}. ${typeof x === 'string' ? x : JSON.stringify(x)}`),
      '', '【必须保留的剧情节点】', ...(writePackage.must_keep_nodes || []).map(x => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`),
      '', '【可压缩部分】', ...(writePackage.compressible_parts || []).map(x => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`),
      '', '【高风险事实点】', ...(writePackage.high_risk_facts || []).map(x => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`),
      '', '【第二次写稿专用Prompt】', writePackage.prompt_for_step_3
    ].join('\n');
    writeText(files.promptFile, 'Step 2 is generated locally from fact_skeleton.json');
    writeText(files.mdFile, md);
    writeJson(files.jsonFile, writePackage);
    finalizeRunLog(files.runLog, log, {
      exit_code: 0,
      outputs: [files.promptFile, files.mdFile, files.jsonFile],
      status: 'done',
      error: null
    });
    exportOutputs(ctx);
    updateStatusAfterStep(ctx, 'step2', { status: 'done', error: null });
  } catch (error) {
    finalizeRunLog(files.runLog, log, {
      exit_code: 1,
      outputs: [files.promptFile, files.mdFile, files.jsonFile].filter(exists),
      status: 'failed',
      error: { message: error.message }
    });
    updateStatusAfterStep(ctx, 'step2', { status: 'failed', error: { step: 'step2', message: error.message }, next_action: 'retry step2 after ensuring step1 output is complete' });
    throw error;
  }
}

function step3(ctx) {
  const files = stepFileMap(ctx, 'step3');
  updateStatusForStepStart(ctx, 'step3');
  const provider = ctx.providers.stage_3_plot_script.provider;
  const inputs = [stepFileMap(ctx, 'step1').jsonFile, stepFileMap(ctx, 'step2').jsonFile];
  const log = baseRunLog(ctx, 'step3', provider, files, inputs);
  writeRunLog(files.runLog, log);
  try {
    maybeInjectFailure('step3');
    const step1Json = readJson(stepFileMap(ctx, 'step1').jsonFile, null);
    const step2Json = readJson(stepFileMap(ctx, 'step2').jsonFile, null);
    if (!isCompleteFactSkeleton(step1Json)) throw new Error('step3 requires complete step1 output');
    if (!isCompleteWritePackage(step2Json)) throw new Error('step3 requires complete step2 output');
    const prompt = buildStep3Prompt(step1Json, step2Json);
    const request = {
      step: STEP_CONFIG.step3.statusStep,
      provider,
      fallback: ctx.providers.stage_3_plot_script.fallback,
      movie_code: ctx.movieCode,
      primary_inputs: inputs,
      optional_conflict_inputs: listInputFiles(ctx.inputDir),
      prompt_file: files.promptFile,
      output_markdown: files.mdFile,
      output_json: files.jsonFile,
      retry: ctx.providers.stage_3_plot_script.retry,
      schema: { movie_code: '', fact_risk_notes: [], script_text: '', word_count: 0, estimated_reading_minutes: 0, status: 'done' }
    };
    writeText(files.promptFile, prompt);
    writeJson(files.requestFile, request);
    writeJson(files.dispatchFile, {
      provider: 'linying_pro_writer',
      entry_script: 'scripts/plot_pipeline/provider_linying_pro_writer.js',
      request_file: files.requestFile
    });

    // PRO strict call (no silent fallback)
    if (ctx.providers.stage_3_plot_script.provider === "linying_pro_writer") {
      const r3 = callProWithRetry(ctx, files, "step3");
      if (!r3.ok) { updateStatusAfterStep(ctx, "step3", { status: STATE_WAITING_MANUAL, error: { step: "step3", message: "PRO_CALL_FAILED" } }); return; }
    }

    if (ctx.mockProvider) {
      const mock = generateMockPlotScript(ctx, step1Json, step2Json);
      writeText(files.mdFile, mock.md);
      writeJson(files.jsonFile, mock.json);
      exportOutputs(ctx);
      finalizeRunLog(files.runLog, log, {
        exit_code: 0,
        outputs: [files.promptFile, files.requestFile, files.dispatchFile, files.mdFile, files.jsonFile],
        status: 'done',
        error: null
      });
      updateStatusAfterStep(ctx, 'step3', { status: 'done', error: null });
      return;
    }

    const outputReady = parseStepOutput('step3', files.jsonFile) && exists(files.mdFile);
    exportOutputs(ctx);
    finalizeRunLog(files.runLog, log, {
      exit_code: 0,
      outputs: outputReady ? [files.promptFile, files.requestFile, files.dispatchFile, files.mdFile, files.jsonFile] : [files.promptFile, files.requestFile, files.dispatchFile],
      status: outputReady ? 'done' : 'request_prepared',
      error: null
    });
    updateStatusAfterStep(ctx, 'step3', {
      status: outputReady ? 'done' : 'request_prepared',
      error: null,
      next_action: outputReady ? buildNextAction(ctx) : `dispatch provider using ${files.dispatchFile}`
    });
  } catch (error) {
    finalizeRunLog(files.runLog, log, {
      exit_code: 1,
      outputs: [files.promptFile, files.requestFile, files.dispatchFile, files.mdFile, files.jsonFile].filter(Boolean).filter(exists),
      status: 'failed',
      error: { message: error.message }
    });
    updateStatusAfterStep(ctx, 'step3', { status: 'failed', error: { step: 'step3', message: error.message }, next_action: 'retry step3 after fixing provider output or inputs' });
    throw error;
  }
}

function runSelectedSteps(ctx, selectedStep) {
  if (selectedStep === 'step1') return step1(ctx);
  if (selectedStep === 'step2') return step2(ctx);
  if (selectedStep === 'step3') return step3(ctx);
  step1(ctx);
  if (parseStepOutput('step1', stepFileMap(ctx, 'step1').jsonFile)) step2(ctx);
  if (parseStepOutput('step2', stepFileMap(ctx, 'step2').jsonFile)) step3(ctx);
}

function finalizeOverallStatus(ctx, selectedStep) {
  exportOutputs(ctx);
  const done = exists(ctx.exportMd) && exists(ctx.exportJson) && parseStepOutput('step3', stepFileMap(ctx, 'step3').jsonFile);
  const failedLog = ['step1', 'step2', 'step3'].map(k => readJson(stepFileMap(ctx, k).runLog, null)).find(x => x && x.status === 'failed');
  updateStatus(ctx, {
    status: failedLog ? 'failed' : (done ? 'done' : 'ready_for_next'),
    current_step: selectedStep === 'all' ? STEP_CONFIG.step3.statusStep : STEP_CONFIG[selectedStep].statusStep,
    can_resume: true,
    last_completed_step: computeLastCompletedStep(ctx),
    error: failedLog ? failedLog.error : null,
    output_paths: collectOutputPaths(ctx),
    next_action: failedLog ? `retry ${computeLastCompletedStep(ctx) === 'step1' ? 'step2' : selectedStep}` : buildNextAction(ctx)
  });
}

function main() {
  const rawArgs = parseArgs(process.argv.slice(2));
  // Resume mode: re-run the waiting step
  if (rawArgs.resume) {
    const m = rawArgs.movie_code, d = rawArgs.date;
    const resumeRoot = path.join(WORKSPACE, 'projects/linying/deep_research/plot_pipeline', m, d);
    const st = JSON.parse(fs.readFileSync(path.join(resumeRoot, "status.json"), "utf8"));
    if (st.status !== STATE_WAITING_MANUAL) {
      console.log(JSON.stringify({ ok: true, resumed: false, reason: "not_waiting_manual", status: st.status }));
      return;
    }
    const sm = st.current_step?.match(/step(\d)/);
    rawArgs.step = sm ? "step" + sm[1] : "all";
    rawArgs.input_dir = st.input_dir || path.join(resumeRoot, "input");
    console.error("[resume] WAITING_MANUAL detected, re-running step " + rawArgs.step);
  }

  const args = rawArgs;
  if (!args.movie_code || !args.date || !args.input_dir) {
    console.error('Usage: node scripts/plot_pipeline/run.js [step1|step2|step3] --movie_code <code> --date <YYYY-MM-DD> --input_dir <dir> [--force-step1] [--force-step2] [--force-step3]');
    process.exit(1);
  }

  const workspace = WORKSPACE;
  const movieCode = args.movie_code;
  const root = path.join(workspace, 'projects/linying/deep_research/plot_pipeline', movieCode, args.date);
  const inputDir = path.resolve(args.input_dir);
  initLayout(root);
  const providersPath = path.join(root, 'providers.json');
  const defaultProviders = {
    stage_1_fact_skeleton: { provider: 'linying_pro_writer', fallback: 'default_model', retry: 1 },
    stage_2_write_package: { provider: 'default_model', fallback: null, retry: 0 },
    stage_3_plot_script: { provider: 'linying_pro_writer', fallback: 'default_model', retry: 1 }
  };
  if (!exists(providersPath)) writeJson(providersPath, defaultProviders);
  const ctx = {
    workspace,
    movieCode,
    date: args.date,
    root,
    inputDir,
    statusFile: path.join(root, 'status.json'),
    providers: readJson(providersPath, defaultProviders),
    movieMeta: normalizeMovieMeta(readJson(path.join(inputDir, 'movie_meta.json'), {}), movieCode),
    plotLibraryRoot: path.join(workspace, 'projects/linying/deep_research/plot_library'),
    forceStep1: !!args['force-step1'],
    forceStep2: !!args['force-step2'],
    forceStep3: !!args['force-step3'],
    mockProvider: resolveBool(process.env.PLOT_PIPELINE_MOCK_PROVIDER),
    runStartedAt: now()
  };
  ctx.exportMd = path.join(root, 'exports', `${args.date}_${movieCode}_plot_script.md`);
  ctx.exportJson = path.join(root, 'exports', `${args.date}_${movieCode}_plot_script.json`);

  updateStatus(ctx, {
    status: 'running',
    current_step: args.step === 'all' ? 'pipeline' : STEP_CONFIG[args.step].statusStep,
    next_action: args.step === 'all' ? 'execute all steps in order' : `execute ${args.step}`,
    output_paths: collectOutputPaths(ctx),
    last_completed_step: computeLastCompletedStep(ctx)
  });

  try {
    runSelectedSteps(ctx, args.step);
    finalizeOverallStatus(ctx, args.step);
    const status = readJson(ctx.statusFile, {});
    console.log(JSON.stringify({ ok: true, movie_code: movieCode, root, step: args.step, status: status.status, status_file: ctx.statusFile }, null, 2));
  } catch (error) {
    finalizeOverallStatus(ctx, args.step);
    const status = readJson(ctx.statusFile, {});
    console.error(JSON.stringify({ ok: false, movie_code: movieCode, root, step: args.step, status: status.status, error: error.message, status_file: ctx.statusFile }, null, 2));
    process.exit(1);
  }
}

main();
