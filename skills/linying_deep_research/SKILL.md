---
name: linying_deep_research
description: 对候选电影做多来源深度研究。用在林影 deep research 流程需要为候选片生成研究材料、briefing、缓存与下游 plot pipeline 输入时。
---

# linying_deep_research

这是执行适配层，不是 workflow 真相源。

Canonical workflow:
- `workflows/linying-deep-research/WORKFLOW.md`

如果本文件与 canonical workflow 冲突：
- canonical workflow 优先

## 用途

用于执行林影 deep research 流程中的单片研究或相关研究步骤。

## 本文件负责

- 触发条件
- 输入输出
- 执行侧注意事项
- 指向 canonical workflow

## 本文件不负责

- 定义长期默认架构
- 定义全局缓存制度
- 定义全局状态机
- 定义 project-level 目录真相

## 运行口径

- 研究结果、briefing、exports、review logs、movie library 等结构，以 `workflows/linying-deep-research/WORKFLOW.md` 为准
- 旧 `latest.json` 风格输出只能视为历史兼容产物，不再作为当前主结构口径
- project 目录里的研究产物属于输出层，不是 workflow 权威层

## 执行约束

- 按 canonical workflow 的步骤执行
- 需要缓存、library、briefing、review 或下游 plot pipeline 接线时，统一读取 canonical workflow
- 若新增输出文件类型，先更新 canonical workflow，再更新执行实现
