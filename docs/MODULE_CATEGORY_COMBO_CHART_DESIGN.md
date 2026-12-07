# 类目组合图

`category-combo-chart` 按离散的工序、业务类型或日期标签展示多个系列。每个系列可独立使用柱形、折线或面积，选择左轴或右轴。

`categories` 每行给出一个类目，标签内的 `|` 表示换行。`series[].values` 按相同顺序填写逗号分隔的数值，空项和 `null` 保留缺口。额外的数值截到类目数；较短的系列保留末尾缺测。设置左右轴的上限、步长和单位后，两种量纲可以在一张图中比较。

例如三个类目“一月、二月、三月”配客流柱形 `40,,78` 和耗时面积 `3,5,7`。客流选右轴、耗时选左轴，二月的客流缺口不会改变耗时的对齐位置。

[模块清单](../web/packages/modules/src/modules/category-combo-chart/manifest.ts) · [组合与缺测测试](../web/packages/modules/tests/modules/category-combo-chart/options.spec.ts)
