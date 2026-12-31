/**
 * @fileoverview calendar-heat 模块的外观预设配置集合。
 */
import type { ConfigPreset } from '@dt/contracts'

import { CELL_GAP_DEFAULT } from './options'

// calendar-heat 外观预设列表
export const CALENDAR_HEAT_PRESETS: ConfigPreset[] = [
  {
    id: 'year-calendar',
    label: '整年日历',
    hint: '按周排列日历并使用顺序色阶，便于识别异常日期及其工作日或周末分布。',
    config: {
      chartStyle: 'calendar',
      colorScale: 'sequential',
      cellGap: CELL_GAP_DEFAULT,
      showTooltip: true,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'month-matrix',
    label: '月 × 日矩阵',
    hint: '横轴表示日期，纵轴表示年月，便于比较各月同一日期；仅改变坐标布局，不改变读数。',
    config: {
      chartStyle: 'matrix',
      colorScale: 'sequential',
      cellGap: CELL_GAP_DEFAULT,
      showTooltip: true,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'deviation-scan',
    label: '偏差扫描',
    hint: '使用发散色阶与较宽单元格间距，适合同比增减、偏差等双向指标；不适用于单调递增的能耗数据。',
    config: {
      chartStyle: 'calendar',
      colorScale: 'diverging',
      cellGap: 2,
      showTooltip: true,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'dense-year',
    label: '紧凑年历',
    hint: '将单元格间距设为 0，以便在窄幅模块中展示全年数据；相邻日期边界不明显，需通过提示框确认。',
    config: {
      chartStyle: 'calendar',
      colorScale: 'sequential',
      cellGap: 0,
      showTooltip: true,
      animation: true,
      animationDuration: 600,
    },
  },
]
