---
name: knowledge-live-data
description: "仅查现场仪表实时点位开卡片；统计/手册/报警方案查库。"
---

# 实时点位

1. 仅查仪表实时(统计/手册/报警查库)；`collect.search_points` 传编码/短词，空/无关拆词或改查库，`source_id` 未限定略。
2. 确认后逐个调 `collect.watch_point`。
3. 回执只代表卡片创建。现场值、时间与质量以卡片为准，不编造值或引用。

歧义、多选、降级或失败时，先读 [实时查询](references/live-data.md)。
