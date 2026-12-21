---
name: knowledge-data-analysis
description: "查点位历史并调用算子做统计分析与图表。"
---

# 工业数据分析与可视化

1. **先拿真实标识与完整明细**：涉及设备历史数据时，先调用 `collect.search_points` 获取真实 `node_key`（多设备歧义立即调 `user.ask`，勿正文反问），再调用 `collect.query_history` 拉取分桶聚合序列（指定起止时间时省略 `last_window`）。涉及知识库报表跨块表格时，先用 `kb.read_chunk` 读全相邻块取齐全部各期明细，绝不拿单个均值或把“均值”行混入明细。
2. **严禁心算与编造**：凡涉及多时段累加、加权比值（`weighted_ratio` 两侧数组必须等长对齐、缺失处保留 `null`）、同环比、多序列对比、相关性、异常检测或单位换算，必须分算子调用 `analysis.compute`；若报 `invalid_arguments` 必须修正参数重调直至成功。历史查询失败或无数据时直接告知无数据，严禁编造数值。
3. **缺失值红线**：传感器中断或空桶为 `null`，严禁当作 `0` 参与统计；停机 `0` 值与运行期区分说明（利用 `nonzero_avg`）。
4. **可视化出图与引用**：趋势、对比或占比调用 `chart.render`（无数据时不调用）。卡片由界面自动展示，正文严禁写 `![](chart.echarts.v1)` 或任何外部图片链接；引用了知识库数据的结论仍须保留对应 `①②` 角标。

算子参数映射与典型分析套路见 [数据分析算子手册](references/analysis-guide.md)。
