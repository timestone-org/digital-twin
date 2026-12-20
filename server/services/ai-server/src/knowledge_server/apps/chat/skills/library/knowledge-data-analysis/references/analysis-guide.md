# 数据分析算子手册

## 1. 算子选用对照

| 分析问题 | 选用 `operation` | 关键入参 |
|---|---|---|
| 单/多序列均值、总和、极值、非零运行均值 | `summary` | `series: [{name, values, labels?}]` |
| 综合 COP / 能效比及比标准多耗电量 | `weighted_ratio` | `numerator`, `denominator`, `scale_hours`（如日均功率转电量传 24）, `target_ratio` |
| 同比/环比绝对差与增长率 | `period_change` | `current`, `baseline` |
| 多设备对比 + 同时低负荷/超限重叠时段 | `compare_series` | `series`（≥2条）, `labels`, `low_threshold` / `high_threshold` |
| 环境参数（湿球温度）与能效相关性 | `correlation` | `series`（2条等长序列） |
| 异常点检测（区分缺失值与真实异常） | `anomaly_detect` | `series`（1条）, `method`: `zscore`/`iqr`/`threshold` |
| 跨文档单位统一（`万kWh` ↔ `kWh` 等） | `unit_convert` | `values`, `from_unit`, `to_unit` |

## 2. 推荐分桶粒度
- 1–6 小时窗口：`interval="5m"` 或 `"15m"`
- 24 小时 / 今日窗口：`interval="1h"`
- 7 天 / 30 天窗口：`interval="1d"`（查看小时级峰谷用 `"1h"`）

## 3. 图表规范
- 单量纲对比：用 `line` 或 `bar`，省略 `y_axes` 或给 1 个纵轴。
- 双量纲（如电量柱状 + 室外温度折线）：`chart_type="line_bar"`，配置 2 个 `y_axes`，右轴系列显式设 `y_axis_index=1`。
