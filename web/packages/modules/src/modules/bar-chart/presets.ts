/**
 * @fileoverview 对比柱图外观预设集合。
 */
import type { ConfigPreset } from '@dt/contracts'

import { BAR_RADIUS_DEFAULT } from './options'

// 预设共用的字号与标签色配置
const FONTS = {
  axisLabelFontSize: 11,
  axisNameFontSize: 11,
  legendFontSize: 11,
  tooltipFontSize: 12,
  labelFontSize: 11,
  labelColor: '',
}

// 预设共用的填充与渐变默认配置
const FILL = {
  palette: [],
  barGradient: false,
  barGradientTo: '',
  barTopAlpha: 0.45,
  barOpacity: 1,
}

// 对比柱图内置外观预设列表
export const BAR_CHART_PRESETS: ConfigPreset[] = [
  {
    id: 'rank-bars',
    label: '竖排名',
    hint: '使用并排竖柱与柱顶读数，便于比较各项高低，适合实时数据。',
    config: {
      chartStyle: 'grouped',
      barShape: 'rect',
      barWidth: null,
      barRadius: BAR_RADIUS_DEFAULT,
      ...FILL,
      xLabelInterval: '',
      yScale: false,
      boundaryGap: true,
      showDataZoom: false,
      showLegend: true,
      showTooltip: true,
      showValueLabel: true,
      animation: false,
      animationDuration: 600,
      ...FONTS,
    },
  },
  {
    id: 'rank-horizontal',
    label: '横排名',
    hint: '类目显示在左侧，适合较长名称；读数显示在条形右侧，适用于窄高模块。',
    config: {
      chartStyle: 'horizontal',
      barShape: 'rect',
      barWidth: 18,
      barRadius: BAR_RADIUS_DEFAULT,
      ...FILL,
      xLabelInterval: '0',
      yScale: false,
      boundaryGap: true,
      showDataZoom: false,
      showLegend: false,
      showTooltip: true,
      showValueLabel: true,
      animation: false,
      animationDuration: 600,
      ...FONTS,
    },
  },
  {
    id: 'stacked-hours',
    label: '分时堆叠',
    hint: '按时间桶堆叠以展示总量与构成，并提供缩放条；时间桶较多时自动抽稀标签。',
    config: {
      chartStyle: 'stacked',
      barShape: 'rect',
      barWidth: null,
      barRadius: 0,
      ...FILL,
      xLabelInterval: '',
      yScale: false,
      boundaryGap: true,
      showDataZoom: true,
      showLegend: true,
      showTooltip: true,
      showValueLabel: false,
      animation: false,
      animationDuration: 600,
      ...FONTS,
    },
  },
  {
    id: 'share-percent',
    label: '构成占比',
    hint: '每列归一化为 100%，用于比较构成而非总量。整列数据缺失时保持空白，不显示为 0%。',
    config: {
      chartStyle: 'percent',
      barShape: 'rect',
      barWidth: null,
      barRadius: 0,
      ...FILL,
      xLabelInterval: '',
      yScale: false,
      boundaryGap: true,
      showDataZoom: false,
      showLegend: true,
      showTooltip: true,
      showValueLabel: true,
      animation: false,
      animationDuration: 600,
      ...FONTS,
    },
  },
  {
    id: 'balance-diverging',
    label: '正负对比',
    hint: '数值轴按最大绝对值向两侧对称展开，便于比较回馈与用电；负值按实际方向向下显示。',
    config: {
      chartStyle: 'diverging',
      barShape: 'rect',
      barWidth: null,
      barRadius: BAR_RADIUS_DEFAULT,
      ...FILL,
      xLabelInterval: '',
      yScale: false,
      boundaryGap: true,
      showDataZoom: false,
      showLegend: true,
      showTooltip: true,
      showValueLabel: true,
      animation: false,
      animationDuration: 600,
      ...FONTS,
    },
  },
]
