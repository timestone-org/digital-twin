/** @fileoverview 定义节点样式通用的角标、外置显示名图元及对应位置与形状变体。 */
import { mixTransparent } from './palette'
import {
  ACCENT,
  ALL_SIDES,
  AUTO_SIZE,
  IN_FLOW,
  NAME_SIZE,
  boxOf,
  layoutOf,
  primBase,
  solidFill,
  txtOf,
} from './primKit'
import type { Twin2dNodeStyle, Twin2dOutline, Twin2dVariant } from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dTxtPrim,
} from '../typesPrim'

const BADGE = 'var(--t2-badge)' // 角标背景色自定义属性
const TEXT_PRIMARY = 'var(--text-primary)' // 主文本颜色令牌
const DISPLAY_FAMILY = 'var(--font-display)' // 角标展示字体族令牌
const NAME_MAX_WIDTH = 160 // 外置显示名默认最大宽度
const NAME_INSIDE_MAX_WIDTH = '92%' // 内置显示名最大宽度比例

export const TWIN_2D_BADGE_PRIM_ID = 'badge' // 角标外盒图元标识
const BADGE_TEXT_PRIM_ID = 'badge-text' // 角标文字图元标识

export const TWIN_2D_LABEL_OUTER_PRIM_ID = 'label-outer' // 外置显示名图元标识

// 节点默认底部自然名位的显示条件
export const TWIN_2D_LABEL_NATURAL_WHEN: Twin2dCondition = {
  kind: 'field',
  field: 'labelPos',
  test: 'in',
  in: ['bottom'],
}

// 非默认外置名位的显示条件
const LABEL_OUTER_WHEN: Twin2dCondition = {
  kind: 'field',
  field: 'labelPos',
  test: 'in',
  in: ['top', 'left', 'right', 'inside'],
}

// 角标显示条件（角标文本存在时展示）
const BADGE_WHEN: Twin2dCondition = {
  kind: 'field',
  field: 'badge',
  test: 'present',
  in: [],
}

/** 外置显示名支持的位置档位。 */
type Twin2dNamePos = 'top' | 'left' | 'right' | 'inside'

// 外置显示名各位置档位对应的摆位配置
const NAME_AT: Record<Twin2dNamePos, Twin2dPlacement> = {
  top: {
    kind: 'abs',
    left: '50%',
    right: null,
    top: 0,
    bottom: null,
    tx: '-50%',
    ty: 'calc(-100% - 4px)',
  },
  left: {
    kind: 'abs',
    left: null,
    right: '100%',
    top: '50%',
    bottom: null,
    tx: '-6px',
    ty: '-50%',
  },
  right: {
    kind: 'abs',
    left: '100%',
    right: null,
    top: '50%',
    bottom: null,
    tx: '6px',
    ty: '-50%',
  },
  inside: {
    kind: 'abs',
    left: '50%',
    right: null,
    top: '50%',
    bottom: null,
    tx: '-50%',
    ty: '-50%',
  },
}

/** 构建角标内部文字图元。 */
function badgeText(): Twin2dTxtPrim {
  return {
    ...txtOf(primBase(BADGE_TEXT_PRIM_ID, IN_FLOW, AUTO_SIZE), {
      kind: 'badge',
    }),
    font: {
      family: DISPLAY_FAMILY,
      size: 15,
      weight: 700,
      color: TEXT_PRIMARY,
    },
    lineHeight: 1,
  }
}

/** 构建节点左上角标图元。 */
export function badgePrim(): Twin2dBoxPrim {
  const at: Twin2dPlacement = {
    kind: 'abs',
    left: 0,
    right: null,
    top: 0,
    bottom: null,
    tx: '-40%',
    ty: '-40%',
  }
  return {
    ...boxOf(
      primBase(TWIN_2D_BADGE_PRIM_ID, at, { w: 'auto', h: 18 }),
      layoutOf({
        flow: 'none',
        gap: 0,
        align: 'center',
        justify: 'center',
        pad: [0, 3, 0, 3],
      }),
      [badgeText()],
    ),
    minWidth: 18,
    z: 5,
    when: BADGE_WHEN,
    fills: [solidFill('badge-fill', BADGE)],
    border: {
      width: 1.5,
      style: 'solid',
      color: `color-mix(in srgb, ${TEXT_PRIMARY} 35%, ${BADGE})`,
      sides: ALL_SIDES,
    },
    radius: 'pill',
    shadows: [
      {
        id: 'badge-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 7,
        spread: 0,
        color: mixTransparent(BADGE, 75),
      },
    ],
  }
}

/** 构建节点外置显示名图元。 */
export function labelOuterPrim(): Twin2dTxtPrim {
  return {
    ...txtOf(primBase(TWIN_2D_LABEL_OUTER_PRIM_ID, NAME_AT.top, AUTO_SIZE), {
      kind: 'label',
    }),
    maxWidth: NAME_MAX_WIDTH,
    z: 4,
    when: LABEL_OUTER_WHEN,
    pointerEvents: 'none',
    font: { size: NAME_SIZE, weight: 600, color: TEXT_PRIMARY },
    nowrap: true,
    ellipsis: true,
    shadows: [
      {
        id: 'name-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 4,
        spread: 0,
        color: mixTransparent(ACCENT, 50),
      },
    ],
  }
}

/**
 * 构建外置显示名定位变体。
 * @param pos 目标显示名位置档位
 * @param patch 附加图元样式补丁
 */
function labelVariant(
  pos: Exclude<Twin2dNamePos, 'top'>,
  patch: Twin2dPrimPatch,
): Twin2dVariant {
  return {
    id: `label-${pos}`,
    when: { kind: 'field', field: 'labelPos', test: 'in', in: [pos] },
    patch: { [TWIN_2D_LABEL_OUTER_PRIM_ID]: { at: NAME_AT[pos], ...patch } },
    rootPatch: {},
  }
}

// 非默认外置显示名位置变体列表
export const TWIN_2D_LABEL_VARIANTS: readonly Twin2dVariant[] = [
  labelVariant('left', { align: 'end' }),
  labelVariant('right', { align: 'start' }),
  labelVariant('inside', {
    align: 'center',
    maxWidth: NAME_INSIDE_MAX_WIDTH,
  }),
]

// 非默认角标形状变体列表
export const TWIN_2D_BADGE_SHAPE_VARIANTS: readonly Twin2dVariant[] = [
  {
    id: 'badge-shape-square',
    when: { kind: 'field', field: 'badgeShape', test: 'in', in: ['square'] },
    patch: { [TWIN_2D_BADGE_PRIM_ID]: { radius: 4 } },
    rootPatch: {},
  },
  {
    id: 'badge-shape-diamond',
    when: { kind: 'field', field: 'badgeShape', test: 'in', in: ['diamond'] },
    patch: {
      [TWIN_2D_BADGE_PRIM_ID]: { radius: 3, rotate: 45 },
      [BADGE_TEXT_PRIM_ID]: { rotate: -45 },
    },
    rootPatch: {},
  },
]

/** 构建追加于节点样式末尾的角标与外置显示名图元列表。 */
export function twin2dChromePrims(): readonly Twin2dPrim[] {
  return [badgePrim(), labelOuterPrim()]
}

/** 预置节点样式输入类型，外缘轮廓可缺省。 */
type Twin2dStyleSeed = Omit<Twin2dNodeStyle, 'outline'> & {
  outline?: Twin2dOutline
}

/**
 * 为节点样式附加通用角标、外置显示名及对应变体。
 * @param style 预置节点样式定义
 */
export function twin2dWithChrome(style: Twin2dStyleSeed): Twin2dNodeStyle {
  return {
    ...style,
    outline: style.outline ?? { kind: 'rect', r: 0 },
    prims: [...style.prims, ...twin2dChromePrims()],
    variants: [
      ...style.variants,
      ...TWIN_2D_LABEL_VARIANTS,
      ...TWIN_2D_BADGE_SHAPE_VARIANTS,
    ],
  }
}
