---
name: knowledge-data-analysis
description: "查点位历史并调用算子做统计分析与图表。"
---

# 工业数据分析与可视化

1. **先拿真实标识**：涉及设备历史数据时，先调用 `collect.search_points` 获取真实 `node_key`（多设备歧义先 `user.ask`），再调用 `collect.query_history` 拉取分桶聚合序列与基础统计摘要。严禁在未搜点位前填写占位符 `node_key`。
2. **严禁心算多数字**：凡涉及多时段累加、加权比值（如综合 `COP = 总冷量 / 总电耗` 及相对目标 COP 的超额电耗）、同环比、双低负荷重叠、Pearson 相关性、Z-score/IQR 异常检测或单位换算（如 `万kWh` → `kWh`），必须调用 `analysis.compute`。
3. **缺失值红线**：传感器中断或空桶为 `null`，严禁当作 `0` 参与统计；停机 `0` 值与运行期区分说明（利用 `nonzero_avg`）。
4. **可视化出图**：趋势、多设备对比或分项占比调用 `chart.render` 输出交互图表卡片；数值数组必须严格复用工具或文档返回的数据，绝不增删篡改。

算子参数映射与典型分析套路见 [数据分析算子手册](references/analysis-guide.md)。
