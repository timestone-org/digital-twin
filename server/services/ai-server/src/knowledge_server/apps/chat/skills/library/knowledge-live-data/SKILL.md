---
name: knowledge-live-data
description: "查询实时点位、报警与上下限设定值并打开只读实时卡片，支持歧义多选与数据源区分。"
---

# 实时点位

1. `collect.search_points` 传原始编码或设备与测量量短词（含报警与上限设定点位）；空或无关时拆短词重试，`source_id` 未限定时省略。
2. 唯一匹配或用户确认的每个 node_key 分别调用 `collect.watch_point`，全部成功后结束查询。
3. 回执只代表卡片创建。现场值、时间与质量以卡片为准，不编造值或引用。

歧义、多选、降级或查询失败时，先读 [实时查询](references/live-data.md)。
