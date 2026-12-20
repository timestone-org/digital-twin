/** @fileoverview 定义预置电路符号节点样式集合。 */
import type {
  Twin2dAnchor9,
  Twin2dPortDir,
  Twin2dPortSide,
  Twin2dStrokeCap,
  Twin2dStrokeJoin,
} from '../kinds'
import type {
  Twin2dNodeStyle,
  Twin2dPinMarker,
  Twin2dPort,
  Twin2dPortAt,
} from '../types'
import type {
  Twin2dPaint,
  Twin2dPrimBase,
  Twin2dShape,
  Twin2dStrokePass,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../typesPrim'

const INK_WIDTH = 1.5 // 电路符号线条默认线宽
const INK = 'var(--t2-accent)' // 符号本体颜色自定义属性
const PIN_INK = 'var(--text-primary)' // 引脚与标号颜色令牌
const PIN_LENGTH = 8 // 引脚伸出长度
const LABEL_SIZE = 12 // 元件标号字号
const LABEL_WEIGHT = 500 // 元件标号字重
const NO_FILL: Twin2dPaint = { kind: 'none' } // 无填充配置
const SOLID_INK: Twin2dPaint = { kind: 'color', color: INK } // 实心强调色填充配置
const NO_STROKE: readonly Twin2dStrokePass[] = [] // 空描边配置

// 电路符号图元公共基础属性
const PRIM_BASE: Omit<Twin2dPrimBase, 'id'> = {
  at: { kind: 'fill', inset: [0, 0, 0, 0] },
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
  pointerEvents: 'none',
  keepUpright: false,
}

/**
 * 构建符号线条单遍描边配置。
 * @param cap 线端样式
 * @param join 折角样式
 */
function ink(
  cap: Twin2dStrokeCap,
  join: Twin2dStrokeJoin,
): readonly Twin2dStrokePass[] {
  return [
    {
      id: 'ink',
      width: INK_WIDTH,
      color: INK,
      dash: [],
      cap,
      join,
      opacity: 1,
      nonScaling: false,
    },
  ]
}

/**
 * 构建电路符号矢量图元。
 * @param id 图元标识
 * @param shape 矢量几何配置
 * @param fill 填充配置
 * @param strokes 描边配置列表
 */
function vec(
  id: string,
  shape: Twin2dShape,
  fill: Twin2dPaint,
  strokes: readonly Twin2dStrokePass[],
): Twin2dVecPrim {
  return {
    ...PRIM_BASE,
    id,
    kind: 'vec',
    coord: 'px',
    shape,
    fill,
    strokes,
    gradients: [],
    stretch: false,
  }
}

/**
 * 构建电路符号直线图元。
 * @param id 图元标识
 * @param x1 起点横坐标
 * @param y1 起点纵坐标
 * @param x2 终点横坐标
 * @param y2 终点纵坐标
 */
function seg(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Twin2dVecPrim {
  return vec(
    id,
    { kind: 'line', x1, y1, x2, y2 },
    NO_FILL,
    ink('round', 'round'),
  )
}

/**
 * 构建保持正立的元件标号文本图元。
 * @param anchor 标号贴边锚点
 */
function designator(anchor: Twin2dAnchor9): Twin2dTxtPrim {
  return {
    ...PRIM_BASE,
    id: 'ref',
    kind: 'txt',
    at: { kind: 'anchor', anchor, dx: 0, dy: 0 },
    keepUpright: true,
    src: { kind: 'label' },
    font: { size: LABEL_SIZE, weight: LABEL_WEIGHT, color: PIN_INK },
    lineHeight: null,
    align: 'center',
    baseline: 'auto',
    nowrap: true,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
  }
}

// 端口沿出线方向延伸的引脚标记配置
const PIN_MARKER: Twin2dPinMarker = {
  shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
  strokes: [
    {
      id: 'pin',
      width: INK_WIDTH,
      color: PIN_INK,
      dash: [],
      cap: 'butt',
      join: 'miter',
      opacity: 1,
      nonScaling: false,
    },
  ],
  fill: NO_FILL,
  length: PIN_LENGTH,
}

/**
 * 构建盒内归一化坐标端口位置。
 * @param x 横向归一化坐标
 * @param y 纵向归一化坐标
 */
function xy(x: number, y: number): Twin2dPortAt {
  return { kind: 'xy', x, y }
}

/**
 * 构建带引脚标记的端口定义。
 * @param id 端口标识
 * @param name 引脚名称
 * @param at 端口位置
 * @param dir 端口方向属性
 * @param side 端口出线方向
 */
function pin(
  id: string,
  name: string,
  at: Twin2dPortAt,
  dir: Twin2dPortDir,
  side: Twin2dPortSide,
): Twin2dPort {
  return { id, name, at, dir, side, showName: false, marker: PIN_MARKER }
}

/**
 * 构建无引脚标记的接线点端口定义。
 * @param id 端口标识
 * @param name 端口名称
 * @param t 周长参数
 * @param side 端口出线方向
 */
function tap(
  id: string,
  name: string,
  t: number,
  side: Twin2dPortSide,
): Twin2dPort {
  return {
    id,
    name,
    at: { kind: 'perim', t },
    dir: 'both',
    side,
    showName: false,
    marker: null,
  }
}

// 电路符号族样式公共基础字段
const STYLE_BASE = {
  category: 'circuit',
  accent: PIN_INK,
  defaultStatus: 'hidden',
  outline: { kind: 'rect', r: 0 },
  slots: [],
  variants: [],
} as const

// 电阻符号预置样式
export const TWIN_2D_CIRCUIT_RESISTOR: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-resistor',
  name: '电阻',
  size: { w: 40, h: 20 },
  prims: [
    seg('lead-1', 0, 10, 8, 10),
    seg('lead-2', 32, 10, 40, 10),
    vec(
      'body',
      { kind: 'rect', x: 8, y: 7, w: 24, h: 6, rx: 0 },
      NO_FILL,
      ink('butt', 'miter'),
    ),
    designator('t'),
  ],
  ports: [
    pin('1', '1', xy(0, 0.5), 'passive', 'left'),
    pin('2', '2', xy(1, 0.5), 'passive', 'right'),
  ],
}

// 电容符号预置样式
export const TWIN_2D_CIRCUIT_CAPACITOR: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-capacitor',
  name: '电容',
  size: { w: 40, h: 20 },
  prims: [
    seg('lead-1', 0, 10, 17, 10),
    seg('lead-2', 23, 10, 40, 10),
    seg('plate-1', 17, 3, 17, 17),
    seg('plate-2', 23, 3, 23, 17),
    designator('t'),
  ],
  ports: [
    pin('1', '1', xy(0, 0.5), 'passive', 'left'),
    pin('2', '2', xy(1, 0.5), 'passive', 'right'),
  ],
}

// 电感符号预置样式
export const TWIN_2D_CIRCUIT_INDUCTOR: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-inductor',
  name: '电感',
  size: { w: 40, h: 20 },
  prims: [
    seg('lead-1', 0, 10, 8, 10),
    seg('lead-2', 32, 10, 40, 10),
    vec(
      'body',
      {
        kind: 'path',
        d:
          'M 8 10 A 3 3 0 0 1 14 10 A 3 3 0 0 1 20 10' +
          ' A 3 3 0 0 1 26 10 A 3 3 0 0 1 32 10',
      },
      NO_FILL,
      ink('round', 'round'),
    ),
    designator('t'),
  ],
  ports: [
    pin('1', '1', xy(0, 0.5), 'passive', 'left'),
    pin('2', '2', xy(1, 0.5), 'passive', 'right'),
  ],
}

// 二极管符号预置样式
export const TWIN_2D_CIRCUIT_DIODE: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-diode',
  name: '二极管',
  size: { w: 40, h: 20 },
  prims: [
    seg('lead-a', 0, 10, 14, 10),
    seg('lead-k', 26, 10, 40, 10),
    vec(
      'tri',
      {
        kind: 'poly',
        points: [
          [14, 4],
          [14, 16],
          [26, 10],
        ],
        closed: true,
      },
      SOLID_INK,
      NO_STROKE,
    ),
    seg('bar', 26, 4, 26, 16),
    designator('t'),
  ],
  ports: [
    pin('a', 'A', xy(0, 0.5), 'in', 'left'),
    pin('k', 'K', xy(1, 0.5), 'out', 'right'),
  ],
}

// 开关符号预置样式
export const TWIN_2D_CIRCUIT_SWITCH: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-switch',
  name: '开关',
  size: { w: 40, h: 20 },
  prims: [
    seg('lead-1', 0, 10, 12, 10),
    seg('lead-2', 28, 10, 40, 10),
    vec(
      'pivot',
      { kind: 'ellipse', cx: 12, cy: 10, rx: 1.5, ry: 1.5 },
      SOLID_INK,
      NO_STROKE,
    ),
    vec(
      'contact',
      { kind: 'ellipse', cx: 28, cy: 10, rx: 1.5, ry: 1.5 },
      SOLID_INK,
      NO_STROKE,
    ),
    seg('blade', 12, 10, 27, 3),
    designator('t'),
  ],
  ports: [
    pin('1', '1', xy(0, 0.5), 'passive', 'left'),
    pin('2', '2', xy(1, 0.5), 'passive', 'right'),
  ],
}

// 接地符号预置样式
export const TWIN_2D_CIRCUIT_GROUND: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-ground',
  name: '接地',
  size: { w: 24, h: 20 },
  prims: [
    seg('lead', 12, 0, 12, 10),
    seg('bar-1', 4, 10, 20, 10),
    seg('bar-2', 7, 14, 17, 14),
    seg('bar-3', 10, 18, 14, 18),
    designator('r'),
  ],
  ports: [pin('1', 'GND', xy(0.5, 0), 'in', 'top')],
}

// 电源符号预置样式
export const TWIN_2D_CIRCUIT_SOURCE: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-source',
  name: '电源',
  size: { w: 32, h: 40 },
  prims: [
    seg('lead-p', 16, 0, 16, 8),
    seg('lead-n', 16, 32, 16, 40),
    vec(
      'body',
      { kind: 'ellipse', cx: 16, cy: 20, rx: 12, ry: 12 },
      NO_FILL,
      ink('butt', 'miter'),
    ),
    seg('plus-h', 12, 14, 20, 14),
    seg('plus-v', 16, 10, 16, 18),
    designator('r'),
  ],
  ports: [
    pin('p', '+', xy(0.5, 0), 'out', 'top'),
    pin('n', '−', xy(0.5, 1), 'in', 'bottom'),
  ],
}

// 接线点符号预置样式
export const TWIN_2D_CIRCUIT_JUNCTION: Twin2dNodeStyle = {
  ...STYLE_BASE,
  id: 'circuit-junction',
  name: '接线点',
  size: { w: 6, h: 6 },
  prims: [
    vec(
      'dot',
      { kind: 'ellipse', cx: 3, cy: 3, rx: 3, ry: 3 },
      SOLID_INK,
      NO_STROKE,
    ),
    designator('r'),
  ],
  ports: [
    tap('t', '1', 0.125, 'top'),
    tap('r', '2', 0.375, 'right'),
    tap('b', '3', 0.625, 'bottom'),
    tap('l', '4', 0.875, 'left'),
  ],
}

// 电路符号预置样式有序列表
export const TWIN_2D_CIRCUIT_STYLES: readonly Twin2dNodeStyle[] = [
  TWIN_2D_CIRCUIT_RESISTOR,
  TWIN_2D_CIRCUIT_CAPACITOR,
  TWIN_2D_CIRCUIT_INDUCTOR,
  TWIN_2D_CIRCUIT_DIODE,
  TWIN_2D_CIRCUIT_SWITCH,
  TWIN_2D_CIRCUIT_GROUND,
  TWIN_2D_CIRCUIT_SOURCE,
  TWIN_2D_CIRCUIT_JUNCTION,
]
