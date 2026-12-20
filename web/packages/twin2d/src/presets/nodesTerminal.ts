/**
 * @fileoverview 洗浴、采暖与空调三个末端预置节点样式。
 */
import { TWIN_2D_DEFAULT_PLACEHOLDER } from '../constants'
import { TWIN_2D_LABEL_NATURAL_WHEN, twin2dWithChrome } from './chrome'
import { TWIN_2D_PALETTE, mixTransparent } from './palette'
import {
  ACCENT,
  ALARM_MS,
  AUTO_SIZE,
  FILL_PARENT,
  FLOW_NONE,
  HOVER_BORDER,
  IN_FLOW,
  NAME_SIZE,
  TRANSITION_MS,
  accentShadow,
  baseGradient,
  borderOf,
  boxOf,
  layoutOf,
  primBase,
  solidFill,
  spriteOf,
  statusDot,
  txtOf,
} from './primKit'
import type { Twin2dSpriteId } from '../kinds'
import type { Twin2dNodeStyle, Twin2dSlot, Twin2dVariant } from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dFill,
  Twin2dShadow,
  Twin2dTransition,
  Twin2dTxtPrim,
} from '../typesPrim'

const RADIUS_MD = 8 // 外壳圆角半径
const RADIUS_SM = 4 // 图标底板圆角半径
const VALUE_SIZE = 32 // 主读数字号
const HOVER_SCRIM = 'rgba(0, 0, 0, 0.24)' // 悬停落影底色
const ICON_PLATE_FILL = 'rgba(var(--accent-primary-rgb), 0.06)' // 图标底板底色

// 外壳与图标底板的过渡配置
const BOX_TRANSITION: Twin2dTransition = {
  props: ['border-color', 'background', 'box-shadow', 'transform'],
  durationMs: TRANSITION_MS,
  easing: 'ease',
}

/** 构建悬停时叠加的径向高光填充。 */
function hoverGradient(): Twin2dFill {
  return {
    kind: 'radial',
    id: 'fill-hover',
    cx: 0.25,
    cy: 0,
    r: 1,
    stops: [
      { id: 'stop-hi', color: mixTransparent(ACCENT, 18), at: 0 },
      { id: 'stop-out', color: 'transparent', at: 0.54 },
    ],
    opacity: 1,
  }
}

/** 构建悬停时的向下落影。 */
function scrimShadow(): Twin2dShadow {
  return {
    id: 'scrim',
    inset: false,
    x: 0,
    y: 8,
    blur: 18,
    spread: 0,
    color: HOVER_SCRIM,
  }
}

/**
 * 构建带底板的图标图元。
 * @param sprite 图标资源标识
 */
function iconPlate(sprite: Twin2dSpriteId): Twin2dBoxPrim {
  const glyph = spriteOf(primBase('glyph', IN_FLOW, { w: 26, h: 26 }), sprite)
  return {
    ...boxOf(primBase('icon', IN_FLOW, { w: 34, h: 34 }), layoutOf(FLOW_NONE), [
      glyph,
    ]),
    transition: BOX_TRANSITION,
    fills: [solidFill('plate', ICON_PLATE_FILL)],
    border: borderOf(1, mixTransparent(ACCENT, 40)),
    radius: RADIUS_SM,
  }
}

/**
 * 构建包含标题与主读数的主体容器图元。
 * @param primarySlot 主读数绑定的槽位键名
 */
function bodyBox(primarySlot: string): Twin2dBoxPrim {
  const title: Twin2dTxtPrim = {
    ...txtOf(primBase('label-natural', IN_FLOW, AUTO_SIZE), { kind: 'label' }),
    when: TWIN_2D_LABEL_NATURAL_WHEN,
    font: { size: NAME_SIZE, weight: 600, color: 'var(--text-primary)' },
    nowrap: true,
    ellipsis: true,
    titleAttr: true,
  }
  const value: Twin2dTxtPrim = {
    ...txtOf(primBase('value', IN_FLOW, AUTO_SIZE), {
      kind: 'slot',
      slot: primarySlot,
    }),
    font: {
      family: 'var(--font-digit)',
      size: VALUE_SIZE,
      letterSpacing: 0.5,
      color: ACCENT,
    },
    shadows: [
      accentShadow({ id: 'value-glow', inset: false, blur: 3, percent: 70 }),
    ],
  }
  const readings = boxOf(
    primBase('readings', IN_FLOW, AUTO_SIZE),
    layoutOf({
      flow: 'row',
      gap: 8,
      align: 'baseline',
      justify: 'start',
      pad: [0, 0, 0, 0],
    }),
    [value],
  )
  return boxOf(
    primBase('body', IN_FLOW, AUTO_SIZE),
    layoutOf({
      flow: 'col',
      gap: 2,
      align: 'start',
      justify: 'start',
      pad: [0, 0, 0, 0],
    }),
    [title, readings],
  )
}

/**
 * 构建末端节点外壳图元。
 * @param sprite 图标资源标识
 * @param primarySlot 主读数绑定的槽位键名
 */
function frameBox(sprite: Twin2dSpriteId, primarySlot: string): Twin2dBoxPrim {
  return {
    ...boxOf(
      primBase('frame', FILL_PARENT, AUTO_SIZE),
      layoutOf({
        flow: 'row',
        gap: 8,
        align: 'center',
        justify: 'start',
        pad: [6, 10, 6, 10],
      }),
      [iconPlate(sprite), bodyBox(primarySlot)],
    ),
    transition: BOX_TRANSITION,
    fills: [baseGradient()],
    border: borderOf(1.5, ACCENT),
    radius: RADIUS_MD,
    shadows: [
      accentShadow({ id: 'inner', inset: true, blur: 14, percent: 12 }),
      accentShadow({ id: 'glow', inset: false, blur: 8, percent: 22 }),
    ],
  }
}

/** 构建末端节点悬停状态变体。 */
function hoverVariant(): Twin2dVariant {
  return {
    id: 'hover',
    when: { kind: 'state', state: 'hover' },
    patch: {
      frame: {
        border: borderOf(1.5, HOVER_BORDER),
        fills: [baseGradient(), hoverGradient()],
        shadows: [
          accentShadow({ id: 'inner', inset: true, blur: 18, percent: 18 }),
          scrimShadow(),
          accentShadow({ id: 'glow', inset: false, blur: 18, percent: 42 }),
        ],
      },
      icon: {
        scale: 1.08,
        border: borderOf(1, mixTransparent(ACCENT, 62)),
        fills: [solidFill('plate', mixTransparent(ACCENT, 16))],
        shadows: [
          accentShadow({
            id: 'plate-glow',
            inset: false,
            blur: 12,
            percent: 34,
          }),
        ],
      },
    },
    rootPatch: { lift: 3, scale: 1.025, z: 30 },
  }
}

/** 构建末端节点选中状态变体。 */
function selectedVariant(): Twin2dVariant {
  return {
    id: 'selected',
    when: { kind: 'state', state: 'selected' },
    patch: {
      frame: {
        shadows: [
          {
            id: 'ring',
            inset: false,
            x: 0,
            y: 0,
            blur: 0,
            spread: 2,
            color: ACCENT,
          },
          accentShadow({ id: 'halo', inset: false, blur: 16, percent: 45 }),
        ],
      },
    },
    rootPatch: {},
  }
}

/** 构建末端节点报警状态变体。 */
function alarmVariant(): Twin2dVariant {
  return {
    id: 'alarm',
    when: { kind: 'status', in: ['alarm'] },
    patch: {
      frame: {
        border: borderOf(1.5, 'var(--state-danger)'),
        anim: { kind: 'breathe', durationMs: ALARM_MS },
      },
      'status-dot': { anim: { kind: 'pulse', durationMs: ALARM_MS } },
    },
    rootPatch: {},
  }
}

/**
 * 构建单个末端数值槽位。
 * @param spec 槽位配置（键名、显示标签、单位与是否主显）
 */
function slotOf(spec: {
  key: string
  label: string
  unit: string
  primary: boolean
}): Twin2dSlot {
  return {
    key: spec.key,
    label: spec.label,
    kind: 'live',
    dataType: 'number',
    unit: spec.unit,
    precision: null,
    format: 'auto',
    enumMap: {},
    placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
    primary: spec.primary,
    expr: null,
  }
}

/** 构建末端节点的全部槽位定义。 */
function terminalSlots(): readonly Twin2dSlot[] {
  return [
    slotOf({ key: 'today_kwh', label: '今日用能', unit: 'kWh', primary: true }),
    slotOf({ key: 'demand_kw', label: '需求', unit: 'kW', primary: false }),
    slotOf({
      key: 'satisfaction_pct',
      label: '满足度',
      unit: '%',
      primary: false,
    }),
    {
      key: 'status',
      label: '状态',
      kind: 'live',
      dataType: 'enum',
      unit: '',
      precision: null,
      format: 'auto',
      enumMap: {},
      placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
      primary: false,
      expr: null,
    },
  ]
}

const PRIMARY_SLOT = 'today_kwh' // 主读数槽位键名

/**
 * 构建单个末端预置节点样式。
 * @param spec 样式配置（标识、名称、强调色与图标标识）
 */
function terminalStyle(spec: {
  id: string
  name: string
  accent: string
  sprite: Twin2dSpriteId
}): Twin2dNodeStyle {
  return twin2dWithChrome({
    id: spec.id,
    name: spec.name,
    category: 'terminal',
    accent: spec.accent,
    defaultStatus: 'online',
    size: { w: 196, h: 112 },
    prims: [frameBox(spec.sprite, PRIMARY_SLOT), statusDot()],
    ports: [],
    slots: terminalSlots(),
    variants: [hoverVariant(), selectedVariant(), alarmVariant()],
  })
}

// 洗浴、采暖与空调预置样式列表
export const TWIN_2D_TERMINAL_STYLES: readonly Twin2dNodeStyle[] = [
  terminalStyle({
    id: 'bath-terminal',
    name: '洗浴终端',
    accent: TWIN_2D_PALETTE.tempCold,
    sprite: 'ico-term-shower',
  }),
  terminalStyle({
    id: 'heating-terminal',
    name: '采暖终端',
    accent: TWIN_2D_PALETTE.tempHot,
    sprite: 'ico-term-radiator',
  }),
  terminalStyle({
    id: 'ac-terminal',
    name: '空调终端',
    accent: TWIN_2D_PALETTE.water,
    sprite: 'ico-term-ac',
  }),
]
