---
name: linying_news_fetcher
description: 林影研报新闻获取。触发条件：每日04:00自动执行，或手动说"抓新闻"。多平台聚合抓取：微博/B站/百度/知乎(Playwright) + Reuters/BBC/NPR/Guardian/Bloomberg/CNN(RSS) + Trump/WhiteHouse/FoxNews(Nitter)。自动筛选+选择性深度读取+结构化输出。模型：直接执行脚本，无需模型。
---

# linying_news_fetcher

获取当日新闻，多语言多平台聚合，自动筛选。

## 执行命令

```bash
node skills/linying_news_fetcher/scripts/news_fetcher.js data/hotspot_news/latest.json
```

## 数据来源

### 中文热榜（HTTP JSON API）
- 微博热搜（weibo.com/ajax/side/hotSearch）
- B站热榜（api.bilibili.com/ranking）
- 百度实时热搜（top.baidu.com/api）
- 知乎热榜（Playwright 渲染页）

### 英文媒体（RSS）
- Reuters / BBC / NPR / The Guardian / Bloomberg / CNN

### X/Twitter（Nitter RSS）
- @realDonaldTrump / @POTUS / @FoxNews / @SecDef

## 输出格式

写入：`data/hotspot_news/latest.json`

```json
{
  "date": "2026-03-21",
  "fetch_time": "2026-03-21T04:00:00",
  "stats": {
    "total": 73,
    "zh": 44,
    "en": 29,
    "pass": 7,
    "deep_read": 5
  },
  "news": [
    {
      "id": "base64...",
      "lang": "zh",
      "platform": "微博",
      "rank": 1,
      "title": "热搜标题",
      "url": "https://...",
      "description": "描述",
      "score": 0.72,
      "matchedKws": ["离婚", "情感"],
      "today_reason": "匹配: 离婚, 情感",
      "mechanism_tags": ["情感冲突"],
      "tags": {
        "category": ["社会"],
        "emotion": ["震惊"],
        "conflict": ["情感冲突"],
        "symbol": []
      },
      "deep": {
        "sum": "深度摘要（前500字）",
        "per": ["人物1", "人物2"],
        "num": ["35岁", "500万"]
      },
      "fetch_time": "2026-03-21T04:00:00"
    }
  ]
}
```

## 字段说明

| 字段 | 说明 |
|---|---|
| `score` | AI预筛相关度（0.0-1.0），≥0.4达标 |
| `matchedKws` | 匹配到的关键词 |
| `today_reason` | 为什么今天值得看 |
| `mechanism_tags` | 机制性标签（用于movie matching）|
| `deep.sum` | 深度摘要（前500字）|
| `deep.per` | 涉及的关键人物 |
| `deep.num` | 关键数字（事件规模）|

## 调用时机

- **每日04:00**：由 `linying-yanbao-daily-0400` cron 自动调用
- **手动**：说"抓新闻"

## 注意事项

- BBC RSS 被重定向，换用 World 版：`http://feeds.bbci.co.uk/news/world/rss.xml`
- 知乎/X 需要 Playwright 渲染，脚本内自动处理
- 深度读取最多5条（按 score 排序）
