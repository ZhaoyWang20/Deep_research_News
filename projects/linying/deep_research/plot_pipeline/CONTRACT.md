# CONTRACT.md

## CLI 契约

```bash
node scripts/plot_pipeline/run.js [step1|step2|step3] --movie_code <movie_code> --date <date> --input_dir <input_dir>
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir> [step]
```

固定参数：
- `movie_code`
- `date`
- `input_dir`
- 可选 step：`step1` / `step2` / `step3`

验收专用环境变量：
- `PLOT_PIPELINE_MOCK_PROVIDER=1`：让 step1 / step3 自动产出 mock 成果，用于本地验收编排闭环
- `PLOT_PIPELINE_FAIL_STEP=step1|step2|step3`：注入失败，用于恢复验证

---

## status.json 最终契约

根目录：`projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/status.json`

```json
{
  "status": "running|ready_for_next|done|failed",
  "current_step": "pipeline|step1_fact_skeleton|step2_write_package|step3_plot_script",
  "movie_code": "up-2009",
  "date": "2026-03-21",
  "input_dir": "/abs/input/dir",
  "started_at": "2026-03-21T06:42:00.000Z",
  "updated_at": "2026-03-21T06:42:03.000Z",
  "can_resume": true,
  "last_completed_step": "step1|step2|step3|null",
  "error": null,
  "output_paths": {
    "step1": { "markdown": ".../fact_skeleton.md", "json": ".../fact_skeleton.json" },
    "step2": { "markdown": ".../write_package.md", "json": ".../write_package.json" },
    "step3": { "markdown": ".../plot_script_v1.md", "json": ".../plot_script_v1.json" },
    "exports": { "markdown": ".../exports/<date>_<movie_code>_plot_script.md", "json": ".../exports/<date>_<movie_code>_plot_script.json" }
  },
  "next_action": "run step2"
}
```

### 状态语义（固定）

`can_resume = true` 的语义固定为：**允许基于当前已存在产物继续增量执行，或重跑某一步**。
它**不表示**“当前流程尚未完成”；即使 `status = done`，`can_resume` 仍可为 `true`，表示允许后续增量重跑。

- `running`
  - 当前命令正在执行某个 step 或全流程。
  - 任何命令启动时先进入这个状态。

- `ready_for_next`
  - 当前命令已结束，但整条 pipeline 还没完成。
  - 典型场景：
    - step1 已完成，等待 step2
    - step2 已完成，等待 step3
    - step1 / step3 仅生成了 request / dispatch 文件，但 provider 尚未回填最终产物

- `done`
  - step3 最终 JSON / Markdown 均存在且结构完整
  - `exports/<date>_<movie_code>_plot_script.md/json` 均已生成
  - 总控可视为整条 plot pipeline 完成

- `failed`
  - 当前 step 执行失败，并且错误已落在 `error`
  - 总控必须查看 `current_step`、`error`、`last_completed_step` 判断从哪一步恢复

---

## run_log.json 最终契约

每个 step 固定：`stage_xxx/run_log.json`

```json
{
  "step": "step2_write_package",
  "provider": "default_model",
  "started_at": "2026-03-21T06:42:00.000Z",
  "ended_at": "2026-03-21T06:42:00.210Z",
  "duration_ms": 210,
  "exit_code": 0,
  "cache_hit": false,
  "inputs": [".../fact_skeleton.json"],
  "outputs": [".../write_package.prompt.md", ".../write_package.md", ".../write_package.json"],
  "request_file": null,
  "dispatch_file": null,
  "status": "running|request_prepared|done|failed",
  "error": null
}
```

### run_log 状态语义

- `running`：step 已启动，run_log 已先落盘
- `request_prepared`：仅 request / dispatch 已准备好，最终 JSON / MD 尚未完成
- `done`：该 step 最终产物已完成且结构通过检查
- `failed`：该 step 执行失败，`error` 必填

### 失败落盘硬规则

失败时也必须写出：
- `ended_at`
- `duration_ms`
- `exit_code=1`
- `status=failed`
- `error.message`

---

## Step 完成判定（总控视角）

### 一个 step 何时算真正完成

- step1：`fact_skeleton.json` + `fact_skeleton.md` 都存在，且 `fact_skeleton.json` 结构完整
- step2：`write_package.json` + `write_package.md` 都存在，且 `write_package.json` 结构完整
- step3：`plot_script_v1.json` + `plot_script_v1.md` 都存在，且 `plot_script_v1.json.status=done`

### 一个 step 何时只是“request 已生成但未真正完成”

只要满足以下条件，就算 `request_prepared` 而不是完成：
- 已生成 `*.request.json`
- 已生成 `*.dispatch.json`
- 但最终 `*.json` / `*.md` 结果文件缺失，或结构不完整

### `ready_for_next` 与 `done` 的区别

- `ready_for_next`：某一步结束了，但整条 pipeline 还没结束，或者 provider 结果还没回填
- `done`：step3 与 exports 都完整，整条 pipeline 真正完成

### 整条 plot pipeline 何时算完成

同时满足：
1. `stage_3_plot_script/plot_script_v1.json` 完整
2. `stage_3_plot_script/plot_script_v1.md` 存在
3. `exports/<date>_<movie_code>_plot_script.json` 存在
4. `exports/<date>_<movie_code>_plot_script.md` 存在
5. `status.json.status = done`

---

## 编排硬规则

总控只需要看：
- `status.json.status`
- `status.json.last_completed_step`
- `status.json.next_action`
- `status.json.output_paths.exports`
- 对应 step 的 `run_log.json`

总控**不需要**理解：
- prompt 内容
- provider 网页操作
- Gemini 页面细节
- 原始输入文件的内部结构
