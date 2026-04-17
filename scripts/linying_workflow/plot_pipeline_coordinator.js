#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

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

function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.movie_code || !args.date || !args.input_dir) {
    console.error('Usage: node scripts/linying_workflow/plot_pipeline_coordinator.js [step1|step2|step3|all] --movie_code <code> --date <YYYY-MM-DD> --input_dir <dir> [--reconcile]');
    process.exit(1);
  }

  const workspace = path.resolve(__dirname, '../..');
  const root = path.join(workspace, 'projects/linying/deep_research/plot_pipeline', args.movie_code, args.date);
  const statusFile = path.join(root, 'status.json');
  const runScript = args.reconcile
    ? path.join(workspace, 'scripts/plot_pipeline/reconcile_status.js')
    : path.join(workspace, 'scripts/plot_pipeline/run.js');

  const cmdArgs = [runScript];
  if (!args.reconcile) cmdArgs.push(args.step);
  cmdArgs.push('--movie_code', args.movie_code, '--date', args.date, '--input_dir', path.resolve(args.input_dir));

  const child = spawnSync('node', cmdArgs, {
    cwd: workspace,
    stdio: 'pipe',
    encoding: 'utf8',
    env: process.env
  });

  const status = readJson(statusFile, null);
  const result = {
    ok: child.status === 0,
    step: args.reconcile ? 'reconcile' : args.step,
    movie_code: args.movie_code,
    date: args.date,
    status_file: statusFile,
    root,
    pipeline_status: status?.status || null,
    current_step: status?.current_step || null,
    last_completed_step: status?.last_completed_step || null,
    next_action: status?.next_action || null,
    exports: status?.output_paths?.exports || null,
    stdout: (child.stdout || '').trim() || null,
    stderr: (child.stderr || '').trim() || null
  };

  const output = JSON.stringify(result, null, 2);
  if (child.status === 0) {
    console.log(output);
  } else {
    console.error(output);
    process.exit(child.status || 1);
  }
}

main();
