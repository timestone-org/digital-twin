/** @fileoverview DtIcon 图标注册表完整性与视框几何边界契约测试。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtIcon from '../../src/components/DtIcon/DtIcon.vue'
import { ICONS, isIconName } from '../../src/components/DtIcon/registry'

const WORKSPACE = process.cwd() // 当前扫描工作目录
const SEARCH_ROOTS = ['app/src', 'packages'] // 模板扫描根目录列表
const NAME_PATTERN = /(?<![:\w-])name="([a-z0-9-]+)"/g // 字面量图标名称匹配正则

/**
 * 递归收集目录下的所有 Vue 文件路径。
 * @param dir 待遍历的目录路径
 */
function collectVueFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...collectVueFiles(full))
    } else if (entry.endsWith('.vue')) {
      found.push(full)
    }
  }
  return found
}

/** 扫描模板中所有字面量图标名称及其所在文件。 */
function usedIconNames(): Map<string, string[]> {
  const usage = new Map<string, string[]>()
  for (const root of SEARCH_ROOTS) {
    for (const file of collectVueFiles(join(WORKSPACE, root))) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/<DtIcon\b[^>]*>/g)) {
        for (const name of match[0].matchAll(NAME_PATTERN)) {
          const key = name[1] as string
          usage.set(key, [...(usage.get(key) ?? []), file])
        }
      }
    }
  }
  return usage
}

/** 验证模板使用的图标名称均已注册且定义有效。 */
describe('图标注册表', () => {
  /** 验证模板中的每个字面量图标名都已登记。 */
  it('模板里用到的每个字面量名字都已登记', () => {
    const unregistered = [...usedIconNames().entries()].filter(
      ([name]) => !isIconName(name),
    )
    expect(unregistered).toEqual([])
  })

  /** 验证每个已注册图标至少包含一条绘制路径。 */
  it('每个图标至少有一条路径', () => {
    for (const [name, paths] of Object.entries(ICONS)) {
      expect(paths.length, name).toBeGreaterThan(0)
    }
  })
})

/** 验证 DtIcon 组件的渲染、尺寸与无障碍行为。 */
describe('DtIcon', () => {
  /** 验证已注册图标渲染对应数量的路径节点。 */
  it('登记过的名字渲染出对应数量的 path', () => {
    const wrapper = mount(DtIcon, { props: { name: 'user' } })
    expect(wrapper.findAll('path')).toHaveLength(ICONS.user.length)
  })

  /** 验证未注册图标不渲染图形且不报错。 */
  it('未登记的名字什么都不渲染，也不抛错', () => {
    const wrapper = mount(DtIcon, { props: { name: 'no-such-icon' } })
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  /** 验证传入尺寸应用到 SVG 宽高属性。 */
  it('尺寸落到 width / height 上', () => {
    const wrapper = mount(DtIcon, { props: { name: 'user', size: 32 } })
    expect(wrapper.find('svg').attributes('width')).toBe('32')
  })

  /** 验证非法尺寸回退至默认值。 */
  it('非法尺寸回退默认值而不是产出 NaN', () => {
    const wrapper = mount(DtIcon, { props: { name: 'user', size: Number.NaN } })
    expect(wrapper.find('svg').attributes('width')).toBe('18')
  })

  /** 验证图标 SVG 对读屏设备隐藏。 */
  it('图标对读屏隐藏：它是装饰，名称由承载它的控件给', () => {
    const wrapper = mount(DtIcon, { props: { name: 'user' } })
    expect(wrapper.find('svg').attributes('aria-hidden')).toBe('true')
  })
})

const VIEW_BOX = 24 // 图标视框边长
const STROKE_WIDTH = 2 // 图标描边宽度
const ARC_STEPS = 64 // 圆弧边界采样步数
const CURVE_STEPS = 32 // 三次曲线边界采样步数

/** 二维坐标点元组。 */
type Point = readonly [number, number]

/** 图形着墨包围盒边界。 */
interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** 路径解析画笔状态。 */
interface Pen {
  x: number
  y: number
  subpathX: number
  subpathY: number
  reflectX: number
  reflectY: number
}

const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, A: 7, Z: 0 } as const // 各路径命令参数个数
/** 支持的路径命令字面量联合类型。 */
type Command = keyof typeof ARITY
/** 除闭合外可绘制的路径命令类型。 */
type Drawable = Exclude<Command, 'Z'>

// 各命令参数对应的相对坐标轴映射
const AXES: Record<Command, readonly ('x' | 'y' | '-')[]> = {
  M: ['x', 'y'],
  L: ['x', 'y'],
  H: ['x'],
  V: ['y'],
  C: ['x', 'y', 'x', 'y', 'x', 'y'],
  S: ['x', 'y', 'x', 'y'],
  A: ['-', '-', '-', '-', '-', 'x', 'y'],
  Z: [],
}

const TOKEN = /([A-Za-z])([^A-Za-z]*)/g // 路径命令切分正则
const NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g // 路径数值匹配正则

/**
 * 判断字符是否为受支持的路径命令。
 * @param value 待判断的命令字母
 */
function isCommand(value: string): value is Command {
  return Object.hasOwn(ARITY, value)
}

/**
 * 读取指定下标的路径参数，缺失时抛出错误。
 * @param args 命令参数数组
 * @param index 参数下标
 */
function arg(args: readonly number[], index: number): number {
  const value = args[index]
  if (value === undefined) throw new Error(`路径参数缺失 #${index}`)
  return value
}

/**
 * 将画笔移动到指定坐标并返回采样点。
 * @param pen 当前画笔状态
 * @param x 目标横坐标
 * @param y 目标纵坐标
 */
function movePen(pen: Pen, x: number, y: number): Point[] {
  pen.x = x
  pen.y = y
  pen.reflectX = x
  pen.reflectY = y
  return [[x, y]]
}

/**
 * 执行移动命令并更新子路径起点。
 * @param pen 当前画笔状态
 * @param args 移动坐标参数
 */
function moveTo(pen: Pen, args: readonly number[]): Point[] {
  pen.subpathX = arg(args, 0)
  pen.subpathY = arg(args, 1)
  return movePen(pen, arg(args, 0), arg(args, 1))
}

/**
 * 闭合当前子路径并回到子路径起点。
 * @param pen 当前画笔状态
 */
function closePath(pen: Pen): Point[] {
  return movePen(pen, pen.subpathX, pen.subpathY)
}

/**
 * 采样三次贝塞尔曲线上的点集。
 * @param p0 起点坐标
 * @param p1 第一控制点坐标
 * @param p2 第二控制点坐标
 * @param p3 终点坐标
 */
function sampleCubic(p0: Point, p1: Point, p2: Point, p3: Point): Point[] {
  const points: Point[] = []
  for (let step = 1; step <= CURVE_STEPS; step += 1) {
    const t = step / CURVE_STEPS
    const u = 1 - t
    const [a, b, c, d] = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3]
    points.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ])
  }
  return points
}

/**
 * 绘制三次贝塞尔曲线并返回采样点。
 * @param pen 当前画笔状态
 * @param args 曲线控制点与终点参数
 */
function cubicTo(pen: Pen, args: readonly number[]): Point[] {
  const points = sampleCubic(
    [pen.x, pen.y],
    [arg(args, 0), arg(args, 1)],
    [arg(args, 2), arg(args, 3)],
    [arg(args, 4), arg(args, 5)],
  )
  movePen(pen, arg(args, 4), arg(args, 5))
  pen.reflectX = arg(args, 2)
  pen.reflectY = arg(args, 3)
  return points
}

/**
 * 绘制平滑三次贝塞尔曲线并返回采样点。
 * @param pen 当前画笔状态
 * @param args 第二控制点与终点参数
 */
function smoothCubicTo(pen: Pen, args: readonly number[]): Point[] {
  return cubicTo(pen, [
    2 * pen.x - pen.reflectX,
    2 * pen.y - pen.reflectY,
    arg(args, 0),
    arg(args, 1),
    arg(args, 2),
    arg(args, 3),
  ])
}

/**
 * 计算两个二维向量之间的有向夹角。
 * @param ux 第一向量横分量
 * @param uy 第一向量纵分量
 * @param vx 第二向量横分量
 * @param vy 第二向量纵分量
 */
function angleBetween(ux: number, uy: number, vx: number, vy: number): number {
  const scale = Math.hypot(ux, uy) * Math.hypot(vx, vy)
  const cosine = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / scale))
  return (ux * vy - uy * vx < 0 ? -1 : 1) * Math.acos(cosine)
}

/** 圆心参数化椭圆弧描述。 */
interface Arc {
  cx: number
  cy: number
  rx: number
  ry: number
  rotation: number
  theta: number
  delta: number
}

/**
 * 将端点式圆弧参数转换为圆心式参数。
 * @param from 圆弧起点坐标
 * @param args 圆弧命令参数
 */
function arcParams(from: Point, args: readonly number[]): Arc | null {
  let rx = Math.abs(arg(args, 0))
  let ry = Math.abs(arg(args, 1))
  if (rx === 0 || ry === 0) return null
  const rotation = (arg(args, 2) * Math.PI) / 180
  const largeArc = arg(args, 3) !== 0
  const sweep = arg(args, 4) !== 0
  const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)]
  const dx = (from[0] - arg(args, 5)) / 2
  const dy = (from[1] - arg(args, 6)) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  const overshoot = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (overshoot > 1) {
    const grow = Math.sqrt(overshoot)
    rx *= grow
    ry *= grow
  }
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const numerator = Math.max(rx * rx * ry * ry - denominator, 0)
  const factor =
    (largeArc === sweep ? -1 : 1) * Math.sqrt(numerator / denominator)
  const cx1 = (factor * rx * y1) / ry
  const cy1 = (-factor * ry * x1) / rx
  const [ux, uy] = [(x1 - cx1) / rx, (y1 - cy1) / ry]
  const [vx, vy] = [(-x1 - cx1) / rx, (-y1 - cy1) / ry]
  const spanned = angleBetween(ux, uy, vx, vy)
  const turn = 2 * Math.PI
  return {
    cx: cos * cx1 - sin * cy1 + (from[0] + arg(args, 5)) / 2,
    cy: sin * cx1 + cos * cy1 + (from[1] + arg(args, 6)) / 2,
    rx,
    ry,
    rotation,
    theta: angleBetween(1, 0, ux, uy),
    delta: sweep ? mod(spanned, turn) : mod(spanned, turn) - turn,
  }
}

/**
 * 计算非负模余数。
 * @param value 被除数
 * @param span 模周期
 */
function mod(value: number, span: number): number {
  return ((value % span) + span) % span
}

/**
 * 绘制椭圆弧并返回采样点。
 * @param pen 当前画笔状态
 * @param args 圆弧命令参数
 */
function arcTo(pen: Pen, args: readonly number[]): Point[] {
  const arc = arcParams([pen.x, pen.y], args)
  const end = movePen(pen, arg(args, 5), arg(args, 6))
  if (arc === null) return end
  const points: Point[] = []
  for (let step = 1; step <= ARC_STEPS; step += 1) {
    const angle = arc.theta + (arc.delta * step) / ARC_STEPS
    const [ax, ay] = [arc.rx * Math.cos(angle), arc.ry * Math.sin(angle)]
    points.push([
      Math.cos(arc.rotation) * ax - Math.sin(arc.rotation) * ay + arc.cx,
      Math.sin(arc.rotation) * ax + Math.cos(arc.rotation) * ay + arc.cy,
    ])
  }
  return points
}

// 可绘制路径命令到采样函数的分发表
const DRAW: Record<Drawable, (pen: Pen, args: readonly number[]) => Point[]> = {
  M: moveTo,
  L: (pen, args) => movePen(pen, arg(args, 0), arg(args, 1)),
  H: (pen, args) => movePen(pen, arg(args, 0), pen.y),
  V: (pen, args) => movePen(pen, pen.x, arg(args, 0)),
  C: cubicTo,
  S: smoothCubicTo,
  A: arcTo,
}

/**
 * 将相对命令参数转换为绝对坐标参数。
 * @param command 大写命令标识
 * @param args 原始相对参数
 * @param pen 当前画笔状态
 */
function absolutize(
  command: Command,
  args: readonly number[],
  pen: Pen,
): number[] {
  return args.map((value, index) => {
    const axis = AXES[command][index]
    if (axis === 'x') return value + pen.x
    if (axis === 'y') return value + pen.y
    return value
  })
}

/**
 * 执行单条路径命令并展开重复参数组。
 * @param letter 命令字母
 * @param args 命令数值参数
 * @param pen 当前画笔状态
 */
function runCommand(letter: string, args: number[], pen: Pen): Point[] {
  const command = letter.toUpperCase()
  if (!isCommand(command)) throw new Error(`不支持的路径命令 ${letter}`)
  if (command === 'Z') return closePath(pen)
  const relative = letter !== command
  const points: Point[] = []
  for (let index = 0; index < args.length; index += ARITY[command]) {
    const group: Drawable = command === 'M' && index > 0 ? 'L' : command
    const chunk = args.slice(index, index + ARITY[command])
    points.push(
      ...DRAW[group](pen, relative ? absolutize(group, chunk, pen) : chunk),
    )
  }
  return points
}

/**
 * 将路径字符串展开为采样点列表。
 * @param d 路径数据字符串
 */
function flatten(d: string): Point[] {
  const pen: Pen = {
    x: 0,
    y: 0,
    subpathX: 0,
    subpathY: 0,
    reflectX: 0,
    reflectY: 0,
  }
  const points: Point[] = []
  for (const [, letter = '', rest = ''] of d.matchAll(TOKEN)) {
    const args = [...rest.matchAll(NUMBER)].map((match) => Number(match[0]))
    points.push(...runCommand(letter, args, pen))
  }
  return points
}

/**
 * 计算路径集合包含描边后的着墨包围盒。
 * @param paths 路径数据字符串集合
 */
function inkBounds(paths: readonly string[]): Bounds {
  const points = paths.flatMap(flatten)
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const half = STROKE_WIDTH / 2
  return {
    minX: Math.min(...xs) - half,
    minY: Math.min(...ys) - half,
    maxX: Math.max(...xs) + half,
    maxY: Math.max(...ys) + half,
  }
}

/**
 * 列出包围盒超出视框的边及超出量。
 * @param box 图形着墨包围盒
 */
function clippedEdges(box: Bounds): string[] {
  const edges: [string, number][] = [
    ['左', -box.minX],
    ['上', -box.minY],
    ['右', box.maxX - VIEW_BOX],
    ['下', box.maxY - VIEW_BOX],
  ]
  return edges
    .filter(([, over]) => over > 0)
    .map(([edge, over]) => `${edge} ${over.toFixed(2)}`)
}

/** 验证全部已注册图标的几何边界落在视框内。 */
describe('图标几何', () => {
  /** 验证每个图标含描边均落在 24×24 视框内。 */
  it('每个图标连描边都落在 24×24 视框内', () => {
    const clipped = Object.entries(ICONS)
      .map(([name, paths]) => ({ name, edges: clippedEdges(inkBounds(paths)) }))
      .filter(({ edges }) => edges.length > 0)
      .map(({ name, edges }) => `${name} 被裁掉：${edges.join('、')}`)
    expect(clipped).toEqual([])
  })

  /** 验证折线边界计算外扩半个描边宽度。 */
  it('量法自检：折线的极值就是它字面的坐标外扩半个线宽', () => {
    expect(inkBounds(['m6 9 6 6 6-6'])).toEqual({
      minX: 5,
      minY: 8,
      maxX: 19,
      maxY: 16,
    })
  })

  /** 验证圆弧边界计算包含弧顶极值。 */
  it('量法自检：圆弧鼓出的部分算得进去，不是只看两端', () => {
    const box = inkBounds(['M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0'])
    expect(box.minY).toBeCloseTo(5, 2)
    expect(box.maxY).toBeCloseTo(19, 2)
  })
})
