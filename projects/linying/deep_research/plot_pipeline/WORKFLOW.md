# WORKFLOW.md

Sub-workflow only. Do not use this file as a global workflow source. Canonical parent source: `workflows/linying-deep-research/WORKFLOW.md`.

## DAG

```text
input
  │
  ├─ step1_fact_skeleton
  │    输出：fact_skeleton.md/json
  │
  ├─ step2_write_package
  │    依赖：step1_fact_skeleton
  │    输出：write_package.md/json
  │
  └─ step3_plot_script
       依赖：step1_fact_skeleton + step2_write_package
       输出：plot_script_v1.md/json + exports
```

## 目录结构

```text
projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/
 ├── input/
 ├── providers.json
 ├── status.json
 ├── stage_1_fact_skeleton/
 │   ├── fact_skeleton.prompt.md
 │   ├── fact_skeleton.request.json
 │   ├── fact_skeleton.request.dispatch.json
 │   ├── fact_skeleton.md
 │   ├── fact_skeleton.json
 │   └── run_log.json
 ├── stage_2_write_package/
 │   ├── write_package.prompt.md
 │   ├── write_package.md
 │   ├── write_package.json
 │   └── run_log.json
 ├── stage_3_plot_script/
 │   ├── plot_script.prompt.md
 │   ├── plot_script.request.json
 │   ├── plot_script.request.dispatch.json
 │   ├── plot_script_v1.md
 │   ├── plot_script_v1.json
 │   └── run_log.json
 └── exports/
     ├── <date>_<movie_code>_plot_script.md
     └── <date>_<movie_code>_plot_script.json
```

## Step 真实完成条件

### step1_fact_skeleton
真正完成条件：
- `fact_skeleton.md` 存在
- `fact_skeleton.json` 存在
- `fact_skeleton.json` 结构完整
- `run_log.json.status = done`

仅 request 已生成、未真正完成：
- 只有 `fact_skeleton.request.json` + `fact_skeleton.request.dispatch.json`
- 没有最终 `fact_skeleton.md/json`
- `run_log.json.status = request_prepared`

### step2_write_package
真正完成条件：
- `write_package.md` 存在
- `write_package.json` 存在
- `write_package.json` 结构完整
- `run_log.json.status = done`

### step3_plot_script
真正完成条件：
- `plot_script_v1.md` 存在
- `plot_script_v1.json` 存在
- `plot_script_v1.json.status = done`
- `run_log.json.status = done`

仅 request 已生成、未真正完成：
- 只有 `plot_script.request.json` + `plot_script.request.dispatch.json`
- 没有最终 `plot_script_v1.md/json`
- `run_log.json.status = request_prepared`

## ready_for_next 与 done

- `ready_for_next`
  - 当前命令结束，但还有后续 step 要执行；或 provider 结果尚未回填
- `done`
  - step3 最终产物和 exports 都齐全，整条 pipeline 真正完成

## 整条 pipeline 完成条件

必须同时满足：
1. `stage_3_plot_script/run_log.json.status = done`
2. `stage_3_plot_script/plot_script_v1.md` 存在
3. `stage_3_plot_script/plot_script_v1.json` 存在
4. `exports/<date>_<movie_code>_plot_script.md` 存在
5. `exports/<date>_<movie_code>_plot_script.json` 存在
6. `status.json.status = done`

## 恢复规则

- step1 完成后，可直接执行 step2
- step2 失败后，修复后直接重跑 step2
- step2 完成后，可直接执行 step3
- step3 完成后若 exports 缺失，再跑一次 step3 即可补齐导出
- 总控优先看 `status.json.last_completed_step` + `status.json.next_action`

---

## status.json 状态枚举

| status | 说明 | can_resume |
|--------|------|------------|
| `running` | 执行中 | true |
| `done` | 全部完成 | false |
| `ready_for_next` | 等待下一步 | true |
| `PRO_CALL_FAILED` | PRO调用失败（重试耗尽） | true |
| `WAITING_MANUAL_PRO_OUTPUT` | 手工调用模式，等待人工提交PRO结果 | true |
| `failed` | 其他错误 | true |

---

## PRO 严格调用规则（linying_pro_writer）

### 适用步骤
- `step1_fact_skeleton`（provider: `linying_pro_writer`，fallback: `manual_only`）
- `step3_plot_script`（provider: `linying_pro_writer`，fallback: `manual_only`）

### 调用流程

```
调用 linying_pro_writer
    ↓ 失败
自动重试 1 次（retry = 1）
    ↓ 仍失败
立即写入 error_report.json
立即写入 repair_ticket.md
立即写入 manual_call_prompt.md / inputs.json / instructions.md
立即更新 status.json → WAITING_MANUAL_PRO_OUTPUT
立即更新 run_log.json → status=PRO_CALL_FAILED
停止自动执行，等待人工介入
```

### 禁止行为
- ❌ PRO 失败后无提示继续跑
- ❌ fallback 为 default_model 伪装成 PRO 结果
- ❌ 只在控制台打印错误不落盘
- ❌ 跳过该步骤进入下一步

### 手工恢复

```bash
# 1. 阅读手工调用指南
cat projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/manual_fallback/manual_call_instructions.md

# 2. 手动提交 Gemini PRO

# 3. 恢复 workflow
node scripts/plot_pipeline/run.js resume \
  --movie_code <movie_code> \
  --date <date>
```

### run_log.json 必填字段（PRO 失败时）

```json
{
  "status": "PRO_CALL_FAILED",
  "provider": "linying_pro_writer",
  "retry_count": 1,
  "error_message": "<报错摘要>",
  "manual_fallback_triggered": true,
  "repair_ticket_path": "manual_fallback/repair_ticket.md",
  "started_at": "<ISO时间>",
  "failed_at": "<ISO时间>"
}
```

---

## manual_fallback 目录结构

```
<movie_code>/<date>/manual_fallback/
 ├── manual_call_prompt.md        # 当时未能提交的最终 Prompt
 ├── manual_call_inputs.json      # 全部输入文件路径
 ├── manual_call_instructions.md  # 手工调用步骤说明
 ├── error_report.json            # 结构化错误报告
 └── repair_ticket.md             # 报修单（用于定位问题）
```


## Shared status model

Use or map local runtime states to `workflows/STATUS_MODEL.md`.
