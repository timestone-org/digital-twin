/**
 * @fileoverview 余热回收、蒸汽锅炉、空气能与太阳能四个能源源预置节点样式。
 */
import { TWIN_2D_DEFAULT_PLACEHOLDER } from '../constants'
import { TWIN_2D_STATUSES } from '../kinds'
import { TWIN_2D_LABEL_NATURAL_WHEN, twin2dWithChrome } from './chrome'
import { TWIN_2D_PALETTE, mixTransparent } from './palette'
import type { Twin2dSpriteId } from '../kinds'
import type { Twin2dNodeStyle, Twin2dPort, Twin2dSlot } from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dExpr,
  Twin2dFill,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dShadow,
  Twin2dStrokePass,
  Twin2dTransition,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../typesPrim'

const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量
const TRANSITION_MS = 180 // 交互过渡动画时长（毫秒）
const ALARM_MS = 1000 // 报警动画周期（毫秒）

// 外壳、图标底板与能效药丸共用的过渡配置
const SURFACE_TRANSITION: Twin2dTransition = {
  props: ['border-color', 'background', 'box-shadow', 'transform'],
  durationMs: TRANSITION_MS,
  easing: 'ease',
}

// 悬浮卡显隐过渡配置
const TIP_TRANSITION: Twin2dTransition = {
  props: ['opacity', 'transform'],
  durationMs: TRANSITION_MS,
  easing: 'ease',
}

const TIP_SURFACE = 'var(--surface-overlay)' // 悬浮卡背景与箭头填充色
const TIP_SHEEN_TOP = 'rgba(8, 36, 62, 0.98)' // 悬浮卡渐变顶部颜色
const TIP_DROP_COLOR = 'rgba(0, 0, 0, 0.48)' // 悬浮卡下坠投影颜色
const HOVER_DROP_COLOR = 'rgba(0, 0, 0, 0.24)' // 悬停态外壳下坠投影颜色
const ICON_PLATE_FILL = 'rgba(var(--accent-primary-rgb), 0.06)' // 图标底板底色
const HOVER_BORDER = `color-mix(in srgb, ${ACCENT} 86%, var(--text-primary))` // 悬停态描边颜色
const ALARM_BORDER = 'var(--state-danger)' // 报警态描边颜色
const STATUS_COLOR = 'var(--t2-status)' // 节点状态点颜色变量
const RADIUS_MD = 8 // 外壳圆角半径
const RADIUS_SM = 4 // 图标底板与悬浮卡圆角半径

/**
 * 生成指定透明度的强调色混色串。
 * @param percent 保留的原色百分比
 */
function alpha(percent: number): string {
  return mixTransparent(ACCENT, percent)
}

/**
 * 构建外发光阴影配置。
 * @param id 阴影标识
 * @param blur 模糊半径
 * @param color 阴影颜色
 */
function glow(id: string, blur: number, color: string): Twin2dShadow {
  return { id, inset: false, x: 0, y: 0, blur, spread: 0, color }
}

/**
 * 构建内发光阴影配置。
 * @param id 阴影标识
 * @param blur 模糊半径
 * @param color 阴影颜色
 */
function innerGlow(id: string, blur: number, color: string): Twin2dShadow {
  return { id, inset: true, x: 0, y: 0, blur, spread: 0, color }
}

/**
 * 构建向下偏移的投影配置。
 * @param id 阴影标识
 * @param y 纵向偏移量
 * @param blur 模糊半径
 * @param color 阴影颜色
 */
function drop(
  id: string,
  y: number,
  blur: number,
  color: string,
): Twin2dShadow {
  return { id, inset: false, x: 0, y, blur, spread: 0, color }
}

/**
 * 构建扩散实边阴影配置。
 * @param id 阴影标识
 * @param spread 扩散半径
 * @param color 阴影颜色
 */
function ring(id: string, spread: number, color: string): Twin2dShadow {
  return { id, inset: false, x: 0, y: 0, blur: 0, spread, color }
}

/**
 * 构建纯色填充配置。
 * @param id 填充层标识
 * @param color 填充颜色
 */
function solid(id: string, color: string): Twin2dFill {
  return { kind: 'solid', id, color, opacity: 1 }
}

/**
 * 构建双色标线性渐变填充配置。
 * @param id 填充层标识
 * @param angle 渐变角度
 * @param from 起始颜色
 * @param to 结束颜色
 */
function linear(
  id: string,
  angle: number,
  from: string,
  to: string,
): Twin2dFill {
  return {
    kind: 'linear',
    id,
    angle,
    stops: [
      { id: `${id}-a`, color: from, at: 0 },
      { id: `${id}-b`, color: to, at: 1 },
    ],
    opacity: 1,
  }
}

/**
 * 构建顶部径向光斑填充配置。
 * @param id 填充层标识
 * @param cx 圆心横坐标比例
 * @param percent 中心原色百分比
 * @param fade 渐隐终止位置比例
 */
function halo(
  id: string,
  cx: number,
  percent: number,
  fade: number,
): Twin2dFill {
  return {
    kind: 'radial',
    id,
    cx,
    cy: 0,
    r: 1,
    stops: [
      { id: `${id}-a`, color: alpha(percent), at: 0 },
      { id: `${id}-b`, color: 'transparent', at: fade },
    ],
    opacity: 1,
  }
}

/**
 * 构建非缩放矢量描边配置。
 * @param id 描边层标识
 * @param width 描边线宽
 * @param color 描边颜色
 */
function stroke(id: string, width: number, color: string): Twin2dStrokePass {
  return {
    id,
    width,
    color,
    dash: [],
    cap: 'butt',
    join: 'miter',
    opacity: 1,
    nonScaling: true,
  }
}

// 图元基础字段默认值
const PRIM_BASE: Omit<Twin2dPrimBase, 'id'> = {
  at: { kind: 'flow' },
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
  transformOrigin: '50% 50%',
  pointerEvents: 'auto',
  keepUpright: false,
}

// 容器图元默认属性
const BOX_REST: Omit<Twin2dBoxPrim, keyof Twin2dPrimBase | 'kind'> = {
  layout: {
    flow: 'row',
    gap: 0,
    align: 'center',
    justify: 'start',
    wrap: false,
    pad: [0, 0, 0, 0],
  },
  fills: [],
  border: {
    width: 0,
    style: 'none',
    color: 'currentColor',
    sides: { top: true, right: true, bottom: true, left: true },
  },
  radius: 0,
  shadows: [],
  backdropBlur: 0,
  clip: false,
  cursor: 'default',
  children: [],
}

// 文本图元默认属性
const TXT_REST: Omit<Twin2dTxtPrim, keyof Twin2dPrimBase | 'kind'> = {
  src: { kind: 'lit', text: '' },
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

/**
 * 构建四边全开的实线边框配置。
 * @param width 边框线宽
 * @param color 边框颜色
 */
function edge(width: number, color: string): Twin2dBoxPrim['border'] {
  return {
    width,
    style: 'solid',
    color,
    sides: { top: true, right: true, bottom: true, left: true },
  }
}

// 状态点可见性条件（有效运行状态时显示）
const STATUS_PRESENT: Twin2dCondition = { kind: 'status', in: TWIN_2D_STATUSES }

// 能量读数区与悬浮卡的可见性条件
const ENERGY_WHEN: Twin2dPrimBase['when'] = {
  kind: 'has',
  slots: ['input_kwh', 'output_kwh', 'efficiency_pct'],
  mode: 'any',
}

// 节点外壳默认渐变填充
const FRAME_FILLS: readonly Twin2dFill[] = [
  linear('frame-base', 150, 'var(--t2-fill-a)', 'var(--t2-fill-b)'),
]

// 节点外壳默认阴影
const FRAME_SHADOWS: readonly Twin2dShadow[] = [
  innerGlow('frame-inner', 14, alpha(12)),
  glow('frame-outer', 8, alpha(22)),
]

/** 实时数值槽位构造参数。 */
interface LiveSlotSpec {
  key: string
  label: string
  unit: string
  precision: number | null
}

/**
 * 构建实时数值槽位。
 * @param spec 槽位配置（键名、显示标签、单位与精度）
 */
function liveSlot(spec: LiveSlotSpec): Twin2dSlot {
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
    primary: false,
    expr: null,
  }
}

/** 派生数值槽位构造参数。 */
interface DerivedSlotSpec {
  key: string
  label: string
  unit: string
  precision: number | null
  expr: Twin2dExpr
}

/**
 * 构建由表达式计算的派生数值槽位。
 * @param spec 槽位配置（键名、显示标签、单位、精度与表达式）
 */
function derivedSlot(spec: DerivedSlotSpec): Twin2dSlot {
  return {
    key: spec.key,
    label: spec.label,
    kind: 'derived',
    dataType: 'number',
    unit: spec.unit,
    precision: spec.precision,
    format: 'auto',
    enumMap: {},
    placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
    primary: false,
    expr: spec.expr,
  }
}

// 输出能量回退表达式
const OUTPUT_EXPR: Twin2dExpr = {
  kind: 'first',
  of: [
    { kind: 'slot', slot: 'output_kwh' },
    { kind: 'slot', slot: 'today_kwh' },
  ],
}

// 能效回退计算表达式
const EFFICIENCY_EXPR: Twin2dExpr = {
  kind: 'first',
  of: [
    { kind: 'slot', slot: 'efficiency_pct' },
    { kind: 'scale', of: { kind: 'slot', slot: 'cop' }, by: 100 },
    {
      kind: 'ratio',
      num: { kind: 'slot', slot: 'output_kwh' },
      den: { kind: 'slot', slot: 'input_kwh' },
      scale: 100,
    },
  ],
}

// 能源源节点共用槽位定义表
const SOURCE_SLOTS: readonly Twin2dSlot[] = [
  {
    ...liveSlot({
      key: 'input_kwh',
      label: '输入能量',
      unit: 'kWh',
      precision: 0,
    }),
    format: 'grouped',
  },
  {
    ...liveSlot({
      key: 'output_kwh',
      label: '输出能量',
      unit: 'kWh',
      precision: null,
    }),
    primary: true,
  },
  liveSlot({
    key: 'efficiency_pct',
    label: '能效',
    unit: '%',
    precision: null,
  }),
  liveSlot({
    key: 'today_kwh',
    label: '今日产能',
    unit: 'kWh',
    precision: null,
  }),
  liveSlot({ key: 'power_kw', label: '当前功率', unit: 'kW', precision: null }),
  liveSlot({ key: 'temperature_c', label: '温度', unit: '℃', precision: null }),
  liveSlot({ key: 'flow_m3h', label: '流量', unit: 'm³/h', precision: null }),
  {
    key: 'status',
    label: '状态',
    kind: 'live',
    dataType: 'enum',
    unit: '',
    precision: null,
    format: 'auto',
    enumMap: { '0': '离线', '1': '运行', '2': '待机', '3': '报警' },
    placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
    primary: false,
    expr: null,
  },
  liveSlot({ key: 'cop', label: '性能系数', unit: '', precision: null }),
  {
    ...derivedSlot({
      key: 'output',
      label: '输出（读数行）',
      unit: '',
      precision: null,
      expr: OUTPUT_EXPR,
    }),
    format: 'kwhShort',
  },
  {
    ...derivedSlot({
      key: 'output_total',
      label: '输出（悬浮卡）',
      unit: 'kWh',
      precision: 0,
      expr: OUTPUT_EXPR,
    }),
    format: 'grouped',
  },
  {
    ...derivedSlot({
      key: 'efficiency',
      label: '能效（合成）',
      unit: '%',
      precision: null,
      expr: EFFICIENCY_EXPR,
    }),
    format: 'trim2',
  },
]

/** 四边中点端口构造参数。 */
interface PortSpec {
  id: string
  side: Twin2dPort['side']
  t: number
}

/**
 * 构建位于节点边缘中点的双向连接端口。
 * @param spec 端口标识、朝向边及周长参数
 */
function midPort(spec: PortSpec): Twin2dPort {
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

// 能源源节点四边中点端口列表
const SOURCE_PORTS: readonly Twin2dPort[] = [
  midPort({ id: 'l', side: 'left', t: 0.875 }),
  midPort({ id: 'r', side: 'right', t: 0.375 }),
  midPort({ id: 't', side: 'top', t: 0.125 }),
  midPort({ id: 'b', side: 'bottom', t: 0.625 }),
]

// 读数说明文字字体配置
const CAPTION_FONT = {
  size: 12,
  letterSpacing: 0,
  color: 'var(--text-secondary)',
}

// 悬浮卡行标签字体配置
const TIP_LABEL_FONT = { size: 12, color: 'var(--text-secondary)' }

/**
 * 构建静态说明文字图元。
 * @param id 图元标识
 * @param text 显示文本
 * @param font 字体配置
 * @param lineHeight 可选行高倍数
 */
function caption(
  id: string,
  text: string,
  font: Twin2dTxtPrim['font'],
  lineHeight: number | null = null,
): Twin2dTxtPrim {
  return {
    ...PRIM_BASE,
    ...TXT_REST,
    kind: 'txt',
    id,
    src: { kind: 'lit', text },
    font,
    lineHeight,
  }
}

/**
 * 构建读数行内不换行的说明文字图元。
 * @param id 图元标识
 * @param text 显示文本
 */
function inlineCaption(id: string, text: string): Twin2dTxtPrim {
  return { ...caption(id, text, CAPTION_FONT), nowrap: true }
}

const TIP_ROW_LINE_HEIGHT = 1.55 // 悬浮卡数据行行高倍数

/**
 * 构建悬浮卡数据行右侧的读数图元。
 * @param id 图元标识
 * @param slot 绑定的槽位键名
 */
function tipValue(id: string, slot: string): Twin2dTxtPrim {
  return {
    ...PRIM_BASE,
    ...TXT_REST,
    kind: 'txt',
    id,
    src: { kind: 'slot', slot },
    font: {
      family: 'var(--font-digit)',
      size: 15,
      weight: 400,
      color: ACCENT,
    },
    lineHeight: TIP_ROW_LINE_HEIGHT,
    nowrap: true,
    shadows: [glow(`${id}-glow`, 6, alpha(38))],
  }
}

/**
 * 构建悬浮卡内包含标签与读数的单行容器图元。
 * @param id 行标识后缀
 * @param label 行标签文本
 * @param slot 读数绑定的槽位键名
 */
function tipRow(id: string, label: string, slot: string): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: `tip-row-${id}`,
    layout: {
      flow: 'row',
      gap: 14,
      align: 'baseline',
      justify: 'between',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    children: [
      caption(`tip-${id}-label`, label, TIP_LABEL_FONT, TIP_ROW_LINE_HEIGHT),
      tipValue(`tip-${id}-value`, slot),
    ],
  }
}

/** 构建悬浮卡底边指示箭头矢量图元。 */
function tipArrow(): Twin2dVecPrim {
  return {
    ...PRIM_BASE,
    kind: 'vec',
    id: 'tip-arrow',
    at: {
      kind: 'abs',
      left: '50%',
      right: null,
      top: null,
      bottom: -5,
      tx: '-50%',
      ty: '0',
    },
    size: { w: 8, h: 8 },
    rotate: 45,
    pointerEvents: 'none',
    coord: 'unit',
    shape: {
      kind: 'poly',
      points: [
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      closed: false,
    },
    fill: { kind: 'color', color: TIP_SURFACE },
    strokes: [stroke('tip-arrow-edge', 1, alpha(48))],
    gradients: [],
    stretch: true,
  }
}

// 悬浮卡背景填充层列表
const TIP_FILLS: readonly Twin2dFill[] = [
  solid('tip-base', TIP_SURFACE),
  halo('tip-halo', 0.5, 22, 0.58),
  linear('tip-sheen', 180, TIP_SHEEN_TOP, TIP_SURFACE),
]

// 悬浮卡阴影层列表
const TIP_SHADOWS: readonly Twin2dShadow[] = [
  innerGlow('tip-inner', 18, alpha(14)),
  drop('tip-drop', 12, 26, TIP_DROP_COLOR),
  glow('tip-glow', 18, alpha(30)),
]

/** 构建悬浮卡标题文本图元。 */
function tipTitle(): Twin2dTxtPrim {
  return {
    ...PRIM_BASE,
    ...TXT_REST,
    kind: 'txt',
    id: 'tip-title',
    maxWidth: 220,
    src: { kind: 'label' },
    font: { size: 12, weight: 600, color: 'var(--text-title)' },
    nowrap: true,
    ellipsis: true,
    titleAttr: false,
  }
}

/** 构建悬浮卡正文指标行列表容器图元。 */
function tipRows(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'tip-rows',
    layout: {
      flow: 'col',
      gap: 0,
      align: 'stretch',
      justify: 'start',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    children: [
      tipRow('input', '输入能量', 'input_kwh'),
      tipRow('output', '输出能量', 'output_total'),
      tipRow('efficiency', '能效', 'efficiency'),
    ],
  }
}

/** 构建能量详情悬浮卡容器图元。 */
function energyTip(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'energy-tip',
    at: {
      kind: 'abs',
      left: '50%',
      right: null,
      top: -10,
      bottom: null,
      tx: '-50%',
      ty: 'calc(-100% - 4px)',
    },
    minWidth: 188,
    z: 10,
    opacity: 0,
    scale: 0.96,
    transformOrigin: '50% 100%',
    pointerEvents: 'none',
    when: ENERGY_WHEN,
    transition: TIP_TRANSITION,
    layout: {
      flow: 'col',
      gap: 6,
      align: 'stretch',
      justify: 'start',
      wrap: false,
      pad: [8, 10, 8, 10],
    },
    fills: TIP_FILLS,
    border: edge(1, alpha(62)),
    radius: RADIUS_SM,
    shadows: TIP_SHADOWS,
    backdropBlur: 8,
    children: [tipArrow(), tipTitle(), tipRows()],
  }
}

/** 构建能效百分比药丸图元。 */
function efficiencyPill(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'energy-pct',
    layout: {
      flow: 'row',
      gap: 0,
      align: 'center',
      justify: 'center',
      wrap: false,
      pad: [1, 6, 1, 6],
    },
    fills: [solid('pct-bg', alpha(14))],
    border: edge(1, alpha(52)),
    radius: 'pill',
    shadows: [glow('pct-glow', 8, alpha(26))],
    transition: SURFACE_TRANSITION,
    children: [
      {
        ...PRIM_BASE,
        ...TXT_REST,
        kind: 'txt',
        id: 'efficiency-value',
        src: { kind: 'slot', slot: 'efficiency' },
        font: {
          family: 'var(--font-digit)',
          size: 20,
          letterSpacing: 0.4,
          color: ACCENT,
        },
        lineHeight: 1.1,
      },
    ],
  }
}

/** 构建输出能量主读数组容器图元。 */
function energyMain(): Twin2dBoxPrim {
  const value: Twin2dTxtPrim = {
    ...PRIM_BASE,
    ...TXT_REST,
    kind: 'txt',
    id: 'output-value',
    src: { kind: 'slot', slot: 'output' },
    font: {
      family: 'var(--font-digit)',
      size: 28,
      letterSpacing: 0.5,
      color: ACCENT,
    },
    shadows: [glow('output-glow', 3, alpha(70))],
  }
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'energy-main',
    layout: {
      flow: 'row',
      gap: 4,
      align: 'baseline',
      justify: 'start',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    children: [
      inlineCaption('energy-label', '输出'),
      value,
      inlineCaption('energy-unit', 'kWh'),
    ],
  }
}

/** 构建包含输出能量主读数与能效药丸的读数行图元。 */
function readingsRow(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'readings',
    when: ENERGY_WHEN,
    layout: {
      flow: 'row',
      gap: 10,
      align: 'baseline',
      justify: 'between',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    children: [energyMain(), efficiencyPill()],
  }
}

/** 构建包含标题与读数行的主体列容器图元。 */
function bodyColumn(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'body',
    size: { w: '100%', h: 'auto' },
    layout: {
      flow: 'col',
      gap: 2,
      align: 'stretch',
      justify: 'start',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    children: [
      {
        ...PRIM_BASE,
        ...TXT_REST,
        kind: 'txt',
        id: 'label-natural',
        when: TWIN_2D_LABEL_NATURAL_WHEN,
        src: { kind: 'label' },
        font: { size: 18, weight: 600, color: 'var(--text-primary)' },
        nowrap: true,
        ellipsis: true,
        titleAttr: true,
      },
      readingsRow(),
    ],
  }
}

/**
 * 构建带底板的能源源图标图元。
 * @param sprite 图标资源标识
 */
function iconPlate(sprite: Twin2dSpriteId): Twin2dBoxPrim {
  const glyph: Twin2dIcoPrim = {
    ...PRIM_BASE,
    kind: 'ico',
    id: 'glyph',
    size: { w: 26, h: 26 },
    src: { kind: 'sprite', id: sprite },
    color: ACCENT,
  }
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'icon',
    size: { w: 34, h: 34 },
    layout: {
      flow: 'none',
      gap: 0,
      align: 'center',
      justify: 'center',
      wrap: false,
      pad: [0, 0, 0, 0],
    },
    fills: [solid('icon-plate', ICON_PLATE_FILL)],
    border: edge(1, alpha(40)),
    radius: RADIUS_SM,
    transition: SURFACE_TRANSITION,
    children: [glyph],
  }
}

/**
 * 构建能源源节点外框图元。
 * @param sprite 图标资源标识
 */
function frameBox(sprite: Twin2dSpriteId): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'frame',
    at: { kind: 'fill', inset: [0, 0, 0, 0] },
    layout: {
      flow: 'row',
      gap: 8,
      align: 'center',
      justify: 'start',
      wrap: false,
      pad: [6, 10, 6, 10],
    },
    fills: FRAME_FILLS,
    border: edge(1.5, ACCENT),
    radius: RADIUS_MD,
    shadows: FRAME_SHADOWS,
    cursor: 'help',
    transition: SURFACE_TRANSITION,
    children: [iconPlate(sprite), bodyColumn()],
  }
}

/** 构建节点右下角状态指示点图元。 */
function statusDot(): Twin2dBoxPrim {
  return {
    ...PRIM_BASE,
    ...BOX_REST,
    kind: 'box',
    id: 'status-dot',
    at: {
      kind: 'abs',
      left: null,
      right: 5,
      top: null,
      bottom: 5,
      tx: '0',
      ty: '0',
    },
    size: { w: 7, h: 7 },
    z: 5,
    when: STATUS_PRESENT,
    fills: [solid('dot-bg', STATUS_COLOR)],
    radius: 'pill',
    shadows: [glow('dot-glow', 6, STATUS_COLOR)],
  }
}

/**
 * 构建单个能源源节点的完整图元列表。
 * @param sprite 图标资源标识
 */
function sourcePrims(sprite: Twin2dSpriteId): readonly Twin2dPrim[] {
  return [frameBox(sprite), energyTip(), statusDot()]
}

// 悬停状态变体
const HOVER_VARIANT: Twin2dNodeStyle['variants'][number] = {
  id: 'hover',
  when: { kind: 'state', state: 'hover' },
  rootPatch: { lift: 3, scale: 1.025, z: 30 },
  patch: {
    frame: {
      border: edge(1.5, HOVER_BORDER),
      fills: [...FRAME_FILLS, halo('frame-halo', 0.25, 18, 0.54)],
      shadows: [
        innerGlow('frame-inner', 18, alpha(18)),
        drop('frame-drop', 8, 18, HOVER_DROP_COLOR),
        glow('frame-outer', 18, alpha(42)),
      ],
    },
    icon: {
      scale: 1.08,
      border: edge(1, alpha(62)),
      fills: [solid('icon-plate', alpha(16))],
      shadows: [glow('icon-glow', 12, alpha(34))],
    },
    'energy-tip': {
      opacity: 1,
      scale: 1,
      at: {
        kind: 'abs',
        left: '50%',
        right: null,
        top: -10,
        bottom: null,
        tx: '-50%',
        ty: 'calc(-100% - 8px)',
      },
    },
  },
}

// 选中状态变体
const SELECTED_VARIANT: Twin2dNodeStyle['variants'][number] = {
  id: 'selected',
  when: { kind: 'state', state: 'selected' },
  rootPatch: {},
  patch: {
    frame: {
      shadows: [ring('sel-ring', 2, ACCENT), glow('sel-glow', 16, alpha(45))],
    },
  },
}

// 报警状态变体
const ALARM_VARIANT: Twin2dNodeStyle['variants'][number] = {
  id: 'alarm',
  when: { kind: 'status', in: ['alarm'] },
  rootPatch: {},
  patch: {
    frame: {
      border: edge(1.5, ALARM_BORDER),
      anim: { kind: 'breathe', durationMs: ALARM_MS },
    },
    'status-dot': { anim: { kind: 'pulse', durationMs: ALARM_MS } },
  },
}

// 能源源节点变体覆盖顺序列表
const SOURCE_VARIANTS: Twin2dNodeStyle['variants'] = [
  HOVER_VARIANT,
  SELECTED_VARIANT,
  ALARM_VARIANT,
]

/** 能源源样式身份配置。 */
interface SourceStyleSpec {
  id: string
  name: string
  accent: string
  sprite: Twin2dSpriteId
}

/**
 * 构建单个能源源预置节点样式。
 * @param spec 样式配置（标识、名称、强调色与图标标识）
 */
function sourceStyle(spec: SourceStyleSpec): Twin2dNodeStyle {
  return twin2dWithChrome({
    id: spec.id,
    name: spec.name,
    category: 'source',
    accent: spec.accent,
    defaultStatus: 'online',
    size: { w: 224, h: 124 },
    prims: sourcePrims(spec.sprite),
    ports: SOURCE_PORTS,
    slots: SOURCE_SLOTS,
    variants: SOURCE_VARIANTS,
  })
}

// 能源源预置样式标识列表
export const TWIN_2D_SOURCE_STYLE_IDS = [
  'waste-heat-source',
  'steam-source',
  'air-source',
  'solar-source',
] as const

// 能源源预置样式列表
export const TWIN_2D_SOURCE_STYLES: readonly Twin2dNodeStyle[] = [
  sourceStyle({
    id: 'waste-heat-source',
    name: '余热回收',
    accent: TWIN_2D_PALETTE.wasteHeat,
    sprite: 'ico-src-waste-heat',
  }),
  sourceStyle({
    id: 'steam-source',
    name: '蒸汽锅炉',
    accent: TWIN_2D_PALETTE.steam,
    sprite: 'ico-src-steam',
  }),
  sourceStyle({
    id: 'air-source',
    name: '空气能',
    accent: TWIN_2D_PALETTE.airEnergy,
    sprite: 'ico-src-air-source',
  }),
  sourceStyle({
    id: 'solar-source',
    name: '太阳能',
    accent: TWIN_2D_PALETTE.solar,
    sprite: 'ico-src-solar',
  }),
]
