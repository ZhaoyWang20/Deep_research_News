# START HERE

给第一次接手这个仓库的人类或 AI 的最短入口说明。

## 先读哪三个文件

1. `workflows/linying-research-flow/WORKFLOW.md`
2. `workflows/linying-deep-research/WORKFLOW.md`
3. `README.md`

如果你是在 OpenClaw/Feishu 里把这个仓库交给另一个 AI 执行，直接再读：

4. `OPENCLAW_FEISHU_START_PROMPT.md`

## 为什么要按这个顺序

- `workflows/linying-research-flow/WORKFLOW.md` 定义顶层边界：研报流是什么、做到哪里停、和创作流怎么分家
- `workflows/linying-deep-research/WORKFLOW.md` 定义研报子流程本体：阶段、产物、缓存和 review 原则
- `README.md` 解释本公开仓里实际带了哪些实现、哪些目录只是占位、哪些外部依赖没随仓库一起发布

## 然后按任务分流

### 想执行完整研报流

看：

1. `scripts/linying_workflow/workflow_master.js`
2. `skills/linying_news_fetcher/scripts/news_fetcher.js`

运行：

```bash
node scripts/linying_workflow/workflow_master.js
```

### 想调新闻抓取

看：

1. `skills/linying_news_fetcher/scripts/news_fetcher.js`
2. `config/news_sources.json`

运行：

```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

### 想看 plot pipeline

看：

1. `projects/linying/deep_research/plot_pipeline/README.md`
2. `projects/linying/deep_research/plot_pipeline/WORKFLOW.md`
3. `scripts/plot_pipeline/run.js`

## 不要先从这些地方入手

- 不要先把 `ARCHITECTURE.md` 当成 workflow 真相
- 不要先把 `skills/*.md` 当成顶层规则
- 不要因为 `projects/linying/deep_research/*` 目录里是空的就以为仓库不完整

## 记住这几个边界

- 这个仓库是“研报流”仓库，不是完整“创作流”仓库
- `plot_pipeline` 是可选下游，不是主流程必经步骤
- 公开仓故意不附带每日产物和缓存库
