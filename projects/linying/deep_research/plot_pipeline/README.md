# linying_movie_plot_pipeline

独立电影剧情脚本子工作流。只处理：**手动指定电影 + 多份参考材料 → 剧情讲解口播稿**。

## 一键运行

```bash
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <YYYY-MM-DD> <input_dir>
```

或直接：

```bash
node scripts/plot_pipeline/run.js --movie_code <movie_code> --date <YYYY-MM-DD> --input_dir <input_dir>
```

## 分步运行

```bash
node scripts/plot_pipeline/run.js step1 --movie_code <movie_code> --date <YYYY-MM-DD> --input_dir <input_dir>
node scripts/plot_pipeline/run.js step2 --movie_code <movie_code> --date <YYYY-MM-DD> --input_dir <input_dir>
node scripts/plot_pipeline/run.js step3 --movie_code <movie_code> --date <YYYY-MM-DD> --input_dir <input_dir>
```

## 验收模式

用于本地复验编排闭环，不依赖真实 provider：

```bash
PLOT_PIPELINE_MOCK_PROVIDER=1 \
node scripts/plot_pipeline/run.js --movie_code demo --date 2026-03-21 --input_dir tmp/plot_pipeline_test_input
```

失败恢复注入：

```bash
PLOT_PIPELINE_MOCK_PROVIDER=1 PLOT_PIPELINE_FAIL_STEP=step2 \
node scripts/plot_pipeline/run.js step2 --movie_code demo --date 2026-03-21 --input_dir tmp/plot_pipeline_test_input
```

## 输入目录模板

```text
projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/input/
 ├── movie_meta.json
 ├── source_my_script.md
 ├── source_ai_visual.md
 ├── source_others_01.md
 ├── source_others_02.md
 ├── source_reviews.md
 └── source_extra_context.md
```

## 关键输出

```text
stage_1_fact_skeleton/fact_skeleton.md|json
stage_2_write_package/write_package.md|json
stage_3_plot_script/plot_script_v1.md|json
exports/<date>_<movie_code>_plot_script.md|json
status.json
stage_*/run_log.json
```

## 完成判定

- 根流程完成/未完成，只看 `status.json.status`
- 单步细分执行态，再看各 step 的 `run_log.json.status`
- 单步完成：对应 step 的最终 `.md + .json` 都存在，且 JSON 结构完整
- 单步仅请求已生成：run_log.status = `request_prepared`
- 全流程完成：
  - `status.json.status = done`
  - `stage_3_plot_script/plot_script_v1.md|json` 完整
  - `exports/<date>_<movie_code>_plot_script.md|json` 完整

## 恢复原则

- `status.json.can_resume = true` 时，允许从 `last_completed_step` 之后继续跑
- step2 失败：修复后直接重跑 step2
- step2 完成后继续 step3：直接跑 step3
- step3 成功但 exports 缺失：重跑 step3 或直接执行导出逻辑（当前 run.js 会自动补导出）

## 关键规则

- 只写剧情，不写点评
- 尽量遵循原片叙事顺序
- Step 1 / Step 3 默认 `linying_pro_writer`
- Step 2 默认本地生成写稿包
- 总控只看固定文件，不理解 provider 内部细节
