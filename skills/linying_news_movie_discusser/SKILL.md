---
name: linying_news_movie_discusser
description: 知识讨论：将深度研究报告和当日新闻碰撞，产出具体结合方案。不是总结，是碰撞。触发条件：deep_research完成后，或手动说"讨论今日结合方案"。模型：minimax-direct MiniMax-M2.7。
---

# linying_news_movie_discusser

深度知识 + 当日新闻 → 具体结合方案。

## 核心原则

**不是总结，是碰撞。**

禁止出现：
- ❌ "这部电影讲梦想，和当下压力大的社会情绪契合"
- ❌ "反映了老龄化问题"
- ❌ "这部电影很有教育意义"

必须出现：
- ✅ "第00:19:48的气球飞屋场景，对应今天新闻'某地楼市松绑'，可以从'房产执念vs生活本质'角度切入"
- ✅ "蒙兹被质疑造假，对应今天'某网红人设崩塌'事件，可以从'证明清白vs活在当下'角度"

## 输入

1. 当日新闻：`projects/linying/deep_research/{date}_recommendation.json`
2. 深度报告群：已完成的 `deep_research/{movie_id}/latest.json`
3. 只读取 Step 2 标记为 `"status": "completed"` 的电影

## 输出

写入：`projects/linying/deep_research/{date}_final_report.json`

```json
{
  "date": "2026-03-20",
  "news_items": [
    { "headline": "具体新闻1", "source": "来源", "event_type": "社会/财经/娱乐" },
    { "headline": "具体新闻2", "source": "来源", "event_type": "社会/财经/娱乐" }
  ],
  "final_recommendations": [
    {
      "movie_id": "UP-2009",
      "priority": 1,
      "news_item": "匹配的这条新闻",
      "movie_scene": {
        "timestamp": "00:18:49",
        "description": "卡尔让气球带着房子飞向天空"
      },
      "integration_angle": "从'执念与放下'角度切入：卡尔为了兑现对艾丽的承诺，带着整座房子出发，但最终学会放手",
      "narration_direction": "先说新闻事件（某地房贷政策/房屋买卖纠纷），引出'我们对房子的执念'，再切电影：卡尔用气球带走房子出发，最后放手。形成对比：真正的家不是房子，是记忆",
      "english_terms_opportunity": [
        { "term": "clear his name", "context": "蒙兹的执念", "scene": "00:01:44" },
        { "term": "just a house", "context": "卡尔的释怀", "scene": "01:25:54" }
      ],
      "confidence": "high",
      "rejected_angles": [
        "从'气球升空原理'角度（太科普，不契合新闻）"
      ]
    }
  ],
  "skipped_movies": [
    { "movie_id": "XXX", "reason": "深度报告未完成" }
  ]
}
```

## Prompt 设计要点

```
讨论框架：
1. 逐部电影的深度报告过一遍（关键情节 + 主题 + 创作背景）
2. 逐条新闻对应进去
3. 对每对 新闻×电影 问：
   - 这个情节能和这条新闻产生什么化学反应？
   - 不是主题像不像，是能不能讲出一个让人眼前一亮的观点
4. 找出最有可能出彩的2-3个结合点
5. 每个结合点必须包含：
   - 新闻事件（具体）
   - 电影时间戳
   - 切入角度（一句话）
   - 解说方向（50字以内）
```

## 结果验证

讨论完成后，给出：
- `final_recommendations` 条数（≤5）
- 每条含 `confidence` 评级（high/medium/low）
- 明确说明为什么其他候选没有被采纳（`rejected_angles`）

## 完成后

触发 Telegram 摘要推送（09:00 cron 负责读取此文件并推送）。
