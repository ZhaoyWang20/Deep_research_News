#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "Usage: bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir> [step]"
  exit 1
fi

MOVIE_CODE="$1"
DATE="$2"
INPUT_DIR="$3"
STEP="${4:-all}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
node scripts/plot_pipeline/run.js "$STEP" --movie_code "$MOVIE_CODE" --date "$DATE" --input_dir "$INPUT_DIR"
