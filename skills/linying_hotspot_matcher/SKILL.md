---
name: linying_hotspot_matcher
description: 根据当日新闻匹配候选电影。触发条件：每日04:00自动执行，或手动说"执行电影推荐"。输入当日热点新闻，输出候选电影清单（含具体匹配理由）。模型：minimax-direct MiniMax-M2.7。
---

# linying_hotspot_matcher

根据当日新闻，匹配候选电影，输出结构化推荐清单。

## 输入

**第一步：确保新闻文件存在**
脚本路径：`skills/linying_news_fetcher/scripts/news_fetcher.js`
```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```
如果 `data/hotspot_news/latest.json` 不存在或超过4小时，先执行上面的脚本抓取。

读取当日新闻：
- 主路径：`data/hotspot_news/latest.json`
- 格式：结构化 JSON，含平台来源、相关度评分、标签（冲突/情绪/符号/类别）、深度摘要
- 来源：微博热搜 + B站热榜 + 百度热搜 + tophub聚合（共4个平台）

**字段说明（news[] 每个元素）：**
```json
{
  "title": "热搜标题",
  "platform": "微博/B站/百度",
  "relevance_score": 0.65,
  "relevance_reason": "匹配: 房产, 婚姻",
  "tags": {
    "category": ["社会"],
    "emotion": ["愤怒"],
    "conflict": ["婚姻情感"],
    "symbol": ["房产符号"]
  },
  "deep_content": {
    "summary": "深度摘要（前500字）",
    "key_persons": ["人物1", "人物2"],
    "key_numbers": ["35岁", "500万"]
  }
}
```

读取历史推荐记录（避免重复推荐近期已推电影）：
- `projects/linying/deep_research/recommendation_history.json`

## 读取现有电影知识库

扫描已有深度研究报告：
- 路径：`projects/linying/deep_research/{movie_id}/latest.json`
- 提取每部电影的核心主题和情节关键词

## 输出

写入：`projects/linying/deep_research/{date}_recommendation.json`

```json
{
  "date": "2026-03-20",
  "execution_time": "04:00",
  "news_summary": [
    "新闻1：具体事件描述",
    "新闻2：具体事件描述"
  ],
  "candidates": [
    {
      "movie_id": "UP-2009",
      "title": "飞屋环游记",
      "match_score": 0.85,
      "matched_news": "匹配的具体新闻事件",
      "match_reason": "这部电影某情节与该新闻事件的关联点",
      "has_research_cache": true,
      "confidence": "high/medium/low"
    }
  ],
  "total_candidates": 3
}
```

## Prompt 设计要点

**严格要求（必须执行）：**
- 新闻已经是结构化的，不要再抽象化
- 用每条新闻的 `title` + `deep_content.summary` 作为匹配依据
- 每部电影匹配时必须引用：哪条新闻 + 哪个具体情节/主题 + 具体结合点
- 优先使用 `relevance_score` ≥ 0.5 的新闻（已有AI预筛选）
- 推荐历史中最近7天已推荐的同部电影，置信度降级

**输出格式：**
- 先列出当日新闻（3-5条具体事件）
- 再列出候选电影（3-5部）
- 每部给出：matched_news + match_reason + 置信度
