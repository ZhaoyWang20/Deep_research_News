# INTEGRATION.md

plot pipeline 接入主 workflow / coordinator 的最小接线方案。

## 1. 接线入口

统一由 coordinator 调这个脚本：

```bash
node scripts/linying_workflow/plot_pipeline_coordinator.js [step1|step2|step3|all] \
  --movie_code <movie_code> \
  --date <date> \
  --input_dir <input_dir>
```

如果 provider 已经把结果文件回填完成，但根状态还没收敛，则调用：

```bash
node scripts/linying_workflow/plot_pipeline_coordinator.js \
  --movie_code <movie_code> \
  --date <date> \
  --input_dir <input_dir> \
  --reconcile
```

## 2. coordinator 返回值

coordinator 统一返回 JSON，供主 workflow 直接消费：

```json
{
  "ok": true,
  "step": "all|step1|step2|step3|reconcile",
  "movie_code": "up-2009",
  "date": "2026-03-21",
  "status_file": ".../status.json",
  "root": ".../plot_pipeline/<movie_code>/<date>",
  "pipeline_status": "ready_for_next|done|failed",
  "current_step": "step1_fact_skeleton",
  "last_completed_step": "step1",
  "next_action": "dispatch provider using ...",
  "exports": { "markdown": null, "json": null }
}
```

## 3. 主 workflow 接线规则

### 初次启动

- 输入目录准备完后，主 workflow 调 `step1`
- 或直接调 `all`

### 根状态处理

- `pipeline_status = done`
  - 直接收下 exports，进入下游流程
- `pipeline_status = ready_for_next`
  - 看 `next_action`
- `pipeline_status = failed`
  - 看 `last_completed_step` + `error`，决定重试或人工介入

### request_prepared 链路

当根状态是：
- `pipeline_status = ready_for_next`

且 `next_action` 是：
- `dispatch provider using ...dispatch.json`

说明：
- 当前根流程未完成
- 但对应 step 的 provider 请求包已准备好
- 主 workflow / 外部执行器应完成 provider 实际回填

provider 回填结束后：
- 调 `--reconcile`
- 让根状态从 `ready_for_next` 收敛到 `run step2 / run step3 / done`

## 4. 推荐主流程接线顺序

### 路线 A：逐步显式控制

1. coordinator 调 `step1`
2. 若 `next_action` 指向 dispatch，则执行 provider 回填
3. 调 `--reconcile`
4. coordinator 调 `step2`
5. coordinator 调 `step3`
6. 若 step3 也出现 dispatch，执行 provider 回填后再 `--reconcile`
7. 当 `pipeline_status = done`，取 exports

### 路线 B：先 all，再分叉处理

1. coordinator 调 `all`
2. 如果直接 `done`，结束
3. 如果 `ready_for_next` 且 `next_action` 为 dispatch，则执行 provider 回填
4. 回填后 `--reconcile`
5. 根据新的 `next_action` 再继续 `step2` 或 `step3`

## 5. 真实 provider 回填后的标准动作

- provider 负责写入目标 `output_markdown` / `output_json`
- coordinator 不理解 provider 页面细节
- 回填完成后只做两件事：
  1. 调 `--reconcile`
  2. 重新读取 `status.json`

这样主 workflow 始终只依赖固定文件，不依赖内部网页流程
