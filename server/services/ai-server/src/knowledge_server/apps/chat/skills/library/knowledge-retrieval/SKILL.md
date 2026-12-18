---
name: knowledge-retrieval
description: "在会话限定的知识库中查手册、报告或规程资料，按系统角标给出可核查回答。"
---

# 资料检索与引用

1. 先用 `kb.list_bases` 获取库 ID 与 `documents_preview` 确认收录范围。
2. 用 `kb.search` 传空格分隔的核心词（保留日期、型号与标准号）；未命中时拆短词重试，缺上下文用 `kb.read_chunk`。
3. 每句资料结论只挂实际支撑它的 `mark`；系统负责编号和引用列表，不编造角标，不暴露工具名。
4. 冲突并列，缺项说明已收录范围；若问设备运行值或限值设定且库无手册，改查采集点位。

涉及长文、截断或引用核对时，读取 [检索与引用](references/retrieval.md)。
