/**
 * @fileoverview 预置节点样式共用的基础图元常量、构造辅助函数与状态点图元。
 */
import { TWIN_2D_STATUSES } from '../kinds'
import { mixTransparent } from './palette'
import type { Twin2dSpriteId } from '../kinds'
import type {
  Twin2dBorder,
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dFill,
  Twin2dIcoPrim,
  Twin2dLayout,
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dShadow,
  Twin2dSize,
  Twin2dTxtPrim,
} from '../typesPrim'

export const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量
export const STATUS = 'var(--t2-status)' // 节点状态色 CSS 变量
// 运行时由节点盒注入的语义 CSS 变量集合
export const TWIN_2D_NODE_VARS = Object.freeze({
  accent: ACCENT,
  status: STATUS,
})
export const FILL_A = 'var(--t2-fill-a)' // 渐变底色起点 CSS 变量
export const FILL_B = 'var(--t2-fill-b)' // 渐变底色终点 CSS 变量
export const CENTER_ORIGIN = '50% 50%' // 默认中心变换原点
export const NAME_SIZE = 18 // 节点显示名字号
export const TRANSITION_MS = 180 // 交互过渡动画时长（毫秒）
export const ALARM_MS = 1000 // 报警动画周期（毫秒）
export const HOVER_BORDER = `color-mix(in srgb, ${ACCENT} 86%, var(--text-primary))` // 悬停态高亮描边色
export const ALL_SIDES = { top: true, right: true, bottom: true, left: true } // 四边全开边框标记

// 无边框默认配置
export const NO_BORDER: Twin2dBorder = {
  width: 0,
  style: 'none',
  color: 'currentColor',
  sides: ALL_SIDES,
}

// 状态点可见性条件（有效运行状态时显示）
export const STATUS_PRESENT: Twin2dCondition = {
  kind: 'status',
  in: TWIN_2D_STATUSES,
}

export const AUTO_SIZE: Twin2dSize = { w: 'auto', h: 'auto' } // 自适应尺寸

// 铺满父盒的定位配置
export const FILL_PARENT: Twin2dPlacement = {
  kind: 'fill',
  inset: [0, 0, 0, 0],
}

export const IN_FLOW: Twin2dPlacement = { kind: 'flow' } // 参与文档流布局

// 单子项居中无流向布局配置
export const FLOW_NONE: Omit<Twin2dLayout, 'wrap'> = {
  flow: 'none',
  gap: 0,
  align: 'center',
  justify: 'center',
  pad: [0, 0, 0, 0],
}

/**
 * 构建四边全开的实线边框配置。
 * @param width 描边线宽
 * @param color 描边颜色
 */
export function borderOf(width: number, color: string): Twin2dBorder {
  return { width, style: 'solid', color, sides: ALL_SIDES }
}

/**
 * 构建不折行的布局配置。
 * @param spec 除折行标志外的布局参数
 */
export function layoutOf(spec: Omit<Twin2dLayout, 'wrap'>): Twin2dLayout {
  return { ...spec, wrap: false }
}

/**
 * 构建单层实色填充配置。
 * @param id 填充层标识
 * @param color 填充颜色
 */
export function solidFill(id: string, color: string): Twin2dFill {
  return { kind: 'solid', id, color, opacity: 1 }
}

/** 构建预置节点外壳的基础线性渐变填充。 */
export function baseGradient(): Twin2dFill {
  return {
    kind: 'linear',
    id: 'fill-base',
    angle: 150,
    stops: [
      { id: 'stop-a', color: FILL_A, at: 0 },
      { id: 'stop-b', color: FILL_B, at: 1 },
    ],
    opacity: 1,
  }
}

/**
 * 构建基于节点强调色的发光阴影配置。
 * @param spec 阴影标识、内外模式、模糊半径及原色占比
 */
export function accentShadow(spec: {
  id: string
  inset: boolean
  blur: number
  percent: number
}): Twin2dShadow {
  return {
    id: spec.id,
    inset: spec.inset,
    x: 0,
    y: 0,
    blur: spec.blur,
    spread: 0,
    color: mixTransparent(ACCENT, spec.percent),
  }
}

/**
 * 构建图元公共基础字段。
 * @param id 图元标识
 * @param at 定位方式
 * @param size 图元尺寸
 */
export function primBase(
  id: string,
  at: Twin2dPlacement,
  size: Twin2dSize,
): Twin2dPrimBase {
  return {
    id,
    at,
    size,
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
    pointerEvents: 'auto',
    keepUpright: false,
  }
}

/**
 * 构建无样式的默认容器图元。
 * @param base 图元基础字段
 * @param layout 子项布局配置
 * @param children 子图元列表
 */
export function boxOf(
  base: Twin2dPrimBase,
  layout: Twin2dLayout,
  children: readonly Twin2dPrim[],
): Twin2dBoxPrim {
  return {
    ...base,
    kind: 'box',
    layout,
    fills: [],
    border: NO_BORDER,
    radius: 0,
    shadows: [],
    backdropBlur: 0,
    clip: false,
    cursor: 'default',
    children,
  }
}

/**
 * 构建默认文本图元。
 * @param base 图元基础字段
 * @param src 文本内容来源
 */
export function txtOf(
  base: Twin2dPrimBase,
  src: Twin2dTxtPrim['src'],
): Twin2dTxtPrim {
  return {
    ...base,
    kind: 'txt',
    src,
    font: {},
    lineHeight: null,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  }
}

/**
 * 构建内置矢量图标图元。
 * @param base 图元基础字段
 * @param id 图标资源标识
 */
export function spriteOf(
  base: Twin2dPrimBase,
  id: Twin2dSpriteId,
): Twin2dIcoPrim {
  return { ...base, kind: 'ico', src: { kind: 'sprite', id }, color: ACCENT }
}

/** 构建节点右下角的状态指示点图元。 */
export function statusDot(): Twin2dBoxPrim {
  const at: Twin2dPlacement = {
    kind: 'abs',
    left: null,
    right: 5,
    top: null,
    bottom: 5,
    tx: '0',
    ty: '0',
  }
  return {
    ...boxOf(
      primBase('status-dot', at, { w: 7, h: 7 }),
      layoutOf(FLOW_NONE),
      [],
    ),
    z: 5,
    when: STATUS_PRESENT,
    fills: [solidFill('dot', STATUS)],
    radius: 'pill',
    shadows: [
      {
        id: 'dot-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 6,
        spread: 0,
        color: STATUS,
      },
    ],
  }
}
