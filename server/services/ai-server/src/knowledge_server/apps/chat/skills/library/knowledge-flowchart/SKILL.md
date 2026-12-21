---
name: knowledge-flowchart
description: "绘制 Mermaid 流程图/时序图/状态机并校验语法。"
---

# 流程图与架构图绘制

1. 若基于规程、应急预案或运维手册绘图，先调用 `kb.list_bases` 与 `kb.search`（必要时 `kb.read_chunk`）检索原文；节点标签必须忠实写入原文的具体检查项、判定阈值（如温度/压力/压差上下限）与安全红线，严禁编造原文未提及的设备或处置步骤；通用工艺或用户口述流程可直接成图。
2. 优先调用 `diagram.render` 传入 `title` 与纯 Mermaid v11 `code`（不含 ``` 围栏；状态机优先 `stateDiagram-v2`）。
3. 语法铁律：
   - 节点文字含括号 `()`、冒号 `:`、井号 `#`、不等号 `>=`/`<=`、百分比 `%` 或引号时，必须用英文双引号包住，如 `A["2#冷机 (COP < 4.5)"]`。
   - `classDef` / `class` 样式声明必须放在 `flowchart TD` / `flowchart LR` 首行声明之后。
   - 泳道或分组使用 `subgraph`；禁止在标签里写 HTML 标签。
4. 若 `diagram.render` 返回语法校验失败，根据错误行号修正 `code` 并重新调用；卡片由界面自动展示，正文中严禁重复粘贴 ```mermaid 源码或写图片链接，只需用 2–3 句概括核心流程并保留对应知识库角标 `①②`。

复杂子图、状态机与时序图范例见 [Mermaid v11 绘图规范](references/mermaid-guide.md)。
