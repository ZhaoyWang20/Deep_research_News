#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

MOVIE_CODE="acceptance-up-2009"
DATE="2026-03-21-acceptance"
INPUT_DIR="$ROOT/tmp/plot_pipeline_test_input"
RUN_ROOT="$ROOT/projects/linying/deep_research/plot_pipeline/$MOVIE_CODE/$DATE"
REPORT="$RUN_ROOT/ACCEPTANCE_RESULT.md"

rm -rf "$RUN_ROOT"
mkdir -p "$RUN_ROOT"

log() {
  echo "[$(date -Is)] $*"
}

run_cmd() {
  echo '$' "$*" >> "$REPORT"
  bash -lc "$*" >> "$REPORT" 2>&1
  echo >> "$REPORT"
}

json_summary() {
  local file="$1"
  echo '```json' >> "$REPORT"
  python3 - <<'PY' "$file" >> "$REPORT"
import json,sys
p=sys.argv[1]
with open(p,'r',encoding='utf-8') as f:
    data=json.load(f)
print(json.dumps(data, ensure_ascii=False, indent=2))
PY
  echo '```' >> "$REPORT"
  echo >> "$REPORT"
}

mkdir -p "$RUN_ROOT"
cat > "$REPORT" <<EOF
# ACCEPTANCE RESULT

- movie_code: $MOVIE_CODE
- date: $DATE
- input_dir: $INPUT_DIR
- mock_provider: enabled

## 验收场景
1. 全流程一次跑通
2. 单独跑 step2
3. step2 失败后重新执行 step2
4. step2 完成后继续 step3
5. export 文件检查
6. status.json / run_log.json 检查

## 执行记录

EOF

log "full pipeline"
run_cmd "PLOT_PIPELINE_MOCK_PROVIDER=1 node scripts/plot_pipeline/run.js --movie_code $MOVIE_CODE --date $DATE --input_dir $INPUT_DIR"

log "step2 standalone"
run_cmd "PLOT_PIPELINE_MOCK_PROVIDER=1 node scripts/plot_pipeline/run.js step2 --movie_code $MOVIE_CODE --date $DATE --input_dir $INPUT_DIR"

log "inject failure on step2"
set +e
bash -lc "PLOT_PIPELINE_MOCK_PROVIDER=1 PLOT_PIPELINE_FAIL_STEP=step2 node scripts/plot_pipeline/run.js step2 --movie_code $MOVIE_CODE --date $DATE --input_dir $INPUT_DIR" >> "$REPORT" 2>&1
FAIL_CODE=$?
set -e
if [[ "$FAIL_CODE" -eq 0 ]]; then
  echo "step2 injected failure was expected but command returned 0" >> "$REPORT"
  exit 1
fi
echo >> "$REPORT"

log "rerun step2 after failure"
run_cmd "PLOT_PIPELINE_MOCK_PROVIDER=1 node scripts/plot_pipeline/run.js step2 --movie_code $MOVIE_CODE --date $DATE --input_dir $INPUT_DIR"

log "continue step3"
run_cmd "PLOT_PIPELINE_MOCK_PROVIDER=1 node scripts/plot_pipeline/run.js step3 --movie_code $MOVIE_CODE --date $DATE --input_dir $INPUT_DIR"

STATUS_FILE="$RUN_ROOT/status.json"
STEP2_LOG="$RUN_ROOT/stage_2_write_package/run_log.json"
STEP3_LOG="$RUN_ROOT/stage_3_plot_script/run_log.json"
EXPORT_MD="$RUN_ROOT/exports/${DATE}_${MOVIE_CODE}_plot_script.md"
EXPORT_JSON="$RUN_ROOT/exports/${DATE}_${MOVIE_CODE}_plot_script.json"

[[ -f "$STATUS_FILE" ]]
[[ -f "$STEP2_LOG" ]]
[[ -f "$STEP3_LOG" ]]
[[ -f "$EXPORT_MD" ]]
[[ -f "$EXPORT_JSON" ]]

grep -q '"status": "done"' "$STATUS_FILE"
grep -q '"status": "done"' "$STEP2_LOG"
grep -q '"status": "done"' "$STEP3_LOG"

cat >> "$REPORT" <<EOF
## 关键产物

- status.json: $STATUS_FILE
- step2 run_log.json: $STEP2_LOG
- step3 run_log.json: $STEP3_LOG
- export markdown: $EXPORT_MD
- export json: $EXPORT_JSON

## status.json 摘要

EOF
json_summary "$STATUS_FILE"

cat >> "$REPORT" <<EOF
## step2 run_log.json 摘要

EOF
json_summary "$STEP2_LOG"

cat >> "$REPORT" <<EOF
## step3 run_log.json 摘要

EOF
json_summary "$STEP3_LOG"

cat >> "$REPORT" <<EOF
## 结论

通过

- 全流程可跑：是
- 分步可跑：是
- step2 失败可恢复：是
- status 可判断：是
- run_log 可追溯：是
- export 可定位：是

EOF

echo "$REPORT"
