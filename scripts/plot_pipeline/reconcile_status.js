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

function exists(p) { return fs.existsSync(p); }
function now() { return new Date().toISOString(); }
function readJson(p, fallback = null) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function writeJson(p, data) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8'); }

function isCompleteFactSkeleton(json) {
  return !!(json && json.movie_code && json.movie_meta && Array.isArray(json.characters) && Array.isArray(json.timeline_skeleton));
}
function isCompleteWritePackage(json) {
  return !!(json && json.movie_code && json.task_definition && Array.isArray(json.recommended_order) && typeof json.prompt_for_step_3 === 'string');
}
function isCompletePlotScript(json) {
  return !!(json && json.movie_code && Array.isArray(json.fact_risk_notes) && typeof json.script_text === 'string' && json.script_text.trim() && json.status === 'done');
}

function collect(root, date, movieCode) {
  return {
    step1: {
      md: path.join(root, 'stage_1_fact_skeleton', 'fact_skeleton.md'),
      json: path.join(root, 'stage_1_fact_skeleton', 'fact_skeleton.json'),
      runLog: path.join(root, 'stage_1_fact_skeleton', 'run_log.json')
    },
    step2: {
      md: path.join(root, 'stage_2_write_package', 'write_package.md'),
      json: path.join(root, 'stage_2_write_package', 'write_package.json'),
      runLog: path.join(root, 'stage_2_write_package', 'run_log.json')
    },
    step3: {
      md: path.join(root, 'stage_3_plot_script', 'plot_script_v1.md'),
      json: path.join(root, 'stage_3_plot_script', 'plot_script_v1.json'),
      runLog: path.join(root, 'stage_3_plot_script', 'run_log.json')
    },
    exports: {
      md: path.join(root, 'exports', `${date}_${movieCode}_plot_script.md`),
      json: path.join(root, 'exports', `${date}_${movieCode}_plot_script.json`)
    }
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.movie_code || !args.date) {
    console.error('Usage: node scripts/plot_pipeline/reconcile_status.js --movie_code <code> --date <YYYY-MM-DD> [--input_dir <dir>]');
    process.exit(1);
  }

  const workspace = path.resolve(__dirname, '../..');
  const root = path.join(workspace, 'projects/linying/deep_research/plot_pipeline', args.movie_code, args.date);
  const statusFile = path.join(root, 'status.json');
  const current = readJson(statusFile, {});
  const files = collect(root, args.date, args.movie_code);

  const step1Done = exists(files.step1.md) && isCompleteFactSkeleton(readJson(files.step1.json, null));
  const step2Done = exists(files.step2.md) && isCompleteWritePackage(readJson(files.step2.json, null));
  const step3Done = exists(files.step3.md) && isCompletePlotScript(readJson(files.step3.json, null));
  const exportDone = exists(files.exports.md) && exists(files.exports.json);

  let lastCompletedStep = null;
  if (step3Done) lastCompletedStep = 'step3';
  else if (step2Done) lastCompletedStep = 'step2';
  else if (step1Done) lastCompletedStep = 'step1';

  let pipelineStatus = 'ready_for_next';
  let nextAction = 'run step1';
  if (step3Done && exportDone) {
    pipelineStatus = 'done';
    nextAction = 'none';
  } else if (step3Done && !exportDone) {
    pipelineStatus = 'ready_for_next';
    nextAction = 're-export step3 outputs';
  } else if (step2Done) {
    pipelineStatus = 'ready_for_next';
    nextAction = 'run step3';
  } else if (step1Done) {
    pipelineStatus = 'ready_for_next';
    nextAction = 'run step2';
  } else {
    const step1Log = readJson(files.step1.runLog, null);
    if (step1Log?.status === 'request_prepared') nextAction = `dispatch provider using ${step1Log.dispatch_file}`;
  }

  const failedLog = [files.step1.runLog, files.step2.runLog, files.step3.runLog]
    .map(p => readJson(p, null))
    .find(x => x && x.status === 'failed');
  if (failedLog) {
    pipelineStatus = 'failed';
    nextAction = failedLog.step === 'step1_fact_skeleton' ? 'retry step1' : failedLog.step === 'step2_write_package' ? 'retry step2' : 'retry step3';
  }

  const reconciledCurrentStep = pipelineStatus === 'done'
    ? 'step3_plot_script'
    : pipelineStatus === 'failed'
      ? (current.current_step || (lastCompletedStep === 'step2' ? 'step3_plot_script' : lastCompletedStep === 'step1' ? 'step2_write_package' : 'step1_fact_skeleton'))
      : (lastCompletedStep === 'step3' ? 'step3_plot_script' : lastCompletedStep === 'step2' ? 'step2_write_package' : lastCompletedStep === 'step1' ? 'step1_fact_skeleton' : (current.current_step || 'pipeline'));

  const next = {
    status: pipelineStatus,
    current_step: reconciledCurrentStep,
    movie_code: args.movie_code,
    date: args.date,
    input_dir: current.input_dir || path.resolve(args.input_dir || '.'),
    started_at: current.started_at || now(),
    updated_at: now(),
    can_resume: true,
    last_completed_step: lastCompletedStep,
    error: failedLog?.error || null,
    output_paths: {
      step1: { markdown: exists(files.step1.md) ? files.step1.md : null, json: exists(files.step1.json) ? files.step1.json : null },
      step2: { markdown: exists(files.step2.md) ? files.step2.md : null, json: exists(files.step2.json) ? files.step2.json : null },
      step3: { markdown: exists(files.step3.md) ? files.step3.md : null, json: exists(files.step3.json) ? files.step3.json : null },
      exports: { markdown: exists(files.exports.md) ? files.exports.md : null, json: exists(files.exports.json) ? files.exports.json : null }
    },
    next_action: nextAction
  };

  writeJson(statusFile, next);
  console.log(JSON.stringify({ ok: true, reconciled: true, status_file: statusFile, status: next.status, next_action: next.next_action }, null, 2));
}

main();
