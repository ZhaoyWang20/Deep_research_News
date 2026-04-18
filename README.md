# Deep Research News

林影研报流的公开源码、配置和规范文档仓库。

这个仓库只负责“新闻 -> 候选电影/议题 -> 深研 -> briefing”的研报链路，以及当前仍保留的可选 `plot_pipeline` 子线文档与协调脚本。创作流本体不在这里维护。

## 先说结论

如果你是第一次拿到这个仓库的人类或 AI，不要先从 `skills/`、`ARCHITECTURE.md` 或具体脚本开始。

正确入口顺序是：

1. `workflows/linying-research-flow/WORKFLOW.md`
2. `workflows/linying-deep-research/WORKFLOW.md`
3. 再按你的任务选择实现入口

也可以直接看根目录的 `START_HERE.md`。
如果你是要把这套研报流交给 OpenClaw/Feishu 里的另一个 AI，直接看根目录的 `OPENCLAW_FEISHU_START_PROMPT.md`。

## 这几个目录分别是什么

- `workflows/`：唯一的 workflow 真相源。规则冲突时，以这里为准。
- `scripts/`：实际执行脚本。它们实现 workflow，但不是 workflow 权威。
- `projects/linying/deep_research/`：项目上下文、配置、运行输出目录占位、plot pipeline 文档。
- `skills/`：执行适配层和角色说明，帮助调用具体步骤，但不定义总流程真相。
- `config/`：新闻源配置等全局输入。
- `data/`：抓取新闻的默认输出目录占位。

## 其他 AI 应该从哪里入手

### 1. 想先理解“这个仓库到底做什么”

先读：

1. `workflows/linying-research-flow/WORKFLOW.md`
2. `workflows/linying-deep-research/WORKFLOW.md`
3. `README.md`

这是顶层边界、阶段定义、产物归属和停止条件。

### 2. 想直接跑完整研报流

先读：

1. `workflows/linying-research-flow/WORKFLOW.md`
2. `workflows/linying-deep-research/WORKFLOW.md`
3. `scripts/linying_workflow/workflow_master.js`

真正的主 orchestrator 是：

```bash
node scripts/linying_workflow/workflow_master.js
```

聚焦某个新闻/事件时：

```bash
node scripts/linying_workflow/workflow_master.js --user-intent "就霍尔木兹海峡封锁事件，进行研报流"
```

### 3. 想排查新闻抓取为什么不工作

先读：

1. `skills/linying_news_fetcher/scripts/news_fetcher.js`
2. `config/news_sources.json`
3. `workflows/linying-research-flow/WORKFLOW.md` 里 Stage 0 的说明

最短测试命令：

```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

### 4. 想排查候选电影、深研、briefing 逻辑

先读：

1. `scripts/linying_workflow/workflow_master.js`
2. `workflows/linying-deep-research/WORKFLOW.md`
3. `projects/linying/deep_research/ARCHITECTURE.md`
4. `projects/linying/deep_research/REVIEW_PROTOCOL.md`

注意：

- `ARCHITECTURE.md` 是历史设计/项目上下文，不是 workflow 真相源。
- 真正规则冲突时，仍以 `workflows/` 为准。

### 5. 想看 plot pipeline 和研报流如何接线

先读：

1. `projects/linying/deep_research/plot_pipeline/README.md`
2. `projects/linying/deep_research/plot_pipeline/WORKFLOW.md`
3. `scripts/linying_workflow/plot_pipeline_coordinator.js`
4. `scripts/plot_pipeline/run.js`

注意：

- `plot_pipeline` 是可选下游，不是研报主流程的必经步骤。
- 当前仓库保留了文档、模板和协调脚本，但不包含完整的外部 PRO writer 执行环境。

## 一张目录地图

```text
.
├── README.md
├── START_HERE.md
├── OPENCLAW_FEISHU_START_PROMPT.md
├── .env.example
├── config/
│   └── news_sources.json
├── data/
│   └── hotspot_news/
├── workflows/
│   ├── linying-research-flow/WORKFLOW.md
│   ├── linying-deep-research/WORKFLOW.md
│   ├── agent-collaboration/WORKFLOW.md
│   └── STATUS_MODEL.md
├── scripts/
│   ├── linying_workflow/
│   │   ├── workflow_master.js
│   │   ├── workflow_resume_c.js
│   │   ├── backfill_movie_library.js
│   │   └── plot_pipeline_coordinator.js
│   ├── plot_pipeline/
│   └── fetch_news_sources.js
├── skills/
│   ├── linying_news_fetcher/
│   ├── linying_deep_research/
│   ├── linying_hotspot_matcher/
│   ├── linying_news_movie_discusser/
│   └── linying_reviewer/
└── projects/linying/deep_research/
    ├── ARCHITECTURE.md
    ├── REVIEW_PROTOCOL.md
    ├── config/
    ├── plot_pipeline/
    ├── raw_news/
    ├── briefings/
    ├── exports/
    ├── review_logs/
    ├── stages/
    ├── movie_library/
    ├── daily_links/
    └── plot_library/
```

## 仓库边界

这个仓库当前包含：

- 顶层 workflow 文档
- 新闻抓取脚本和新闻源配置
- 研报主 orchestrator
- 审核/匹配/深研相关 skill 文档
- 项目级配置文件
- plot pipeline 的文档、模板和协调脚本

这个仓库当前不包含：

- 每日运行产物：`raw_news/`、`briefings/`、`exports/`、`review_logs/`、`stages/`
- 电影缓存库内容：`movie_library/`
- 每日新闻绑定缓存：`daily_links/`
- plot pipeline 历史运行结果：`plot_library/`
- 创作流项目目录和创作流正式执行文件

这些目录在仓库里被保留为空目录占位，是为了让别人知道运行后会往哪里写。

## 外部依赖和断点

这是别的 AI 最容易误判的地方：

- `workflows/linying-research-flow/WORKFLOW.md` 会提到创作流 handoff，但创作流不在本仓库里维护。
- `plot_pipeline` 默认提到 `linying_pro_writer`，但这里没有完整的外部执行环境，只保留了接线脚本和手工/恢复协议。
- 某些历史文档仍会提到 Telegram/旧投递口径；实际公开版主脚本已改成环境变量驱动，不再硬编码。

换句话说：

- 这个仓库能完整表达“研报流怎么定义、怎么实现、从哪跑起来”
- 但它不是“林影全部生产系统”的全集

## 第一次跑通的最短路径

1. 安装依赖：

```bash
npm install
```

2. 按需配置环境变量，参考 `.env.example`

3. 单独测新闻抓取：

```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

4. 再跑主流程：

```bash
node scripts/linying_workflow/workflow_master.js
```

5. 如果是聚焦新闻：

```bash
node scripts/linying_workflow/workflow_master.js --user-intent "就霍尔木兹海峡封锁事件，进行研报流"
```

## 关键环境变量

- `MINIMAX_API_KEY`：MiniMax 调用凭证
- `LINYING_SUMMARY_BASE_URL`：摘要接口地址，默认 `https://api.minimaxi.com/anthropic/v1/messages`
- `LINYING_SUMMARY_MODEL`：摘要模型名
- `LINYING_DELIVERY_CHANNEL` / `LINYING_DELIVERY_TARGET`：投递通道和目标
- `LINYING_FEISHU_OPEN_ID` 或 `LINYING_DEFAULT_FEISHU_TARGET`：Feishu 默认投递对象
- `LINYING_BROWSER_*`：Playwright/CDP 浏览器配置
- `LINYING_PRO_WRITER_SCRIPT`：可选，plot pipeline 外部 PRO writer 脚本入口

## 给后续 AI 的工作约束

- 如果要判断“规则是什么”，先读 `workflows/`，不要先读 `skills/`
- 如果要判断“脚本从哪里跑”，先看 `scripts/linying_workflow/workflow_master.js`
- 如果要理解历史设计权衡，可以读 `projects/linying/deep_research/ARCHITECTURE.md`
- 如果任务是“执行研报流”，默认止步于 briefing / export，不自动进入创作流
- 如果看到空的输出目录，不代表缺文件；公开仓就是故意不附带运行产物

## 备注

- 为了公开发布，仓库里的脚本已经去掉本机绝对路径、硬编码密钥和固定 Feishu 目标。
- 如果你准备把这个仓库当作“可直接上线的完整生产环境”，还需要补齐外部投递环境、浏览器登录态、运行时状态文件和创作流对接仓库。
- 如果你要在 OpenClaw/Feishu 当前会话里把这套研报流交接给另一个 AI，优先复用 `OPENCLAW_FEISHU_START_PROMPT.md` 里的现成 prompt，而不是临时口述。
