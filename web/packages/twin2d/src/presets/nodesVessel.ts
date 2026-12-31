/**
 * @fileoverview 水箱与分集水器两个储能容器预置节点样式。
 */
import { TWIN_2D_DEFAULT_PLACEHOLDER } from '../constants'
import { TWIN_2D_LABEL_NATURAL_WHEN, twin2dWithChrome } from './chrome'
import { TWIN_2D_PALETTE_RGB, mixTransparent } from './palette'
import {
  ACCENT,
  ALARM_MS,
  AUTO_SIZE,
  FILL_A,
  FILL_B,
  FILL_PARENT,
  FLOW_NONE,
  HOVER_BORDER,
  IN_FLOW,
  NAME_SIZE,
  TRANSITION_MS,
  accentShadow,
  borderOf,
  boxOf,
  layoutOf,
  primBase,
  spriteOf,
  statusDot,
  txtOf,
} from './primKit'
import type {
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dSlot,
  Twin2dVariant,
} from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dExpr,
  Twin2dFill,
  Twin2dIcoPrim,
  Twin2dPaint,
  Twin2dPlacement,
  Twin2dShadow,
  Twin2dShape,
  Twin2dStrokePass,
  Twin2dTransition,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../typesPrim'

const VALUE_SIZE = 30 // 容器读数字号
const DANGER = 'var(--state-danger)' // 报警态危险色 CSS 变量
const HOVER_SCRIM = 'rgba(0, 0, 0, 0.22)' // 悬停落影底色

/**
 * 构建无扩散偏移的发光阴影配置。
 * @param id 阴影标识
 * @param blur 模糊半径
 * @param color 阴影颜色
 */
function glowShadow(id: string, blur: number, color: string): Twin2dShadow {
  return { id, inset: false, x: 0, y: 0, blur, spread: 0, color }
}

/**
 * 构建实时数值槽位。
 * @param spec 槽位配置（键名、显示标签、单位、精度与是否主显）
 */
function liveSlot(spec: {
  key: string
  label: string
  unit: string
  precision: number | null
  primary: boolean
}): Twin2dSlot {
  return {
    key: spec.key,
    label: spec.label,
    kind: 'live',
    dataType: 'number',
    unit: spec.unit,
    precision: spec.precision,
    format: 'auto',
    enumMap: {},
    placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
    primary: spec.primary,
    expr: null,
  }
}

// 温度与液位拼接读数表达式
const READING_EXPR: Twin2dExpr = {
  kind: 'join',
  of: [
    { kind: 'slot', slot: 'temperature_c' },
    { kind: 'slot', slot: 'level_pct' },
  ],
  sep: ' · ',
}

// 容器状态槽位
const VESSEL_STATUS_SLOT: Twin2dSlot = {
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
}

// 容器组合读数派生槽位
const VESSEL_READING_SLOT: Twin2dSlot = {
  key: 'reading',
  label: '读数行（温度 · 液位）',
  kind: 'derived',
  dataType: 'string',
  unit: '',
  precision: null,
  format: 'auto',
  enumMap: {},
  placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
  primary: false,
  expr: READING_EXPR,
}

// 容器节点共用槽位定义表
const VESSEL_SLOTS: readonly Twin2dSlot[] = [
  liveSlot({
    key: 'temperature_c',
    label: '当前温度',
    unit: '℃',
    precision: 1,
    primary: true,
  }),
  liveSlot({
    key: 'target_c',
    label: '目标温度',
    unit: '℃',
    precision: null,
    primary: false,
  }),
  liveSlot({
    key: 'level_pct',
    label: '液位',
    unit: '%',
    precision: 0,
    primary: false,
  }),
  liveSlot({
    key: 'stored_kwh',
    label: '储能',
    unit: 'kWh',
    precision: null,
    primary: false,
  }),
  VESSEL_STATUS_SLOT,
  VESSEL_READING_SLOT,
]

/**
 * 构建位于节点边缘中点的双向连接端口。
 * @param spec 端口标识、朝向边及周长参数
 */
function midPort(spec: {
  id: string
  side: Twin2dPort['side']
  t: number
}): Twin2dPort {
  return {
    id: spec.id,
    name: spec.id.toUpperCase(),
    at: { kind: 'perim', t: spec.t },
    dir: 'both',
    side: spec.side,
    showName: false,
    marker: null,
  }
}

// 容器节点四边中点端口列表
const VESSEL_PORTS: readonly Twin2dPort[] = [
  midPort({ id: 'l', side: 'left', t: 0.875 }),
  midPort({ id: 'r', side: 'right', t: 0.375 }),
  midPort({ id: 't', side: 'top', t: 0.125 }),
  midPort({ id: 'b', side: 'bottom', t: 0.625 }),
]

/**
 * 构建居中显示的组合读数文本图元。
 * @param letterSpacing 可选字距
 */
function readingText(letterSpacing: number | null): Twin2dTxtPrim {
  return {
    ...txtOf(primBase('reading', IN_FLOW, AUTO_SIZE), {
      kind: 'slot',
      slot: 'reading',
    }),
    font: {
      family: 'var(--font-digit)',
      size: VALUE_SIZE,
      ...(letterSpacing === null ? {} : { letterSpacing }),
      color: ACCENT,
    },
    align: 'center',
    shadows: [
      accentShadow({ id: 'reading-glow', inset: false, blur: 3, percent: 70 }),
    ],
  }
}

/**
 * 构建居中单行省略的标题文本图元。
 * @param shadows 文本阴影列表
 */
function titleText(shadows: readonly Twin2dShadow[]): Twin2dTxtPrim {
  return {
    ...txtOf(primBase('label-natural', IN_FLOW, AUTO_SIZE), { kind: 'label' }),
    when: TWIN_2D_LABEL_NATURAL_WHEN,
    maxWidth: '100%',
    font: { size: NAME_SIZE, weight: 600, color: 'var(--text-primary)' },
    align: 'center',
    nowrap: true,
    ellipsis: true,
    titleAttr: true,
    shadows,
  }
}

// 水箱外壳过渡配置
const TANK_TRANSITION: Twin2dTransition = {
  props: ['border-color', 'box-shadow', 'transform'],
  durationMs: TRANSITION_MS,
  easing: 'ease',
}

const TANK_ICON_SIZE = 30 // 水箱图标边长

/** 构建水箱外壳线性渐变填充配置。 */
function tankGradient(): Twin2dFill {
  return {
    kind: 'linear',
    id: 'fill-base',
    angle: 180,
    stops: [
      { id: 'stop-a', color: FILL_A, at: 0 },
      { id: 'stop-b', color: FILL_B, at: 1 },
    ],
    opacity: 1,
  }
}

/** 构建水箱底沿装饰管接头图元。 */
function tankStubs(): Twin2dBoxPrim {
  const at: Twin2dPlacement = {
    kind: 'abs',
    left: '24%',
    right: '24%',
    top: null,
    bottom: -5,
    tx: '0',
    ty: '0',
  }
  return {
    ...boxOf(
      primBase('stubs', at, { w: 'auto', h: 5 }),
      layoutOf(FLOW_NONE),
      [],
    ),
    opacity: 0.45,
    pointerEvents: 'none',
    fills: [
      {
        kind: 'repeat',
        id: 'stubs',
        angle: 90,
        color: ACCENT,
        width: 2,
        gap: 18,
        opacity: 1,
      },
    ],
  }
}

/** 构建包含标题与读数的水箱主体列图元。 */
function tankBody(): Twin2dBoxPrim {
  return boxOf(
    primBase('body', IN_FLOW, { w: '100%', h: 'auto' }),
    layoutOf({
      flow: 'col',
      gap: 2,
      align: 'center',
      justify: 'center',
      pad: [0, 0, 0, 0],
    }),
    [titleText([]), readingText(0.5)],
  )
}

/** 构建水箱图标图元。 */
function tankIcon(): Twin2dIcoPrim {
  const size = { w: TANK_ICON_SIZE, h: TANK_ICON_SIZE }
  return {
    ...spriteOf(primBase('icon', IN_FLOW, size), 'ico-vsl-tank'),
    minWidth: TANK_ICON_SIZE,
  }
}

/** 构建水箱胶囊外壳图元。 */
function tankFrame(): Twin2dBoxPrim {
  return {
    ...boxOf(
      primBase('frame', FILL_PARENT, AUTO_SIZE),
      layoutOf({
        flow: 'row',
        gap: 8,
        align: 'center',
        justify: 'start',
        pad: [4, 14, 4, 14],
      }),
      [tankIcon(), tankBody()],
    ),
    transition: TANK_TRANSITION,
    fills: [tankGradient()],
    border: borderOf(1.5, ACCENT),
    radius: 'pill',
    shadows: [
      accentShadow({ id: 'inner', inset: true, blur: 16, percent: 12 }),
      accentShadow({ id: 'glow', inset: false, blur: 9, percent: 26 }),
    ],
  }
}

/** 构建水箱悬停状态变体。 */
function tankHoverVariant(): Twin2dVariant {
  return {
    id: 'hover',
    when: { kind: 'state', state: 'hover' },
    patch: {
      frame: {
        border: borderOf(1.5, HOVER_BORDER),
        shadows: [
          accentShadow({ id: 'inner', inset: true, blur: 20, percent: 18 }),
          {
            id: 'scrim',
            inset: false,
            x: 0,
            y: 8,
            blur: 18,
            spread: 0,
            color: HOVER_SCRIM,
          },
          accentShadow({ id: 'glow', inset: false, blur: 18, percent: 40 }),
        ],
      },
    },
    rootPatch: { lift: 3, scale: 1.02, z: 30 },
  }
}

/** 构建水箱选中状态变体。 */
function tankSelectedVariant(): Twin2dVariant {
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

/** 构建水箱报警状态变体。 */
function tankAlarmVariant(): Twin2dVariant {
  return {
    id: 'alarm',
    when: { kind: 'status', in: ['alarm'] },
    patch: {
      frame: {
        border: borderOf(1.5, DANGER),
        anim: { kind: 'breathe', durationMs: ALARM_MS },
      },
      'status-dot': { anim: { kind: 'pulse', durationMs: ALARM_MS } },
    },
    rootPatch: {},
  }
}

const CYL_W = 224 // 圆柱基准宽度
const CYL_H = 126 // 圆柱基准高度
const CYL_BODY_INSET = 10 // 体身矩形左右内缩距离
const CYL_LINE_INSET = 14 // 集管线左右内缩距离
const CYL_CAP_RX = 10 // 端盖椭圆横向半径
const CYL_CY = CYL_H / 2 // 圆柱纵向中线坐标
const CYL_WARM_DY = -3 // 暖管相对中线偏移量
const CYL_COOL_DY = 6 // 冷管相对中线偏移量
const CYL_ICON_SIZE = 26 // 圆柱图标边长
const CYL_INK_WIDTH = 1.2 // 常态描边线宽
const CYL_HOVER_WIDTH = 1.8 // 悬停态描边线宽
const CYL_SELECTED_WIDTH = 2.5 // 选中态描边线宽
const CYL_GLOW_BLUR = 8 // 选中与报警发光模糊半径

/**
 * 将横向坐标归一化到比例区间。
 * @param px 设计横坐标
 */
function unitX(px: number): number {
  return px / CYL_W
}

/**
 * 将纵向坐标归一化到比例区间。
 * @param px 设计纵坐标
 */
function unitY(px: number): number {
  return px / CYL_H
}

// 圆柱体身填充色
const CYL_BODY_FILL: Twin2dPaint = {
  kind: 'color',
  color: 'var(--surface-panel)',
}
// 圆柱端盖填充色
const CYL_CAP_FILL: Twin2dPaint = {
  kind: 'color',
  color: 'var(--surface-overlay)',
}

const CYL_BODY_STROKE = `rgba(${TWIN_2D_PALETTE_RGB.water}, 0.62)` // 圆柱体身描边色
const CYL_CAP_STROKE = `rgba(${TWIN_2D_PALETTE_RGB.water}, 0.7)` // 圆柱端盖描边色
const CYL_WARM_STROKE = `rgba(${TWIN_2D_PALETTE_RGB.steam}, 0.6)` // 暖管描边色
const CYL_COOL_STROKE = `rgba(${TWIN_2D_PALETTE_RGB.solar}, 0.6)` // 冷管描边色
const NO_PAINT: Twin2dPaint = { kind: 'none' } // 空填充配置

/**
 * 构建圆柱非缩放描边配置。
 * @param spec 描边标识、线宽、颜色及圆头标志
 */
function cylStroke(spec: {
  id: string
  width: number
  color: string
  round: boolean
}): Twin2dStrokePass {
  return {
    id: spec.id,
    width: spec.width,
    color: spec.color,
    dash: [],
    cap: spec.round ? 'round' : 'butt',
    join: 'miter',
    opacity: 1,
    nonScaling: true,
  }
}

/**
 * 构建铺满节点盒的圆柱矢量图元。
 * @param id 图元标识
 * @param shape 归一化几何形状
 * @param fill 填充配置
 * @param strokes 描边配置列表
 */
function cylVec(
  id: string,
  shape: Twin2dShape,
  fill: Twin2dPaint,
  strokes: readonly Twin2dStrokePass[],
): Twin2dVecPrim {
  return {
    ...primBase(id, FILL_PARENT, AUTO_SIZE),
    kind: 'vec',
    coord: 'unit',
    shape,
    fill,
    strokes,
    gradients: [],
    stretch: true,
  }
}

/** 构建分集水器体身矩形矢量图元。 */
function cylFrame(): Twin2dVecPrim {
  return cylVec(
    'frame',
    {
      kind: 'rect',
      x: unitX(CYL_BODY_INSET),
      y: 0,
      w: unitX(CYL_W - CYL_BODY_INSET * 2),
      h: 1,
      rx: 0,
    },
    CYL_BODY_FILL,
    [
      cylStroke({
        id: 'ink',
        width: CYL_INK_WIDTH,
        color: CYL_BODY_STROKE,
        round: false,
      }),
    ],
  )
}

/**
 * 构建分集水器椭圆端盖矢量图元。
 * @param id 图元标识
 * @param cx 圆心横坐标
 */
function cylCap(id: string, cx: number): Twin2dVecPrim {
  return cylVec(
    id,
    {
      kind: 'ellipse',
      cx: unitX(cx),
      cy: 0.5,
      rx: unitX(CYL_CAP_RX),
      ry: 0.5,
    },
    CYL_CAP_FILL,
    [
      cylStroke({
        id: 'ink',
        width: CYL_INK_WIDTH,
        color: CYL_CAP_STROKE,
        round: false,
      }),
    ],
  )
}

/**
 * 构建分集水器内部集管线段矢量图元。
 * @param id 图元标识
 * @param dy 相对竖向中线的偏移量
 * @param color 描边颜色
 */
function cylLine(id: string, dy: number, color: string): Twin2dVecPrim {
  const y = unitY(CYL_CY + dy)
  return cylVec(
    id,
    {
      kind: 'line',
      x1: unitX(CYL_LINE_INSET),
      y1: y,
      x2: unitX(CYL_W - CYL_LINE_INSET),
      y2: y,
    },
    NO_PAINT,
    [cylStroke({ id: 'ink', width: CYL_INK_WIDTH, color, round: true })],
  )
}

/** 构建分集水器图标图元。 */
function cylIcon(): Twin2dIcoPrim {
  const at: Twin2dPlacement = {
    kind: 'abs',
    left: '7%',
    right: null,
    top: '50%',
    bottom: null,
    tx: '0',
    ty: '-50%',
  }
  const size = { w: CYL_ICON_SIZE, h: CYL_ICON_SIZE }
  return {
    ...spriteOf(primBase('icon', at, size), 'ico-vsl-manifold'),
    z: 2,
  }
}

/** 构建覆盖在圆柱本体之上的标题与读数列容器图元。 */
function cylBody(): Twin2dBoxPrim {
  const at: Twin2dPlacement = { kind: 'fill', inset: [0, '14%', 0, '24%'] }
  // prettier-ignore
  const title = titleText([
    glowShadow('title-halo', 4, FILL_B),
  ])
  return {
    ...boxOf(
      primBase('body', at, AUTO_SIZE),
      layoutOf({
        flow: 'col',
        gap: 0,
        align: 'center',
        justify: 'center',
        pad: [0, 0, 0, 0],
      }),
      [title, readingText(null)],
    ),
    z: 2,
    pointerEvents: 'none',
  }
}

/** 构建分集水器悬停状态变体。 */
function cylHoverVariant(): Twin2dVariant {
  return {
    id: 'hover',
    when: { kind: 'state', state: 'hover' },
    patch: {
      frame: {
        strokes: [
          cylStroke({
            id: 'ink',
            width: CYL_HOVER_WIDTH,
            color: ACCENT,
            round: false,
          }),
        ],
      },
    },
    rootPatch: {
      shadows: [glowShadow('halo', CYL_GLOW_BLUR, mixTransparent(ACCENT, 64))],
      z: 30,
    },
  }
}

/** 构建分集水器选中状态变体。 */
function cylSelectedVariant(): Twin2dVariant {
  return {
    id: 'selected',
    when: { kind: 'state', state: 'selected' },
    patch: {
      frame: {
        strokes: [
          cylStroke({
            id: 'ink',
            width: CYL_SELECTED_WIDTH,
            color: CYL_BODY_STROKE,
            round: false,
          }),
        ],
      },
    },
    rootPatch: { shadows: [glowShadow('halo', CYL_GLOW_BLUR, ACCENT)] },
  }
}

/** 构建分集水器报警状态变体。 */
function cylAlarmVariant(): Twin2dVariant {
  return {
    id: 'alarm',
    when: { kind: 'status', in: ['alarm'] },
    patch: {
      frame: {
        strokes: [
          cylStroke({
            id: 'ink',
            width: CYL_INK_WIDTH,
            color: DANGER,
            round: false,
          }),
        ],
      },
      'status-dot': { anim: { kind: 'pulse', durationMs: ALARM_MS } },
    },
    rootPatch: { shadows: [glowShadow('halo', CYL_GLOW_BLUR, DANGER)] },
  }
}

/** 构建水箱预置节点样式。 */
function waterTankStyle(): Twin2dNodeStyle {
  return twin2dWithChrome({
    id: 'water-tank',
    name: '水箱',
    category: 'vessel',
    accent: 'var(--accent-primary)',
    defaultStatus: 'online',
    size: { w: 196, h: 140 },
    prims: [tankFrame(), tankStubs(), statusDot()],
    ports: VESSEL_PORTS,
    slots: VESSEL_SLOTS,
    variants: [tankHoverVariant(), tankSelectedVariant(), tankAlarmVariant()],
  })
}

/** 构建分集水器预置节点样式。 */
function manifoldStyle(): Twin2dNodeStyle {
  return twin2dWithChrome({
    id: 'manifold',
    name: '分集水器',
    category: 'vessel',
    accent: 'var(--accent-secondary)',
    defaultStatus: 'online',
    size: { w: CYL_W, h: CYL_H },
    outline: { kind: 'round', r: CYL_CAP_RX },
    prims: [
      cylFrame(),
      cylCap('cap-left', CYL_BODY_INSET),
      cylCap('cap-right', CYL_W - CYL_BODY_INSET),
      cylLine('line-warm', CYL_WARM_DY, CYL_WARM_STROKE),
      cylLine('line-cool', CYL_COOL_DY, CYL_COOL_STROKE),
      cylIcon(),
      cylBody(),
      statusDot(),
    ],
    ports: VESSEL_PORTS,
    slots: VESSEL_SLOTS,
    variants: [cylHoverVariant(), cylSelectedVariant(), cylAlarmVariant()],
  })
}

// 水箱与分集水器预置样式列表
export const TWIN_2D_VESSEL_STYLES: readonly Twin2dNodeStyle[] = [
  waterTankStyle(),
  manifoldStyle(),
]
