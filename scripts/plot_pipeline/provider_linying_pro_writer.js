#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function writeJson(p, data) { fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8'); }
function now(){ return new Date().toISOString(); }

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.request) {
    console.error('Usage: node scripts/plot_pipeline/provider_linying_pro_writer.js --request <request.json>');
    process.exit(1);
  }
  const reqPath = path.resolve(args.request);
  const req = readJson(reqPath);
  const outDir = path.dirname(reqPath);
  const dispatch = {
    provider: 'linying_pro_writer',
    created_at: now(),
    request_file: reqPath,
    status: 'ready',
    mode: 'manual-subagent-dispatch',
    spawn_template: {
      agentId: 'linying_pro_writer',
      runtime: 'subagent',
      mode: 'run',
      cleanup: 'keep'
    },
    task_prompt: [
      '直接执行，不要先写脚本，不要停在计划阶段。',
      `当前步骤：${req.step}`,
      `movie_code：${req.movie_code}`,
      req.step === 'step1_fact_skeleton' ? '目标：基于全部原始参考材料，产出剧情事实骨架。' : '目标：基于 step1 + step2 产物，产出剧情讲解成稿。',
      '严格使用请求文件中给出的 prompt_file、输入文件、输出文件。',
      '完成后把指定输出文件写满。',
      '没有后续追问就关闭 Gemini 标签页。',
      '如果失败，明确失败步骤。',
      '',
      `请求文件：${reqPath}`,
      `prompt_file：${req.prompt_file}`,
      `输出 markdown：${req.output_markdown}`,
      `输出 json：${req.output_json}`,
      req.attachments ? `附件：${req.attachments.join(', ')}` : '',
      req.primary_inputs ? `首要输入：${req.primary_inputs.join(', ')}` : '',
      req.optional_conflict_inputs ? `冲突校验输入：${req.optional_conflict_inputs.join(', ')}` : ''
    ].filter(Boolean).join('\n')
  };
  const out = path.join(outDir, path.basename(reqPath, '.json') + '.dispatch.json');
  writeJson(out, dispatch);
  console.log(JSON.stringify({ ok: true, dispatch_file: out, request_file: reqPath }, null, 2));
}

main();
