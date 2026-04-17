# Linying Research Flow

Last updated: 2026-04-16
Status: canonical

## Purpose

This file is the canonical top-level workflow truth for 林影研报流.

If MEMORY.md, project docs, skill docs, or daily notes disagree with this file:
- this file wins

## Boundary

研报流 != 创作流.

当前候选电影边界：
- 默认只看英文电影（English-language films）
- 非英语电影默认不进入候选、补位、深研与最终筹报
- 在“只看英文电影”的前提下，英文动画电影继续优先

研报流 owns:
- raw news gathering
- score and prioritization
- candidate movie attachment
- deep research package generation
- daily briefing and export delivery

研报流 stops at research and briefing deliverables.

If a movie is chosen for actual production writing:
- hand off to `workflows/linying-creative-flow/WORKFLOW.md`

## How to execute this flow

When an agent is told to execute 林影研报流:
1. read this file first
2. use the stage numbers in this file, not the 创作流 stage numbers
3. obey `workflows/linying-deep-research/WORKFLOW.md` for detailed deep-research behavior
4. stop at research or briefing deliverables unless the user explicitly asks to enter 创作流

## Stage map

### Stage 0 - Raw news collection

Goal:
- collect the day's raw news inputs

**Production entry point**：`workflow_master.js` → `skills/linying_news_fetcher/scripts/news_fetcher.js`

**执行命令**：
```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

**聚焦新闻模式**：
```bash
node scripts/linying_workflow/workflow_master.js --focus-news "Iran-US ceasefire"
```

说明：
- `--focus-news` 会先围绕用户给定新闻短语构建一个“事件新闻库”
- 构建事件新闻库时，workflow 不能只做表层近义词扩搜；必须先对事件做一轮“新闻深研拆解”
- 拆解目标：先抛开现象看本质，优先整理事件的权力结构、执行链、历史背景、为什么现在、谁执行、何时何地、如何落地、代价链、恢复/夺权/接班路径
- 若事件里有人物精神状态、信念转折、复仇/恢复/继任焦虑、角色弧光，也要提炼成 `spiritual_axes`，供后续找电影时优先做精神层/命运结构映射
- 拆解完成后，再把这些“新问题 / 新知识点”转成第二轮扩搜 query，而不是只围绕原始事件短语搜索
- 两轮扩搜（首轮聚焦扩搜 + 深挖扩搜）合并后，再与当天新闻和近几天归档去重，形成事件新闻库
- 事件新闻库会优先使用当天抓到的新闻，并回看近几天归档中的相邻报道
- 事件新闻库内需要显式保存：`focus_analysis.event_essence`、`analysis_frame`、`spiritual_axes`、`deep_questions`、`search_queries`
- 随后再把这套聚焦新闻库送入正常的候选电影、深研与筹报链路，而不是继续跑全量泛新闻池
- 候选电影、返工补位、新闻扩展都必须读取这份事件拆解结果；如果新闻里已经出现鲜明的精神弧光/人物状态，应优先寻找电影角色在精神层面的同构，而不仅是地理或制度表层相似
- 若后续触发返工重抓新闻，workflow 也必须先重新收束回同一个 `focus_query`，不能在返工阶段丢失事件主线
- 手动入口统一规则：用户只要明确说“进行研报流 / 做研报流 / 跑研报流”，就视为进入研报流
- 若同一句里同时给了一个具体事件或议题，就自动走聚焦新闻模式；若没有给事件，则走正常全量新闻流
- 事件短语允许是“新闻 / 事件 / 问题 / 话题”口径，不要求用户必须说“这个新闻”
- workflow 本体需要先做常见错拼和别名归一化，再决定 `focus_query`
- 也支持自然句式入口，例如：
```bash
node scripts/linying_workflow/workflow_master.js --user-intent "围绕 Iran-US ceasefire 这个新闻，进行研报流"
node scripts/linying_workflow/workflow_master.js --user-intent "就这个 Iran-US ceasefire 新闻跑一轮研报"
node scripts/linying_workflow/workflow_master.js --user-intent "拿 Iran-US ceasefire 当核心新闻做研报"
node scripts/linying_workflow/workflow_master.js --user-intent "基于 Iran-US ceasefire 这条新闻往外扩做研报"
node scripts/linying_workflow/workflow_master.js --user-intent "就霍尔木兹海峡封锁事件，进行研报流"
node scripts/linying_workflow/workflow_master.js --user-intent "就霍格木斯这个封锁事件，以及燃油价格升高和美军监督海峡这些衍生问题，进行研报流"
node scripts/linying_workflow/workflow_master.js --user-intent "就伊朗封锁霍尔木兹海峡这个新闻，进行研报流"
node scripts/linying_workflow/workflow_master.js --user-intent "就伊朗被斩首这个事件，进行研报流"
node scripts/linying_workflow/workflow_master.js --user-intent "进行研报流"
```

**事件深挖示例**：
- 若用户说“就霍尔木兹这个封锁事件，进行研报流”，workflow 不能只搜“霍尔木兹封锁”
- workflow 还应继续扩：
  - 谁执行封锁 / 谁授权
  - 为什么在此刻升级
  - 美伊谈判为何破裂
  - 如何执行封锁 / 如何反封锁
  - 油价、航运、保险代价如何外溢
  - 谁在恢复通航 / 谁在夺回控制权
  - 事件里的强人心理、被围困心态、复仇或恢复弧光如何映射到电影角色

**数据源配置**：`config/news_sources.json`（MCP/微博走 `fetchViaMcp` 验证版 DOM 规则）

**关键设计**：
- 英文 RSS：AlJazeera/BBC/NPR/Guardian/Bloomberg/CNN/NHK World/Yonhap（HTTP RSS，直接解析）
- X/Nitter RSS：Trump/WhiteHouse/FoxNews/SecDef（Nitter 桥接，跳过 Cloudflare）
- 微博：**复用已有 Playwright page**，`s.weibo.com/weibo` 锚点提取，过滤 `['热门推荐','热门榜单','我的','热搜','文娱','生活','社会']`
- B站/百度/知乎：Playwright 渲染页 + 专用 DOM 规则
- 新浪滚动：`feed.mix.sina.com.cn` JSON API

**Deep Read 质量门**：
- description 过短（<30字）或含 `Read more`/`Watch live`/`RT @` → 跳过，不调 API
- 页面文本 <50字 → 跳过，不调 API
- 超时：30秒

**Summary 格式**：JSON schema 输出（`{"summary":"","people":[],"numbers":[]}`），MiniMax-M2.7 模型

**Batch Summarizer**：深度读之外的达标项，一次性批量摘要（最多10条）

**旧版 `scripts/fetch_news_sources.js`**：纯源抓取器（snapshot），不产完整 latest.json；已验证的 MCP Weibo DOM 规则来自此文件，供 news_fetcher.js 复用。

### Stage 1 - Score and prioritize

Goal:
- rank or filter the news pool so later stages work on a smaller, higher-value set

Typical outputs:
- prioritized news list
- selected deep-read subset

### Stage 2 - Candidate film attachment

Goal:
- attach candidate movies or topics to the prioritized news items

Typical outputs:
- candidate movie list
- match reasons tied to concrete news items

### Stage 3 - Deep research package generation

Detailed execution source:
- `workflows/linying-deep-research/WORKFLOW.md`

Goal:
- reuse cached movie research where possible
- run deeper research only where needed

Typical outputs:
- research package
- movie library updates
- reusable research cache

### Stage 4 - Review and capped retry

Goal:
- review output quality
- cap retries instead of looping blindly

Typical outputs:
- review result
- explicit retry decision
- blocker record if the stage cannot pass

### Stage 5 - Briefing and downstream export

Goal:
- write readable research deliverables
- optionally emit downstream plot-pipeline inputs

Typical outputs:
- briefing artifacts
- exports
- Feishu delivery artifacts / notifications
- downstream handoff files

Delivery default:
- user-visible briefing delivery defaults to Feishu in the current conversation
- workflow implementations must not hardcode Telegram chat ids as the only delivery target
- if a fallback target is needed, make it configurable via environment or wrapper, not source hardcode

## Handoff rule

If the outcome is "this movie should move into production writing":
- hand off to 创作流 Stage 0 if project scope is not yet locked
- hand off to 创作流 Stage 1 if project scope is already locked and only research reuse is needed

## Not part of this flow

The following belong to the 创作流, not the 研报流:
- project-level structure assembly after a movie is selected for production
- today's bot2 conversation distillation for writing guidance
- formal Gemini PRO writing
