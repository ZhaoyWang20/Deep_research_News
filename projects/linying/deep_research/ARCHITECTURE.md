# Deprecated note injected

Canonical workflow source: `workflows/linying-deep-research/WORKFLOW.md`

This file is project architecture/context, not the primary workflow truth.

# 林影研报自动化 · 架构设计 v5.0
**日期：** 2026-03-21 | **状态：** 已实现

---

## 核心原则

1. **新闻优先** — 先有新闻，再匹配电影；不是先选电影再找新闻
2. **两库分离** — 固定层（电影知识库）× 动态层（每日新闻绑定）
3. **缓存复用** — 同一电影第二次研究时，固定层不重跑
4. **5问审核** — 每部电影必须通过5个结构化问题才能成为"值得做"
5. **三段推送** — 初始新闻包 → 每部深研稿 → 最终简报

---

## 执行时间

| 事件 | 时间 |
|---|---|
| 主工作流（03:00） | 03:00 |
| 补充运行（05:00） | 05:00 |
| 简报推送（09:00） | 09:00 |
| 硬截止（新任务启动） | 08:00 |

---

## 整体流程

```
03:00 ─ 主工作流启动
  │
  ├─ A  抓取新闻（news_fetcher.js）
  │      输出: data/hotspot_news/latest.json
  │
  ├─ A2 初始新闻包【第一段推送】
  │      存档: raw_news/{TODAY}_initial_news.{json,md}
  │      推送: B站/百度RSS高频 + 中文热榜 → Telegram
  │
  ├─ B  新闻优先级标注
  │      TRUMP×3.0 / US_POLITICS×2.5 / INT_CONFLICT×2.5 / SANCTIONS×2.0 / DIPLOMATIC×1.5
  │
  ├─ C  推荐电影（1主+2备 / 每条HIGH优先新闻）
  │      5维度匹配: 权力结构 × 地理原型 × 社会机制 × 情绪共鸣 × 符号体系
  │      输出: movie_candidates/pool.json
  │
  ├─ D  选择深研对象（最多3部）
  │      标准: HIGH优先匹配 + 新闻吸附潜力 + 多角度潜力
  │      输出: movie_candidates/selected.json
  │
  ├─ E  深研（movie_library 持久化）【第二段推送】
  │      ├─ libCheck() → 缓存判断
  │      │    ├─ hit=true, incremental=false → 直接用缓存
  │      │    ├─ hit=true, incremental=true  → 只补动态层
  │      │    └─ hit=false → 跑完整研究
  │      │
  │      ├─ runFullResearch()   → 固定层 + 动态层
  │      ├─ runResearchWithProfile() → 已有固定层，补动态层
  │      │
  │      ├─ libWriteProfile(code, fixed) → 固定层（只增不覆盖）
  │      ├─ libWriteDynamic(code, dynamic) → 动态层（每日替换）
  │      ├─ libExportMD() → movie_library/{code}/research_full.md
  │      │
  │      输出: stages/deep_research/combined_v5.json
  │
  ├─ F  新闻扩展
  │      worth_doing=false → 跳过（不进扩展）
  │      更新 movie_library 动态层
  │      写 daily_links/{TODAY}/{code}_links.json
  │
  ├─ G  角度验证【5问审核】
  │      ① 机制匹配 vs 原型匹配 vs 概念相似
  │      ② 一条新闻带出 vs 能吸附更多相关新闻
  │      ③ 深研后是否长出新联系
  │      ④ 能否形成≥2个有区分度的角度
  │      ⑤ 去掉初始新闻是否还值得做（最重要）
  │      输出: stages/final_decision/decisions.json
  │
  └─ H  最终审核（2轮）+ 简报组装【第三段推送】
       ├─ R1 → PASS → 直接通过
       ├─ R1 → FAIL → R2，R2 FAIL → 强制 CONDITIONAL_PASS
       └─ R2 → FAIL → 强制 CONDITIONAL_PASS
       存档: briefings/{TODAY}_briefing_v5.{json,md}
```

---

## Movie Library 目录结构

```
deep_research/
  movie_library/
    {movie_code}/              ← 英文名小写，下划线连接
      profile.json             ← 固定层（电影知识库，不随新闻变化）
      research_full.json       ← 动态层（每日新闻绑定）
      sources.json             ← 数据来源记录
      research_full.md         ← 人读 Markdown 导出
      history/                 ← 动态层历史版本
        {YYYY-MM-DD}_dynamic.json
  daily_links/
    {YYYY-MM-DD}/              ← 每日绑定记录
      {movie_code}_links.json
  exports/                     ← 每日导出
    {YYYY-MM-DD}_{movie_code}_research.md
```

### profile.json 固定层字段

```json
{
  "movie_title_cn": "中文名",
  "movie_title_en": "EN Name",
  "year": 2016,
  "studio": "皮克斯",
  "power_structure": "权力运作分析",
  "geographic_prototype": "地理/文化原型",
  "social_mechanism": "社会机制揭示",
  "emotional_resonance": "情绪共鸣核心",
  "symbolic_system": "符号体系",
  "base_knowledge": "基础知识",
  "last_updated": "ISO时间",
  "run_id": "RUN_ID"
}
```

### research_full.json 动态层字段

```json
{
  "movie_title_cn": "中文名",
  "movie_title_en": "EN Name",
  "year": 2016,
  "english_points": [
    { "time":"00:02:31","english":"...","chinese":"...","depth_level":"进阶|深度","knowledge_type":"词汇|习语|双关|文化" }
  ],
  "possible_angles": [
    { "angle":"角度标题","depth_ceiling":"深度上限","news_connection_potential":"" }
  ],
  "depth_verdict": {
    "worth_doing": true,
    "confidence": "HIGH|MEDIUM|LOW",
    "reason": ""
  },
  "last_dynamic_update": "ISO时间",
  "run_id": "RUN_ID"
}
```

---

## 缓存命中判断逻辑

```
libCheck(movie):
  if profile.json 不存在 OR research_full.json 不存在:
    return { hit: false }

  if 固定层完整（5个字段都有）AND 动态层完整（english_points≥3, possible_angles≥2）:
    return { hit: true, incremental: false }  ← 全命中，直接用
  else if 固定层完整 AND 动态层不完整:
    return { hit: true, incremental: true }   ← 增量，补充动态层
  else:
    return { hit: false }                     ← 固定层也不完整，重新跑
```

---

## 三段推送协议

| 段 | 触发 | 内容 | 文件 |
|---|---|---|---|
| 第一段 | A2（新闻抓取后） | 初始新闻包（英文HIGH + 中文热榜） | `raw_news/{TODAY}_initial_news.md` |
| 第二段 | E（每部电影深研后） | 固定层+动态层+英文知识点+可能角度 | `movie_library/{code}/research_full.md` |
| 第三段 | H（最终简报） | 全部方案DO/DO_NOT + 5问结论 + 拍板清单 | `briefings/{TODAY}_briefing_v5.md` |

默认投递口径：
- 当前默认投递到 Feishu 当前会话
- 不再把 Telegram chat id 硬编码为唯一出口
- 如需其他出口，必须通过环境变量或外层调度配置注入

---

## 硬规则

- 英文电影推荐（不推荐中文电影）
- 优先绑定 TRUMP/US_POLITICS/INT_CONFLICT 类新闻
- 中国政治新闻 → 软角度（讽刺/隐喻/机制），不直接碰政治冲突
- 定时任务/心跳 → minimax 代理；主工作流 → minimax-direct
- reviewer 2轮cap：R2 FAIL → 强制 CONDITIONAL_PASS
- 新任务截止 08:00（主工作流 03:00 后约 5 小时）

---

## 相关文件

| 文件 | 用途 |
|---|---|
| `scripts/linying_workflow/workflow_master.js` | 主 orchestrator（v5） |
| `skills/linying_news_fetcher/scripts/news_fetcher.js` | 新闻抓取 |
| `skills/linying_reviewer/SKILL.md` | 审核协议 |
| `REVIEW_PROTOCOL.md` | 审核交互规范 |
