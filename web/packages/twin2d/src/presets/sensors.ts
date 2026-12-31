/**
 * @fileoverview 温度、流量、压力与液位四种预置传感器药丸及其槽位构建函数。
 */
import { TWIN_2D_PALETTE, mixTransparent } from './palette'
import type { Twin2dSlot } from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dPlacement,
  Twin2dPrimBase,
  Twin2dTxtPrim,
} from '../typesPrim'
import type { Twin2dPaletteKey } from './palette'

const PILL_FONT_SIZE = 16 // 药丸基准字号
const PILL_GAP = 4.48 // 子元素间距
const PILL_PAD_Y = 1.92 // 上下内边距
const PILL_PAD_X = 8 // 左右内边距
const TAG_LETTER_SPACING = 0.64 // 缩写字距
const UNIT_FONT_SIZE = 12.48 // 单位字号
const UNIT_OPACITY = 0.82 // 单位透明度
const BOLD_WEIGHT = 700 // 缩写与读数字重
const GLOW_BLUR = 6 // 药丸外发光模糊半径
const GLOW_MIX = 55 // 药丸外发光主色保留百分比
const READING_GLOW_BLUR = 5 // 读数字晕模糊半径
const PILL_BORDER_WIDTH = 1 // 药丸描边宽度
const PILL_FILL = 'var(--t2-fill-a, var(--surface-panel))' // 药丸底色 CSS 变量
const INHERITED = 'currentColor' // 继承当前文字颜色
const TAG_FAMILY = 'var(--font-display)' // 缩写字体族
const DIGIT_FAMILY = 'var(--font-digit)' // 读数数字字体族
const CENTER_ORIGIN = '50% 50%' // 默认中心变换原点
const FLOW_AT: Twin2dPlacement = Object.freeze({ kind: 'flow' }) // 子元素行内流定位
export const TWIN_2D_SENSOR_PLACEHOLDER = '--' // 传感器读数缺失占位符

/** 预置传感器定义。 */
export interface Twin2dSensorDef {
  /** 传感器标识及药丸缩写。 */
  id: string
  label: string
  paletteKey: Twin2dPaletteKey
  unit: string
  slotKey: string
}

// 四种预置传感器定义表
export const TWIN_2D_SENSOR_DEFS = [
  {
    id: 'TT',
    label: '温度',
    paletteKey: 'wasteHeat',
    unit: '℃',
    slotKey: 'temperature_c',
  },
  {
    id: 'FT',
    label: '流量',
    paletteKey: 'airEnergy',
    unit: 'm³/h',
    slotKey: 'flow_m3h',
  },
  {
    id: 'PT',
    label: '压力',
    paletteKey: 'solar',
    unit: 'kPa',
    slotKey: 'pressure_kpa',
  },
  {
    id: 'LT',
    label: '液位',
    paletteKey: 'water',
    unit: '%',
    slotKey: 'level_pct',
  },
] as const satisfies readonly Twin2dSensorDef[]

/** 预置传感器标识联合类型。 */
export type Twin2dSensorId = (typeof TWIN_2D_SENSOR_DEFS)[number]['id']

// 传感器药丸默认锚点定位（节点上边中点外侧）
export const TWIN_2D_SENSOR_DEFAULT_AT: Twin2dPlacement = Object.freeze({
  kind: 'anchor',
  anchor: 't',
  dx: 0,
  dy: 0,
})

/**
 * 构建不拦截指针事件的传感器图元基础字段。
 * @param id 图元标识
 * @param at 定位方式
 */
function baseOf(id: string, at: Twin2dPlacement): Twin2dPrimBase {
  return {
    id,
    at,
    size: { w: 'auto', h: 'auto' },
    minWidth: null,
    maxWidth: null,
    z: 0,
    opacity: 1,
    hidden: false,
    when: null,
    anim: null,
    transition: null,
    rotate: 0,
    scale: 1,
    transformOrigin: CENTER_ORIGIN,
    pointerEvents: 'none',
    keepUpright: false,
  }
}

/**
 * 构建传感器缩写标签文本图元。
 * @param def 传感器定义
 * @param idPrefix 图元标识前缀
 * @param color 文本颜色
 */
function tagTxt(
  def: Twin2dSensorDef,
  idPrefix: string,
  color: string,
): Twin2dTxtPrim {
  return {
    ...baseOf(`${idPrefix}-kind`, FLOW_AT),
    kind: 'txt',
    src: { kind: 'lit', text: def.id },
    lineHeight: null,
    font: {
      family: TAG_FAMILY,
      size: PILL_FONT_SIZE,
      weight: BOLD_WEIGHT,
      letterSpacing: TAG_LETTER_SPACING,
      color,
    },
    align: 'start',
    baseline: 'auto',
    nowrap: true,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  }
}

/**
 * 构建传感器读数文本图元。
 * @param def 传感器定义
 * @param idPrefix 图元标识前缀
 * @param color 文本颜色
 */
function valueTxt(
  def: Twin2dSensorDef,
  idPrefix: string,
  color: string,
): Twin2dTxtPrim {
  return {
    ...baseOf(`${idPrefix}-value`, FLOW_AT),
    kind: 'txt',
    src: { kind: 'slot', slot: def.slotKey },
    lineHeight: null,
    font: {
      family: DIGIT_FAMILY,
      size: PILL_FONT_SIZE,
      weight: BOLD_WEIGHT,
      color,
    },
    align: 'start',
    baseline: 'auto',
    nowrap: true,
    ellipsis: false,
    titleAttr: false,
    shadows: [
      {
        id: 'reading-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: READING_GLOW_BLUR,
        spread: 0,
        color: INHERITED,
      },
    ],
    outline: null,
  }
}

/**
 * 构建传感器单位文本图元（无单位时隐藏）。
 * @param def 传感器定义
 * @param idPrefix 图元标识前缀
 * @param color 文本颜色
 */
function unitTxt(
  def: Twin2dSensorDef,
  idPrefix: string,
  color: string,
): Twin2dTxtPrim {
  return {
    ...baseOf(`${idPrefix}-unit`, FLOW_AT),
    kind: 'txt',
    hidden: def.unit === '',
    opacity: UNIT_OPACITY,
    src: { kind: 'lit', text: def.unit },
    lineHeight: null,
    font: { size: UNIT_FONT_SIZE, color },
    align: 'start',
    baseline: 'auto',
    nowrap: true,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  }
}

/**
 * 根据传感器定义构建传感器药丸容器图元。
 * @param def 传感器定义
 * @param at 药丸定位方式
 * @param idPrefix 内部图元标识前缀
 */
export function twin2dSensorPill(
  def: Twin2dSensorDef,
  at: Twin2dPlacement,
  idPrefix: string,
): Twin2dBoxPrim {
  const color = TWIN_2D_PALETTE[def.paletteKey]
  return {
    ...baseOf(`${idPrefix}-pill`, at),
    kind: 'box',
    layout: {
      flow: 'row',
      gap: PILL_GAP,
      align: 'baseline',
      justify: 'start',
      wrap: false,
      pad: [PILL_PAD_Y, PILL_PAD_X, PILL_PAD_Y, PILL_PAD_X],
    },
    fills: [{ kind: 'solid', id: 'pill-fill', color: PILL_FILL, opacity: 1 }],
    border: {
      width: PILL_BORDER_WIDTH,
      style: 'solid',
      color,
      sides: { top: true, right: true, bottom: true, left: true },
    },
    radius: 'pill',
    shadows: [
      {
        id: 'pill-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: GLOW_BLUR,
        spread: 0,
        color: mixTransparent(color, GLOW_MIX),
      },
    ],
    backdropBlur: 0,
    clip: false,
    cursor: 'default',
    children: [
      tagTxt(def, idPrefix, color),
      valueTxt(def, idPrefix, color),
      unitTxt(def, idPrefix, color),
    ],
  }
}

/**
 * 根据传感器定义构建对应的数据槽位。
 * @param def 传感器定义
 */
export function twin2dSensorSlot(def: Twin2dSensorDef): Twin2dSlot {
  return {
    key: def.slotKey,
    label: def.label,
    kind: 'live',
    dataType: 'number',
    unit: def.unit,
    precision: null,
    format: 'auto',
    enumMap: {},
    placeholder: TWIN_2D_SENSOR_PLACEHOLDER,
    primary: false,
    expr: null,
  }
}

/**
 * 生成传感器药丸内部图元的标识前缀。
 * @param def 传感器定义
 */
export function twin2dSensorIdPrefix(def: Twin2dSensorDef): string {
  return `sensor-${def.id.toLowerCase()}`
}

// 预置传感器药丸图元列表
export const TWIN_2D_SENSOR_PILLS: readonly Twin2dBoxPrim[] =
  TWIN_2D_SENSOR_DEFS.map((def) =>
    twin2dSensorPill(def, TWIN_2D_SENSOR_DEFAULT_AT, twin2dSensorIdPrefix(def)),
  )

// 预置传感器数据槽位列表
export const TWIN_2D_SENSOR_SLOTS: readonly Twin2dSlot[] =
  TWIN_2D_SENSOR_DEFS.map(twin2dSensorSlot)
