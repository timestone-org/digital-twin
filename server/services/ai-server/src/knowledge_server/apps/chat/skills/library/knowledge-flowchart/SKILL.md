---
name: knowledge-flowchart
description: "绘制 Mermaid 流程图/时序图/状态机并校验语法。"
---

# 流程图与架构图绘制

1. 若基于规程、应急预案或运维手册绘图，先调用 `kb.list_bases` 与 `kb.search` 检索原文，忠实保留顺序、判定阈值与安全红线；通用工艺或用户口述流程可直接成图。
2. 优先调用 `diagram.render` 传入 `title` 与纯 Mermaid v11 `code`（不含 ``` 围栏）。
3. 语法铁律：
   - 节点文字含括号 `()`、冒号 `:`、井号 `#`、不等号 `>=`/`<=`、百分比 `%` 或引号时，必须用英文双引号包住，如 `A["2#冷机 (COP < 4.5)"]`。
   - `classDef` / `class` 样式声明必须放在 `flowchart TD` / `flowchart LR` 首行声明之后。
   - 泳道或分组使用 `subgraph`；禁止在标签里写 HTML 标签。
4. 若 `diagram.render` 返回语法校验失败，根据错误行号修正 `code` 并重新调用一次；成功后在正文中仅补充简要解读与知识库角标，不必重复粘贴整段源码。

复杂子图、状态机与时序图范例见 [Mermaid v11 绘图规范](references/mermaid-guide.md)。
