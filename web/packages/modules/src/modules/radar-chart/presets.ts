/** @fileoverview 多维雷达模块的外观预设配置集合。 */
import type { ConfigPreset } from '@dt/contracts'

import { RADAR_AREA_OPACITY_DEFAULT, RADAR_SPLIT_DEFAULT } from './options'

// 多维雷达预设配置列表
export const RADAR_CHART_PRESETS: ConfigPreset[] = [
  {
    id: 'green-factory',
    label: '绿色工厂',
    hint: '多边形网格搭配单层填充，便于识别单组评价短板；底部图例说明无法渲染的轴。',
    config: {
      chartStyle: 'area',
      shape: 'polygon',
      splitCount: RADAR_SPLIT_DEFAULT,
      areaOpacity: 32,
      palette: [],
      showLegend: true,
      showTooltip: true,
      showValueLabel: false,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'group-compare',
    label: '双组对比',
    hint: '降低填充透明度以区分两组数据，并增加网格环数以辅助判断差异区间。',
    config: {
      chartStyle: 'area',
      shape: 'polygon',
      splitCount: 5,
      areaOpacity: 18,
      palette: [],
      showLegend: true,
      showTooltip: true,
      showValueLabel: false,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'outline-clean',
    label: '净描边',
    hint: '使用无填充的圆形网格，适合轴数较多的场景；顶点直接显示读数。',
    config: {
      chartStyle: 'line',
      shape: 'circle',
      splitCount: RADAR_SPLIT_DEFAULT,
      areaOpacity: RADAR_AREA_OPACITY_DEFAULT,
      palette: [],
      showLegend: true,
      showTooltip: true,
      showValueLabel: true,
      animation: false,
      animationDuration: 600,
    },
  },
  {
    id: 'compact-radar',
    label: '紧凑轮',
    hint: '适用于窄幅模块：三环、细描边，并隐藏图例与标签；无法渲染的轴不再显示原因。',
    config: {
      chartStyle: 'line',
      shape: 'polygon',
      splitCount: 3,
      areaOpacity: RADAR_AREA_OPACITY_DEFAULT,
      palette: [],
      showLegend: false,
      showTooltip: true,
      showValueLabel: false,
      animation: true,
      animationDuration: 600,
    },
  },
]
