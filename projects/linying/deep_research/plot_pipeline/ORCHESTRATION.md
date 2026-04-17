# ORCHESTRATION.md

给主 workflow / 总控看的最小接口说明。

## 1. 总控怎么调用

### 一键全流程

```bash
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir>
```

### 分步调用

```bash
node scripts/plot_pipeline/run.js step1 --movie_code <movie_code> --date <date> --input_dir <input_dir>
node scripts/plot_pipeline/run.js step2 --movie_code <movie_code> --date <date> --input_dir <input_dir>
node scripts/plot_pipeline/run.js step3 --movie_code <movie_code> --date <date> --input_dir <input_dir>
```

## 2. 总控看哪个 status 字段判断是否成功

**硬规则：总控先看根状态 `status.json.status`，不要拿 step 的 `run_log.json.status` 去替代根状态。**

- 根状态文件 `status.json`：用于判断整条 pipeline 当前是否 `running / ready_for_next / done / failed`
- step 状态文件 `stage_xxx/run_log.json`：仅用于细分某一步是 `running / request_prepared / done / failed`

最小判断：
- `status.json.status`
- `status.json.last_completed_step`
- `status.json.next_action`
- `status.json.output_paths.exports.markdown`
- `status.json.output_paths.exports.json`

### 成功判定

只要：
- `status.json.status = done`
- `status.json.output_paths.exports.markdown` 非空
- `status.json.output_paths.exports.json` 非空

总控即可视为成功。

### 未完成但可继续

若：
- `status.json.status = ready_for_next`
- `status.json.can_resume = true`

则总控看 `next_action` 继续调下一步。

补充说明：
- `can_resume = true` 表示允许从现有产物继续执行或重跑某一步
- 它不表示“当前流程未完成”
- 是否完成，只看 `status.json.status`

### 失败

若：
- `status.json.status = failed`

则总控根据：
- `current_step`
- `last_completed_step`
- `error.message`

决定重试或人工介入。

## 3. 最终结果文件在哪里拿

固定拿：

```text
projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/exports/<date>_<movie_code>_plot_script.md
projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/exports/<date>_<movie_code>_plot_script.json
```

总控不需要去 stage 目录里猜最终产物。

## 4. 失败时应该重试哪一步

- `last_completed_step = null`
  - 重新跑 step1
- `last_completed_step = step1`
  - 重新跑 step2
- `last_completed_step = step2`
  - 重新跑 step3
- `last_completed_step = step3` 但 exports 缺失
  - 直接重跑 step3

## 5. 哪些情况可以直接 resume

可以直接 resume：
- `status = ready_for_next`
- `can_resume = true`
- 上一步最终 JSON 已存在且结构完整

典型例子：
- step1 完成后继续 step2
- step2 完成后继续 step3
- step2 失败后修复输入，再重跑 step2
- step3 已有中间产物，但导出缺失，再重跑 step3

## 6. 哪些情况必须人工介入

必须人工介入：
- `status = failed` 且 `error.message` 指向输入目录缺文件
- provider 实际执行失败，且多次重试后没有回填最终结果
- step1 / step3 长时间停留在 `request_prepared`，说明 provider 链路未完成
- 输出 JSON 结构损坏，无法通过完整性检查

## 7. 总控不需要理解的内容

总控不需要理解：
- prompt 怎么写
- dispatch 文件给谁看
- provider 页面操作过程
- 原始材料内部细节

总控只需要：
- 发固定命令
- 读固定状态文件
- 拿固定 exports 路径
