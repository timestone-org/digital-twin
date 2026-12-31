/** @fileoverview 信息牌外观预设定义及当前样式匹配。 */
import type { TwinPanelStyle } from '@dt/twin-config'

/** 信息牌外观预设定义。 */
export interface TwinPanelPreset {
  /** 预设稳定标识。 */
  id: string
  /** 预设显示名称。 */
  label: string
  /** 预设用途简短说明。 */
  hint: string
  patch: Pick<
    TwinPanelStyle,
    'variant' | 'scan' | 'corners' | 'grid' | 'animate' | 'pulse'
  >
}

// 常用信息牌外观预设列表
export const TWIN_PANEL_PRESETS: readonly TwinPanelPreset[] = [
  {
    id: 'plain-card',
    label: '简洁卡片',
    hint: '常规卡片，无动效，适合密集布局',
    patch: {
      variant: 'card',
      scan: false,
      corners: false,
      grid: false,
      animate: false,
      pulse: false,
    },
  },
  {
    id: 'tech-hud',
    label: '科技 HUD',
    hint: '带入场动画与锚点光环，适合少量重点位',
    patch: {
      variant: 'hud',
      scan: true,
      corners: false,
      grid: false,
      animate: true,
      pulse: true,
    },
  },
  {
    id: 'glass',
    label: '玻璃',
    hint: '半透明背景，适合叠加在模型上方',
    patch: {
      variant: 'glass',
      scan: false,
      corners: false,
      grid: false,
      animate: true,
      pulse: false,
    },
  },
  {
    id: 'mini-tag',
    label: '小标签',
    hint: '实心标题栏与细线边框，适合多点位标注',
    patch: {
      variant: 'tag',
      scan: false,
      corners: false,
      grid: false,
      animate: false,
      pulse: false,
    },
  },
  {
    id: 'precision',
    label: '精密切角',
    hint: '细线边框与不对称切角，适合综合态势展示',
    patch: {
      variant: 'precision',
      scan: true,
      corners: true,
      grid: true,
      animate: true,
      pulse: true,
    },
  },
  {
    id: 'forge',
    label: '熔铸导轨',
    hint: '左侧一条竖导轨，能源与产线主题',
    patch: {
      variant: 'forge',
      scan: false,
      corners: false,
      grid: true,
      animate: true,
      pulse: true,
    },
  },
  {
    id: 'matrix',
    label: '信号矩阵',
    hint: '点阵背景与开放式角标，适合设备监控',
    patch: {
      variant: 'matrix',
      scan: true,
      corners: true,
      grid: false,
      animate: true,
      pulse: false,
    },
  },
  {
    id: 'command-wall',
    label: '指挥大屏',
    hint: '网格底配完整装饰，适合重点设备监控',
    patch: {
      variant: 'precision',
      scan: true,
      corners: true,
      grid: true,
      animate: true,
      pulse: false,
    },
  },
]

/**
 * 查找与当前样式匹配的预设标识；无匹配项时返回空值。
 * @param style 当前信息牌样式
 */
export function matchedPanelPreset(style: TwinPanelStyle): string | null {
  const hit = TWIN_PANEL_PRESETS.find((preset) =>
    Object.entries(preset.patch).every(
      ([key, value]) => style[key as keyof TwinPanelStyle] === value,
    ),
  )
  return hit?.id ?? null
}
