#!/usr/bin/env node
/**
 * manual_fallback_generator.js
 * 当 linying_pro_writer 调用失败时，生成手工调用包并写入错误报告。
 *
 * 用法：
 *   node scripts/plot_pipeline/manual_fallback_generator.js <manual_fallback_dir> <step> <movie_code> <date>
 *   --prompt_file <prompt_file>
 *   --input_files <json_arr>   （JSON数组字符串）
 *   --output_md <output_markdown>
 *   --output_json <output_json>
 *   --error_message <error_string>
 *   --retry_count <1|2>
 *   --provider_script <entry_script>
 */
const fs   = require('fs');
const path = require('path');
const DEFAULT_PRO_WRITER_SCRIPT = process.env.LINYING_PRO_WRITER_SCRIPT || 'skills/linying_pro_writer/scripts/gemini_pro_run.js';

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

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function now()       { return new Date().toISOString(); }

function generate(args) {
  const {
    manual_fallback_dir,
    step,                    // 'step1_fact_skeleton' | 'step3_plot_script'
    movie_code,
    date,
    prompt_file,             // absolute path to the final prompt file
    input_files,             // JSON array string
    output_md,               // absolute path
    output_json,             // absolute path
    error_message,
    retry_count = '1',
    provider_script = DEFAULT_PRO_WRITER_SCRIPT
  } = args;

  const retryCount = parseInt(retry_count, 10);
  const stepLabel  = step === 'step1_fact_skeleton' ? 'Step 1：剧情事实骨架提取'
                   : step === 'step3_plot_script'  ? 'Step 3：剧情讲解成稿'
                   : step;
  const shortStep  = step === 'step1_fact_skeleton' ? 'step1'
                   : step === 'step3_plot_script'  ? 'step3'
                   : step;

  let inputs = [];
  try { inputs = JSON.parse(input_files || '[]'); } catch {}

  ensureDir(manual_fallback_dir);

  // ── 1. manual_call_prompt.md ──────────────────────────────────────────────
  const promptContent = fs.existsSync(prompt_file)
    ? fs.readFileSync(prompt_file, 'utf8')
    : `（prompt_file 不存在: ${prompt_file}）\n请手工检查输入材料后生成输出。`;
  fs.writeFileSync(
    path.join(manual_fallback_dir, 'manual_call_prompt.md'),
    promptContent, 'utf8'
  );

  // ── 2. manual_call_inputs.json ───────────────────────────────────────────
  const inputsPayload = {
    prompt_file,
    primary_inputs: inputs,
    output_markdown: output_md,
    output_json: output_json,
    provider_script
  };
  fs.writeFileSync(
    path.join(manual_fallback_dir, 'manual_call_inputs.json'),
    JSON.stringify(inputsPayload, null, 2), 'utf8'
  );

  // ── 3. manual_call_instructions.md ───────────────────────────────────────
  const resumeCmd = `node scripts/plot_pipeline/run.js ${shortStep} --movie_code ${movie_code} --date ${date} --input_dir <INPUT_DIR>`;
  const instructions = [
    `# 手工调用说明`,
    ``,
    `## 故障步骤`,
    `${stepLabel}（${step}）`,
    ``,
    `## 故障时间`,
    `${now()}`,
    ``,
    `## 失败原因`,
    `${error_message}`,
    ``,
    `## 恢复步骤`,
    ``,
    '1. **打开 Gemini**：`https://gemini.google.com`（确认已登录）',
    `2. **上传附件**：将以下文件依次上传为附件（不要合并为单一大包）：`,
    ...inputs.map(f => `   - \`${f}\``),
    ``,
    `3. **发送 Prompt**：将 \`manual_call_prompt.md\` 的全部内容复制粘贴到 Gemini 对话框`,
    `   - 如有额外冲突校验材料，请在 Prompt 末尾附上其完整内容`,
    ``,
    `4. **等待输出**：确认 Gemini 返回的是 JSON + Markdown 两种格式`,
    ``,
    `5. **保存结果**：`,
    `   - Markdown → \`${output_md}\``,
    `   - JSON   → \`${output_json}\``,
    ``,
    `6. **恢复 Workflow**：`,
    `   \`\`\`bash`,
    `   ${resumeCmd}`,
    `   \`\`\``,
    ``,
    `## 关键约束`,
    `- 仅使用本次提供的材料，不要引用任何外部知识`,
    `- 严格按照 JSON Schema 输出（见 manual_call_inputs.json）`,
    `- Markdown 正文约 4000~5000 字（step3）`,
    `- 未登录请先完成登录再继续`,
    ``
  ].join('\n');
  fs.writeFileSync(
    path.join(manual_fallback_dir, 'manual_call_instructions.md'),
    instructions, 'utf8'
  );

  // ── 4. error_report.json ──────────────────────────────────────────────────
  const errorReport = {
    movie_code: movie_code,
    date,
    step,
    provider: 'linying_pro_writer',
    entry_script: provider_script,
    status: 'PRO_CALL_FAILED',
    retry_count: retryCount,
    error_message: String(error_message).slice(0, 500),
    started_at: fs.existsSync(prompt_file)
                 ? now()
                 : null,
    failed_at: now(),
    input_files: inputs,
    expected_output_files: [output_md, output_json],
    manual_fallback_dir,
    recovery_command: resumeCmd,
    run_log_additions: {
      manual_fallback_triggered: true,
      repair_ticket_path: path.join(manual_fallback_dir, 'repair_ticket.md')
    }
  };
  fs.writeFileSync(
    path.join(manual_fallback_dir, 'error_report.json'),
    JSON.stringify(errorReport, null, 2), 'utf8'
  );

  // ── 5. repair_ticket.md ───────────────────────────────────────────────────
  const repairTicket = [
    `# 报修单`,
    ``,
    `| 字段 | 内容 |`,
    `|------|------|`,
    `| 故障步骤 | ${stepLabel} |`,
    `| 故障时间 | ${now()} |`,
    `| 报错信息 | ${error_message.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 300)} |`,
    `| 重试次数 | ${retryCount}（已达上限） |`,
    ``,
    `## 复现方式`,
    ``,
    `1. \`node scripts/plot_pipeline/run.js ${shortStep} --movie_code ${movie_code} --date ${date} --input_dir <DIR>\``,
    `2. 检查 \`run_log.json\` 中 \`manual_fallback_triggered === true\``,
    ``,
    `## 输入文件列表`,
    ...inputs.map(f => `- \`${f}\``),
    ``,
    `## 影响范围`,
    `- \`${output_md}\`（Markdown 稿）`,
    `- \`${output_json}\`（结构化 JSON）`,
    ``,
    `## 建议排查方向`,
    `- 确认 \`${provider_script}\` 脚本是否存在且可执行`,
    `- 确认 Gemini 登录态有效（\`~/.openai-web-profile\`）`,
    `- 检查 Chrome 进程是否残留导致端口占用`,
    `- 查看 \`error_report.json\` 的 \`error_message\` 字段获取具体报错`,
    `- 检查 \`manual_call_prompt.md\` 是否生成完整（判断 prompt 本身是否有问题）`,
    ``,
    `## 附件`,
    `- \`error_report.json\` — 结构化错误报告`,
    `- \`manual_call_prompt.md\` — 当时未能提交的 Prompt`,
    `- \`manual_call_inputs.json\` — 当时的输入文件列表`,
    `- \`manual_call_instructions.md\` — 手工恢复说明`,
    ``
  ].join('\n');
  fs.writeFileSync(
    path.join(manual_fallback_dir, 'repair_ticket.md'),
    repairTicket, 'utf8'
  );

  return {
    manual_fallback_dir,
    error_report: path.join(manual_fallback_dir, 'error_report.json'),
    repair_ticket: path.join(manual_fallback_dir, 'repair_ticket.md')
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const args = parseArgs(process.argv.slice(2));
if (!args.manual_fallback_dir || !args.step || !args.movie_code || !args.date) {
  console.error('Usage: node manual_fallback_generator.js <manual_fallback_dir> <step> <movie_code> <date>\n' +
    '  --prompt_file <path> --input_files <json_arr> --output_md <path> --output_json <path>\n' +
    '  --error_message <string> [--retry_count 1] [--provider_script <path>]');
  process.exit(1);
}
const result = generate(args);
console.log(JSON.stringify({ ok: true, ...result }, null, 2));
