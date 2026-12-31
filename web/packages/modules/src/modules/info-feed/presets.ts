/**
 * @fileoverview 信息流模块的配置预设，提供消息流与气象预警两套外观及级别色板配置。
 */
import type { ConfigPreset } from '@dt/contracts'

// 气象预警橙色语义变量
const WEATHER_ORANGE =
  'color-mix(in srgb, var(--state-warning) 55%, var(--state-danger))'

// 信息流模块配置预设列表
export const INFO_FEED_PRESETS: ConfigPreset[] = [
  {
    id: 'feed-plain',
    label: '消息流',
    hint: '依次显示级别圆点、级别、正文与右侧时间，并使用点线分隔。',
    config: {
      showDot: true,
      dotSize: 8,
      dotGlow: 6,
      pulseDanger: false,
      showLevel: true,
      levelPill: false,
      levelSize: 12,
      textSize: 13,
      showTime: true,
      timeSize: 12,
      timePlace: 'right',
      rowBorderStyle: 'dotted',
      rowPadX: 4,
      rowPadY: 7,
      levels: [],
      sortByRank: false,
      autoScroll: true,
      scrollSpeed: 3,
    },
  },
  {
    id: 'weather-alert',
    label: '气象预警',
    hint: '使用包含橙色的五级预警配色，并按级别排序：红、橙、黄、蓝及解除。',
    config: {
      showDot: true,
      dotSize: 8,
      dotGlow: 6,
      pulseDanger: false,
      showLevel: true,
      levelPill: false,
      levelSize: 12,
      textSize: 13,
      showTime: true,
      timeSize: 12,
      timePlace: 'right',
      rowBorderStyle: 'dotted',
      rowPadX: 4,
      rowPadY: 7,
      levels: [
        {
          key: 'red',
          label: '红色预警',
          color: 'var(--state-danger)',
          rank: 5,
        },
        {
          key: 'orange',
          label: '橙色预警',
          color: WEATHER_ORANGE,
          rank: 4,
        },
        {
          key: 'yellow',
          label: '黄色预警',
          color: 'var(--state-warning)',
          rank: 3,
        },
        {
          key: 'blue',
          label: '蓝色预警',
          color: 'var(--state-info)',
          rank: 2,
        },
        {
          key: 'green',
          label: '预警解除',
          color: 'var(--state-success)',
          rank: 1,
        },
      ],
      sortByRank: true,
      autoScroll: true,
      scrollSpeed: 3,
    },
  },
]
