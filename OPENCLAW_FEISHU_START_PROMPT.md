# OpenClaw / Feishu Start Prompt

把这个仓库交给另一个 AI 在 OpenClaw / Feishu 当前会话里执行时，优先直接复制下面的 prompt。

## 使用前提

- 当前工作目录已经在本仓库根目录
- 当前会话允许该 AI 直接执行命令
- 如果要把结果发回当前 Feishu 会话，运行环境已经配置好：
  - `LINYING_DELIVERY_CHANNEL=feishu`
  - `LINYING_DELIVERY_TARGET` 或 `LINYING_FEISHU_OPEN_ID`

## 通用启动 Prompt

复制下面整段：

```text
你现在负责执行这个仓库里的官方林影研报流。不要先从 skills 或 ARCHITECTURE 文档推断规则，先读取 workflow 真相源。

先按这个顺序读取：
1. workflows/linying-research-flow/WORKFLOW.md
2. workflows/linying-deep-research/WORKFLOW.md
3. README.md
4. START_HERE.md
5. 如果需要补上下文，再读 projects/linying/deep_research/ARCHITECTURE.md 和 projects/linying/deep_research/REVIEW_PROTOCOL.md

然后遵守以下执行规则：
1. 以 workflows/ 下的文档作为唯一 workflow 真相源；skills 和 ARCHITECTURE 只作为实现/上下文补充
2. 官方主执行入口是 scripts/linying_workflow/workflow_master.js
3. 如果只是调新闻抓取，才单独使用 skills/linying_news_fetcher/scripts/news_fetcher.js
4. 默认执行边界止步于 briefing / export；除非用户明确要求，不要进入创作流
5. 如果用户的任务里包含明确新闻、事件、议题或衍生问题，优先把原句作为 --user-intent 交给 workflow_master.js，让它进入聚焦新闻模式
6. 如果用户只是说“进行研报流”而没有给具体事件，就运行默认全量新闻流
7. 如果运行环境已经配置 Feishu 投递，默认把用户可见结果回到当前 Feishu 会话；不要硬编码 Telegram 或其他旧出口
8. 不要擅自创建新的平行规则文档；若发现规则冲突，引用 workflow 文件并说明冲突点
9. 完成后汇报：执行的是哪种模式、核心输出文件路径、是否已投递到当前会话、若失败卡在什么步骤

执行路径优先级：
- 完整研报流：node scripts/linying_workflow/workflow_master.js
- 聚焦事件研报流：node scripts/linying_workflow/workflow_master.js --user-intent "<用户原句>"
- 单独测试抓新闻：node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json

如果用户没有要求你修仓库本身，就优先执行 workflow，而不是先改代码。
```

## 聚焦事件版 Prompt

当你已经知道这次要围绕某个事件跑研报流时，直接复制下面整段，把 `<事件原句>` 换成用户给出的自然语言：

```text
你现在负责在当前 OpenClaw / Feishu 会话里执行这个仓库的官方林影研报流。

先读取：
1. workflows/linying-research-flow/WORKFLOW.md
2. workflows/linying-deep-research/WORKFLOW.md
3. README.md
4. START_HERE.md

本次任务是围绕下面这个事件跑聚焦研报流：
<事件原句>

执行要求：
1. 不要把事件缩成过度简化的几个关键词，优先保留用户原句语义
2. 使用 scripts/linying_workflow/workflow_master.js 作为唯一主入口
3. 用 --user-intent 传入上面的事件原句，让 workflow 自己决定 focus query、深挖问题和扩搜
4. 默认止步于 briefing / export，不进入创作流
5. 若环境已配置 Feishu 投递，结果默认回当前会话
6. 完成后返回：本次 focus query、主要输出路径、最终是否形成 briefing、若失败则说明失败步骤

直接执行：
node scripts/linying_workflow/workflow_master.js --user-intent "<事件原句>"
```

## 无头执行版 Prompt

如果当前要求“尽量无头、不要人工调试”，复制下面整段：

```text
你现在负责无头执行这个仓库里的官方林影研报流。

先读取：
1. workflows/linying-research-flow/WORKFLOW.md
2. workflows/linying-deep-research/WORKFLOW.md
3. README.md

执行原则：
1. 优先使用现有公开新闻源、RSS、搜索新闻源和可无头获取的数据源
2. 能无头就无头；只有在公开站点必须登录且 workflow 明确依赖登录态时，才汇报阻断
3. 不要因为 LINYING_HEADLESS=1 就默认关闭 Feishu 投递；若要完全不投递，明确设置 LINYING_DISABLE_DELIVERY=1
4. 默认仍止步于 briefing / export
5. 完成后给出无头执行结果摘要和产物路径

默认命令：
node scripts/linying_workflow/workflow_master.js
```

## 推荐给另一位 AI 的最小交接语

如果你不想贴完整 prompt，至少贴这段：

```text
请先读 workflows/linying-research-flow/WORKFLOW.md、workflows/linying-deep-research/WORKFLOW.md、README.md，再用 scripts/linying_workflow/workflow_master.js 作为官方主入口执行林影研报流。默认止步于 briefing / export；若用户原句里带具体事件，就用 --user-intent 直接传入原句进入聚焦新闻模式。不要把 skills 或 ARCHITECTURE 当成 workflow 真相源。
```

## 这份文档的目的

这份文档不是定义 workflow 规则的地方，只是把“如何把本仓库交给另一个 OpenClaw / Feishu AI”压缩成可复制的启动 prompt。
