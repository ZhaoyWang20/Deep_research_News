# Deep Research News

林影研报流的源码、配置和规范文档快照。

这个仓库聚焦“新闻 -> 候选电影/议题 -> 深研 -> briefing”的主流程，以及当前保留的可选 `plot_pipeline` 子线文档与协调脚本；创作流本身不在这里维护。

## 当前包含

- `workflows/linying-research-flow/WORKFLOW.md`
- `workflows/linying-deep-research/WORKFLOW.md`
- `scripts/linying_workflow/workflow_master.js`
- `skills/linying_news_fetcher/scripts/news_fetcher.js`
- `projects/linying/deep_research/config/*`
- `projects/linying/deep_research/plot_pipeline/*` 的文档、模板与协调脚本

## 当前不包含

- 每日运行产物：`raw_news/`、`briefings/`、`exports/`、`review_logs/`、`stages/`
- `movie_library/`、`daily_links/`、`plot_library/` 的缓存与历史数据
- 创作流项目目录和项目级输出

## 快速开始

1. 安装依赖：`npm install`
2. 按需设置环境变量，参考 `.env.example`
3. 运行新闻抓取：

```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

4. 运行深研主流程：

```bash
node scripts/linying_workflow/workflow_master.js
```

5. 聚焦某个事件：

```bash
node scripts/linying_workflow/workflow_master.js --user-intent "就霍尔木兹海峡封锁事件，进行研报流"
```

## 环境说明

- `MINIMAX_API_KEY`：MiniMax 调用凭证
- `LINYING_SUMMARY_BASE_URL`：摘要接口地址，默认 `https://api.minimaxi.com/anthropic/v1/messages`
- `LINYING_DELIVERY_CHANNEL` / `LINYING_DELIVERY_TARGET`：投递通道和目标
- `LINYING_FEISHU_OPEN_ID` 或 `LINYING_DEFAULT_FEISHU_TARGET`：Feishu 默认投递对象
- `LINYING_BROWSER_*`：Playwright/CDP 浏览器配置
- `LINYING_PRO_WRITER_SCRIPT`：可选，plot pipeline 手工/外部 PRO writer 脚本入口

## 备注

- 为了公开发布，仓库里的脚本已经去掉本机绝对路径、硬编码密钥和固定 Feishu 目标。
- `plot_pipeline` 仍是可选下游线路；它的 `linying_pro_writer` provider 依赖外部执行环境，仓库里只保留了当前接线脚本与协议文档。
- 创作流 handoff 目标仓库是 `Creative-Workflow`，这里不重复维护。
