/**
 * @fileoverview 板式换热器与文字标注两个预置节点样式。
 */
import { TWIN_2D_DEFAULT_PLACEHOLDER } from '../constants'
import { TWIN_2D_LABEL_NATURAL_WHEN, twin2dWithChrome } from './chrome'
import { TWIN_2D_PALETTE } from './palette'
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
import type { Twin2dNodeStyle, Twin2dSlot, Twin2dVariant } from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dPlacement,
  Twin2dShadow,
  Twin2dTransition,
  Twin2dTxtPrim,
} from '../typesPrim'

const RADIUS_MD = 8 // 方块圆角半径
const TILE_LABEL_SIZE = 17 // 方块下方标签字号
const HOVER_SCRIM = 'rgba(0, 0, 0, 0.22)' // 悬停落影底色

// 方块属性过渡配置
const TILE_TRANSITION: Twin2dTransition = {
  props: ['border-color', 'box-shadow', 'transform'],
  durationMs: TRANSITION_MS,
  easing: 'ease',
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

/** 构建报警时的状态点脉冲补丁。 */
function dotPulsePatch(): Twin2dVariant['patch'] {
  return { 'status-dot': { anim: { kind: 'pulse', durationMs: ALARM_MS } } }
}

/** 构建板式换热器的方块本体图元。 */
function tileFrame(): Twin2dBoxPrim {
  const glyph = spriteOf(
    primBase('glyph', IN_FLOW, { w: '50%', h: '50%' }),
    'ico-hx',
  )
  return {
    ...boxOf(primBase('frame', FILL_PARENT, AUTO_SIZE), layoutOf(FLOW_NONE), [
      glyph,
    ]),
    transition: TILE_TRANSITION,
    fills: [baseGradient()],
    border: borderOf(1.5, ACCENT),
    radius: RADIUS_MD,
    shadows: [
      accentShadow({ id: 'inner', inset: true, blur: 14, percent: 14 }),
      accentShadow({ id: 'glow', inset: false, blur: 8, percent: 24 }),
    ],
  }
}

/** 构建位于方块下方外侧的显示名图元。 */
function tileLabel(): Twin2dTxtPrim {
  const at: Twin2dPlacement = {
    kind: 'abs',
    left: '50%',
    right: null,
    top: null,
    bottom: -2,
    tx: '-50%',
    ty: '100%',
  }
  return {
    ...txtOf(primBase('label-natural', at, AUTO_SIZE), { kind: 'label' }),
    when: TWIN_2D_LABEL_NATURAL_WHEN,
    font: {
      size: TILE_LABEL_SIZE,
      weight: 600,
      color: 'var(--text-primary)',
    },
    nowrap: true,
    titleAttr: true,
    shadows: [
      accentShadow({ id: 'label-glow', inset: false, blur: 4, percent: 50 }),
    ],
  }
}

/** 构建方块悬停状态变体。 */
function tileHoverVariant(): Twin2dVariant {
  return {
    id: 'hover',
    when: { kind: 'state', state: 'hover' },
    patch: {
      frame: {
        border: borderOf(1.5, HOVER_BORDER),
        shadows: [
          accentShadow({ id: 'inner', inset: true, blur: 18, percent: 18 }),
          scrimShadow(),
          accentShadow({ id: 'glow', inset: false, blur: 18, percent: 42 }),
        ],
      },
    },
    rootPatch: { lift: 3, scale: 1.04, z: 30 },
  }
}

/** 构建方块选中状态变体。 */
function tileSelectedVariant(): Twin2dVariant {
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

/** 构建方块报警状态变体。 */
function tileAlarmVariant(): Twin2dVariant {
  return {
    id: 'alarm',
    when: { kind: 'status', in: ['alarm'] },
    patch: {
      ...dotPulsePatch(),
      frame: {
        border: borderOf(1.5, 'var(--state-danger)'),
        anim: { kind: 'breathe', durationMs: ALARM_MS },
      },
    },
    rootPatch: {},
  }
}

/**
 * 构建换热器数值槽位。
 * @param spec 槽位配置（键名、显示标签、单位与是否主显）
 */
function hxSlot(spec: {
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

/** 构建换热器的全部槽位定义。 */
function hxSlots(): readonly Twin2dSlot[] {
  return [
    hxSlot({
      key: 'temperature_c',
      label: '换热温度',
      unit: '℃',
      primary: true,
    }),
    hxSlot({ key: 'flow_m3h', label: '流量', unit: 'm³/h', primary: false }),
    hxSlot({ key: 'pressure_kpa', label: '压力', unit: 'kPa', primary: false }),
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

/** 构建板式换热器预置节点样式。 */
function heatExchangerStyle(): Twin2dNodeStyle {
  const shell = boxOf(
    primBase('shell', FILL_PARENT, AUTO_SIZE),
    layoutOf(FLOW_NONE),
    [tileFrame()],
  )
  return twin2dWithChrome({
    id: 'heat-exchanger',
    name: '板式换热器',
    category: 'exchanger',
    accent: TWIN_2D_PALETTE.water,
    defaultStatus: 'online',
    size: { w: 154, h: 154 },
    prims: [shell, tileLabel(), statusDot()],
    ports: [],
    slots: hxSlots(),
    variants: [tileHoverVariant(), tileSelectedVariant(), tileAlarmVariant()],
  })
}

/** 构建文字标注左侧的竖色条图元。 */
function labelBar(): Twin2dBoxPrim {
  return {
    ...boxOf(
      primBase('bar', IN_FLOW, { w: 3, h: '1em' }),
      layoutOf(FLOW_NONE),
      [],
    ),
    fills: [solidFill('bar-fill', ACCENT)],
    shadows: [
      {
        id: 'bar-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 6,
        spread: 0,
        color: ACCENT,
      },
    ],
  }
}

/** 构建文字标注的显示名文本图元。 */
function labelText(): Twin2dTxtPrim {
  return {
    ...txtOf(primBase('label-natural', IN_FLOW, AUTO_SIZE), { kind: 'label' }),
    when: TWIN_2D_LABEL_NATURAL_WHEN,
    font: { size: NAME_SIZE, weight: 600, color: 'var(--text-primary)' },
    nowrap: true,
    shadows: [
      accentShadow({ id: 'label-glow', inset: false, blur: 5, percent: 45 }),
    ],
  }
}

/** 构建文字标注的报警状态变体。 */
function labelAlarmVariant(): Twin2dVariant {
  return {
    id: 'alarm',
    when: { kind: 'status', in: ['alarm'] },
    patch: dotPulsePatch(),
    rootPatch: {},
  }
}

/** 构建文字标注预置节点样式（无边框、无底色、默认隐藏状态点）。 */
function labelStyle(): Twin2dNodeStyle {
  const frame = boxOf(
    primBase('frame', FILL_PARENT, AUTO_SIZE),
    layoutOf({
      flow: 'row',
      gap: 6,
      align: 'center',
      justify: 'start',
      pad: [0, 0, 0, 0],
    }),
    [labelBar(), labelText()],
  )
  return twin2dWithChrome({
    id: 'label',
    name: '文字标注',
    category: 'label',
    accent: 'var(--accent-primary)',
    defaultStatus: 'hidden',
    size: { w: 224, h: 50 },
    prims: [frame, statusDot()],
    ports: [],
    slots: [],
    variants: [labelAlarmVariant()],
  })
}

// 板式换热器与文字标注预置样式列表
export const TWIN_2D_MISC_STYLES: readonly Twin2dNodeStyle[] = [
  heatExchangerStyle(),
  labelStyle(),
]
