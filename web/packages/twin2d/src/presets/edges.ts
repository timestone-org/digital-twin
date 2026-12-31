/** @fileoverview 定义预置能流连线样式及构建函数。 */
import { TWIN_2D_DEFAULT_CORNER_RADIUS } from '../constants'
import { TWIN_2D_PALETTE, mixTransparent } from './palette'
import type {
  Twin2dEdgeLabel,
  Twin2dEdgeMarker,
  Twin2dEdgeStyle,
} from '../types'
import type { Twin2dStrokePass } from '../typesPrim'
import type { Twin2dPaletteKey } from './palette'

const INHERITED = 'currentColor' // 继承连线颜色取值
const CORE_WIDTH = 2 // 芯线描边宽度
const CORE_DASH: readonly number[] = Object.freeze([10, 10]) // 芯线虚线周期
const BASE_WIDTH = 6 // 宽底描边宽度
const BASE_MIX = 22 // 宽底混色比例
const FLOW_DURATION_MS = 800 // 流动动画默认周期时长
const ARROW_SIZE = 10 // 末端箭头尺寸
const ARROW_SPREAD = 0.42 // 末端箭头张开半角
const ARROW_OPACITY = 0.82 // 末端箭头透明度
const INACTIVE_OPACITY = 0.5 // 非活跃连线透明度
const LABEL_FONT_SIZE = 12 // 连线标签字号
const LABEL_FONT_WEIGHT = 600 // 连线标签字重
// 连线标签底板内边距
const LABEL_PAD: readonly [number, number, number, number] = Object.freeze([
  2, 6, 2, 6,
])
const LABEL_FILL_MIX = 80 // 标签底板混色比例

// 预置连线的双层描边配置
const EDGE_STROKES: readonly Twin2dStrokePass[] = Object.freeze([
  Object.freeze({
    id: 'base',
    width: BASE_WIDTH,
    color: mixTransparent(INHERITED, BASE_MIX),
    dash: Object.freeze([]),
    cap: 'round',
    join: 'round',
    opacity: 1,
    nonScaling: true,
  }),
  Object.freeze({
    id: 'core',
    width: CORE_WIDTH,
    color: INHERITED,
    dash: CORE_DASH,
    cap: 'round',
    join: 'round',
    opacity: 1,
    nonScaling: true,
  }),
])

// 末端箭头标记配置
const END_ARROW: Twin2dEdgeMarker = Object.freeze({
  kind: 'arrow',
  size: ARROW_SIZE,
  spread: ARROW_SPREAD,
  filled: true,
  opacity: ARROW_OPACITY,
})

// 起点无标记配置
const START_NONE: Twin2dEdgeMarker = Object.freeze({ kind: 'none' })

// 预置连线标签默认样式配置
const EDGE_LABEL: Twin2dEdgeLabel = Object.freeze({
  font: Object.freeze({
    family: 'var(--font-digit)',
    size: LABEL_FONT_SIZE,
    weight: LABEL_FONT_WEIGHT,
  }),
  box: Object.freeze({
    fill: mixTransparent('var(--surface-base)', LABEL_FILL_MIX),
    border: Object.freeze({
      width: 0,
      style: 'none',
      color: INHERITED,
      sides: Object.freeze({
        top: true,
        right: true,
        bottom: true,
        left: true,
      }),
    }),
    radius: 'pill',
    pad: LABEL_PAD,
  }),
})

/** 预置连线身份定义。 */
export interface Twin2dEdgePresetDef {
  id: string
  name: string
  paletteKey: Twin2dPaletteKey
}

// 预置能流连线身份清单
export const TWIN_2D_EDGE_PRESET_DEFS = [
  { id: 'waste-heat', name: '余热', paletteKey: 'wasteHeat' },
  { id: 'steam', name: '蒸汽', paletteKey: 'steam' },
  { id: 'air', name: '空气能', paletteKey: 'airEnergy' },
  { id: 'solar', name: '太阳能', paletteKey: 'solar' },
  { id: 'water', name: '水流', paletteKey: 'water' },
] as const satisfies readonly Twin2dEdgePresetDef[]

/** 预置连线标识联合类型。 */
export type Twin2dEdgePresetId = (typeof TWIN_2D_EDGE_PRESET_DEFS)[number]['id']

/**
 * 根据能流身份定义构建预置连线样式。
 * @param def 预置连线身份定义
 */
export function twin2dEdgePreset(def: Twin2dEdgePresetDef): Twin2dEdgeStyle {
  return {
    id: def.id,
    name: def.name,
    accent: TWIN_2D_PALETTE[def.paletteKey],
    strokes: EDGE_STROKES,
    route: 'auto',
    cornerRadius: TWIN_2D_DEFAULT_CORNER_RADIUS,
    startMarker: START_NONE,
    endMarker: END_ARROW,
    flow: { enabled: true, dash: CORE_DASH, durationMs: FLOW_DURATION_MS },
    inactive: { opacity: INACTIVE_OPACITY, dashOff: true, color: '' },
    label: EDGE_LABEL,
  }
}

// 预置连线样式有序清单
export const TWIN_2D_EDGE_PRESETS: readonly Twin2dEdgeStyle[] =
  TWIN_2D_EDGE_PRESET_DEFS.map(twin2dEdgePreset)
