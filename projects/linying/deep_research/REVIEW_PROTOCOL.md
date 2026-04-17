# 林影研报 · Review 交互协议

Canonical workflow source: `workflows/agent-collaboration/WORKFLOW.md` and the task-specific `workflows/*/WORKFLOW.md` file.

## 核心原则

1. **reviewer 不执行，只审核**
2. **两轮上限** — 第2轮 FAIL 即强制 CONDITIONAL_PASS，不许开第3轮
3. **所有交互留痕** — 每轮 prompt 和输出均落盘
4. **修复由执行 agent 负责** — reviewer 只提问题，不改文件

---

## Review 轮次状态机

```
[Step X 输出就绪]
       ↓
  Review Round 1
       ↓
  verdict = PASS? ──→ [进入下一步]
       │
  verdict = FAIL
       ↓
  reviewer 输出 issues + fixes
       ↓
  执行 agent 读取 issues，应用 fixes
       ↓
  Review Round 2
       ↓
  verdict = PASS? ──→ [进入下一步]
       │
  verdict = CONDITIONAL_PASS ──→ [强制进入下一步]
       │
  verdict = FAIL ──→ [强制 CONDITIONAL_PASS，进入下一步]
```

---

## Step B（新闻审核）审查字段清单

| 字段 | 必须满足 | FAIL 时修复方式 |
|---|---|---|
| `today_reason` | 非空，非"综合评分"，含"今天"相关表述 | reviewer 提出具体修改建议 |
| `mechanism_tags` | 至少一个，非"其他" | reviewer 给出建议标签 |
| `tags.conflict` | 不能只有"热议"/"其他"/空 | reviewer 给出具体标签 |
| `tags.emotion` | 至少一个具体情绪词 | reviewer 给出建议 |
| `stats.zh` ≥ 3 AND `stats.en` ≥ 3 | 数量达标 | 触发新闻重新抓取或补充 |
| `deep.sum` | 有内容，或明确说明为空的原因 | reviewer 给出摘要缺失说明 |

---

## Step F（最终审核）审查字段清单

| 字段 | 必须满足 | FAIL 时处理 |
|---|---|---|
| `overall_score` | ≥ 6/10 | CONDITIONAL_PASS，标低分 |
| `recommendation` | ≠ "FAIL" | CONDITIONAL_PASS |
| `main_angle` | 非空，字数 > 5 | CONDITIONAL_PASS，标记"角度待定" |
| `english_points` | ≥ 1条 | CONDITIONAL_PASS，标"知识点不足" |
| `risk_notes` | 非空数组 | CONDITIONAL_PASS，允许为空但需说明 |

---

## Review 输出格式

### PASS
```json
{
  "verdict": "PASS",
  "issues": [],
  "strengths": ["具体优势1", "具体优势2"]
}
```

### FAIL（Round 1）
```json
{
  "verdict": "FAIL",
  "issues": [
    "[平台] 新闻标题: today_reason为空，需要补充"
  ],
  "fixes": [
    {"id": "abc123", "field": "today_reason", "value": "特朗普今日宣布AI监管新政", "reason": "该新闻today_reason为空"},
    {"id": "def456", "field": "mechanism_tags", "value": ["权力失控"], "reason": "原标签过于宽泛"}
  ]
}
```

### CONDITIONAL_PASS（Round 2 FAIL 或主动降级）
```json
{
  "verdict": "CONDITIONAL_PASS",
  "issues": ["残留问题但不影响继续"],
  "remaining_risks": ["风险1", "风险2"],
  "recommendation": "可执行但需关注XX"
}
```

---

## 文件落盘规范

```
projects/linying/deep_research/review_logs/
  YYYY-MM-DD_{step}_r{round}.json

projects/linying/deep_research/stages/{step}/
  _review_round.json    ← 当前轮次 {round: 1|2, status: running|done}
  prompt_r{round}.txt  ← 发送给 reviewer 的 prompt
  output_r{round}.txt  ← reviewer 返回的原始文本
  reviewed.json        ← 最终审核通过版（供下一步使用）
```

---

## workflow_master.js 中的 reviewer 调用逻辑

```javascript
// 两轮上限强制执行
for (let round = 1; round <= 2; round++) {
  writeStage(step, `prompt_r${round}.txt`, prompt);
  const rawOutput = await callReviewerAgent(prompt, `review_${round}`);
  writeStage(step, `output_r${round}.txt`, rawOutput);
  const verdict = parseVerdict(rawOutput);

  writeReviewLog(step, round, verdict.verdict, verdict.issues, '');

  if (verdict.verdict === 'PASS') break;
  if (round === 2) break; // 第2轮FAIL → 强制CONDITIONAL_PASS
  if (verdict.fixes) await applyFixes(verdict.fixes);
}
```

---

## 禁止事项

- ❌ reviewer 不直接修改 JSON 文件
- ❌ 执行 agent 不忽略 reviewer 的 issues
- ❌ 不允许第3轮 review
- ❌ reviewer 不生成内容，只做判断
