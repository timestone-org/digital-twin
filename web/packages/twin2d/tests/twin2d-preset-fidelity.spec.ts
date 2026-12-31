/**
 * @fileoverview 验证预置节点样式、悬停交互、能量悬浮卡、容器与圆柱几何、连线、标注、内置图标及槽位格式化的规格契约。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import {
  TWIN_2D_DEFAULT_CORNER_RADIUS,
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_PATTERN_GAP,
  TWIN_2D_DEFAULT_PATTERN_WIDTH,
  TWIN_2D_DEFAULT_PLACEHOLDER,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MIN_FIT_PADDING,
} from '../src/constants'
import { resolveAccent } from '../src/cssValue'
import { edgePath, roundCorners } from '../src/edgePath'
import { buildEdgeViews } from '../src/edgeView'
import { evalExpr, exprSlotRefs } from '../src/expr'
import { fmtKwh, fmtNumber, fmtTrim, formatSlotValue } from '../src/format'
import { collectTwin2dIssues } from '../src/issues'
import {
  TWIN_2D_ANCHORS,
  TWIN_2D_BADGE_SHAPES,
  TWIN_2D_FIXED_COLOR_SPRITES,
  TWIN_2D_LABEL_POSITIONS,
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_ROUTE_KINDS,
  TWIN_2D_SPRITE_GRADIENT_IDS,
  TWIN_2D_SPRITE_IDS,
  TWIN_2D_STATES,
  TWIN_2D_STATUSES,
  TWIN_2D_TRANSITION_PROPS,
  TWIN_2D_TXT_SRC_KINDS,
} from '../src/kinds'
import { normalizeTwin2dConfig } from '../src/normalize'
import { normalizeEdge } from '../src/normalizeEdges'
import { normalizeMark } from '../src/normalizeMarks'
import { normalizeNode } from '../src/normalizeNodes'
import { normalizePrim } from '../src/normalizePrims'
import { evalCondition } from '../src/variants'
import {
  TWIN_2D_BOX_CONSTANTS,
  injectVars,
  statusColor,
} from '../src/paintCommon'
import { paintText } from '../src/paintText'
import { svgShapeAttrs } from '../src/paintVec'
import { anchor9Css, perimCss } from '../src/placement'
import { TWIN_2D_CIRCUIT_STYLES } from '../src/presets/circuit'
import { TWIN_2D_EDGE_PRESETS } from '../src/presets/edges'
import { TWIN_2D_MISC_STYLES } from '../src/presets/nodesMisc'
import { TWIN_2D_SOURCE_STYLES } from '../src/presets/nodesSource'
import { TWIN_2D_TERMINAL_STYLES } from '../src/presets/nodesTerminal'
import { TWIN_2D_VESSEL_STYLES } from '../src/presets/nodesVessel'
import { TWIN_2D_PALETTE, TWIN_2D_PALETTE_RGB } from '../src/presets/palette'
import {
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  TWIN_2D_SENSOR_PILLS,
  TWIN_2D_SENSOR_PLACEHOLDER,
  TWIN_2D_SENSOR_SLOTS,
  twin2dSensorPill,
} from '../src/presets/sensors'
import {
  TWIN_2D_SOURCE_SUBTYPE_DEFS,
  TWIN_2D_TERMINAL_SUBTYPE_DEFS,
} from '../src/presets/subtypes'
import Twin2dMarkLayer from '../src/render/Twin2dMarkLayer.vue'
import Twin2dMarkShape from '../src/render/Twin2dMarkShape.vue'
import Twin2dStage from '../src/render/Twin2dStage.vue'
import type { Twin2dEdgeState, Twin2dEdgeView } from '../src/edgeView'
import type { Twin2dSlotFormat } from '../src/format'
import type { Twin2dAnchor9, Twin2dValueFormat } from '../src/kinds'
import type { Twin2dVariantCtx } from '../src/variants'
import type {
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dSlot,
  Twin2dVariant,
} from '../src/types'
import type {
  Twin2dBoxPrim,
  Twin2dExpr,
  Twin2dFill,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dRadius,
  Twin2dShadow,
  Twin2dStrokePass,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../src/typesPrim'

enableAutoUnmount(afterEach)

const PKG = join(process.cwd(), 'packages', 'twin2d') // twin2d 包根目录
const SRC = join(PKG, 'src') // twin2d 源码目录
const RENDER = join(SRC, 'render') // twin2d 渲染目录
const SCSS = readFileSync(join(RENDER, 'twin2d.scss'), 'utf8') // twin2d 主样式表文本
const SPRITE_SVG = readFileSync(join(RENDER, 'icons.svg'), 'utf8') // 内置图标雪碧图文本
// 当前契约测试文件源码文本
const SPEC_SELF = readFileSync(
  join(PKG, 'tests', 'twin2d-preset-fidelity.spec.ts'),
  'utf8',
)

// 全部内置非电路节点预置样式列表
const ALL_NODE_STYLES: readonly Twin2dNodeStyle[] = [
  ...TWIN_2D_SOURCE_STYLES,
  ...TWIN_2D_VESSEL_STYLES,
  ...TWIN_2D_TERMINAL_STYLES,
  ...TWIN_2D_MISC_STYLES,
]

const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量引用

/**
 * 构造强调色与透明背景混合的 CSS 颜色表达式。
 * @param percent 强调色占比百分比
 */
function mix(percent: number): string {
  return `color-mix(in srgb, ${ACCENT} ${percent}%, transparent)`
}

/**
 * 按样式标识查找预置节点样式。
 * @param id 节点样式标识
 */
function styleOf(id: string): Twin2dNodeStyle {
  const found = ALL_NODE_STYLES.find((style) => style.id === id)
  if (found === undefined) throw new Error(`没有预置节点样式 ${id}`)
  return found
}

/**
 * 在图元树中递归查找指定标识的图元。
 * @param prims 待搜索的图元列表
 * @param id 目标图元标识
 */
function searchPrims(
  prims: readonly Twin2dPrim[],
  id: string,
): Twin2dPrim | null {
  for (const prim of prims) {
    if (prim.id === id) return prim
    if (prim.kind === 'box') {
      const hit = searchPrims(prim.children, id)
      if (hit !== null) return hit
    }
  }
  return null
}

/**
 * 在指定预置样式中查找必需的图元。
 * @param styleId 节点样式标识
 * @param primId 图元标识
 */
function primOf(styleId: string, primId: string): Twin2dPrim {
  const hit = searchPrims(styleOf(styleId).prims, primId)
  if (hit === null) throw new Error(`样式 ${styleId} 里没有图元 ${primId}`)
  return hit
}

/**
 * 将图元收窄为容器盒图元。
 * @param prim 待收窄的图元
 */
function asBox(prim: Twin2dPrim): Twin2dBoxPrim {
  if (prim.kind !== 'box') throw new Error(`图元 ${prim.id} 不是 box`)
  return prim
}

/**
 * 将图元收窄为文本图元。
 * @param prim 待收窄的图元
 */
function asTxt(prim: Twin2dPrim): Twin2dTxtPrim {
  if (prim.kind !== 'txt') throw new Error(`图元 ${prim.id} 不是 txt`)
  return prim
}

/**
 * 将图元收窄为图标图元。
 * @param prim 待收窄的图元
 */
function asIco(prim: Twin2dPrim): Twin2dIcoPrim {
  if (prim.kind !== 'ico') throw new Error(`图元 ${prim.id} 不是 ico`)
  return prim
}

/**
 * 将图元收窄为矢量图元。
 * @param prim 待收窄的图元
 */
function asVec(prim: Twin2dPrim): Twin2dVecPrim {
  if (prim.kind !== 'vec') throw new Error(`图元 ${prim.id} 不是 vec`)
  return prim
}

/**
 * 获取指定样式中的容器盒图元。
 * @param styleId 节点样式标识
 * @param primId 图元标识
 */
function boxOf(styleId: string, primId: string): Twin2dBoxPrim {
  return asBox(primOf(styleId, primId))
}

/**
 * 获取指定样式中的文本图元。
 * @param styleId 节点样式标识
 * @param primId 图元标识
 */
function txtOf(styleId: string, primId: string): Twin2dTxtPrim {
  return asTxt(primOf(styleId, primId))
}

/**
 * 获取指定样式中的矢量图元。
 * @param styleId 节点样式标识
 * @param primId 图元标识
 */
function vecOf(styleId: string, primId: string): Twin2dVecPrim {
  return asVec(primOf(styleId, primId))
}

/**
 * 查找指定样式中的变体定义。
 * @param styleId 节点样式标识
 * @param variantId 变体标识
 */
function variantOf(styleId: string, variantId: string): Twin2dVariant {
  const found = styleOf(styleId).variants.find((one) => one.id === variantId)
  if (found === undefined)
    throw new Error(`样式 ${styleId} 没有变体 ${variantId}`)
  return found
}

/**
 * 查找指定变体作用于目标图元的补丁定义。
 * @param styleId 节点样式标识
 * @param variantId 变体标识
 * @param primId 目标图元标识
 */
function patchOf(
  styleId: string,
  variantId: string,
  primId: string,
): Twin2dPrimPatch {
  const patch = variantOf(styleId, variantId).patch[primId]
  if (patch === undefined) throw new Error(`变体 ${variantId} 没有补 ${primId}`)
  return patch
}

/**
 * 按索引获取填充层定义。
 * @param fills 填充层列表
 * @param index 目标索引
 */
function fillAt(fills: readonly Twin2dFill[], index: number): Twin2dFill {
  const fill = fills[index]
  if (fill === undefined) throw new Error(`没有第 ${index} 层填充`)
  return fill
}

/**
 * 按索引获取阴影定义。
 * @param shadows 阴影列表
 * @param index 目标索引
 */
function shadowAt(
  shadows: readonly Twin2dShadow[],
  index: number,
): Twin2dShadow {
  const shadow = shadows[index]
  if (shadow === undefined) throw new Error(`没有第 ${index} 条阴影`)
  return shadow
}

/**
 * 按索引获取描边通道定义。
 * @param strokes 描边通道列表
 * @param index 目标索引
 */
function strokeAt(
  strokes: readonly Twin2dStrokePass[],
  index: number,
): Twin2dStrokePass {
  const pass = strokes[index]
  if (pass === undefined) throw new Error(`没有第 ${index} 遍描边`)
  return pass
}

/**
 * 将阴影对象转换为便于断言比较的六元组。
 * @param shadow 阴影定义对象
 */
function shadowTuple(
  shadow: Twin2dShadow,
): [boolean, number, number, number, number, string] {
  return [
    shadow.inset,
    shadow.x,
    shadow.y,
    shadow.blur,
    shadow.spread,
    shadow.color,
  ]
}

/** 文件名与源码正文的二元组。 */
type SourceFile = readonly [string, string]

/**
 * 读取指定目录下符合筛选条件的文件名与内容列表。
 * @param dir 目标目录路径
 * @param keep 文件名筛选函数
 */
function filesIn(dir: string, keep: (name: string) => boolean): SourceFile[] {
  const out: SourceFile[] = []
  for (const name of readdirSync(dir)) {
    if (!keep(name)) continue
    out.push([name, readFileSync(join(dir, name), 'utf8')])
  }
  return out
}

/**
 * 判断文件名是否为 TypeScript 源文件。
 * @param name 文件名
 */
function isTsFile(name: string): boolean {
  return name.endsWith('.ts')
}

/** 读取预置数据目录下的全部 TypeScript 文件内容。 */
function presetSources(): SourceFile[] {
  return filesIn(join(SRC, 'presets'), isTsFile)
}

/** 读取渲染组件与绘制模块的全部源码文件。 */
function renderAndPaintSources(): SourceFile[] {
  return [
    ...filesIn(RENDER, (name) => name.endsWith('.vue')),
    ...filesIn(SRC, (name) => name.startsWith('paint') && isTsFile(name)),
  ]
}

/** 读取 twin2d 包内全部源码与预置数据文件。 */
function allSources(): SourceFile[] {
  return [
    ...filesIn(SRC, isTsFile),
    ...filesIn(RENDER, (name) => name.endsWith('.vue')),
    ...presetSources(),
  ]
}

/**
 * 归一化原始节点对象并确保结果非空。
 * @param raw 原始节点配置
 */
function nodeOf(raw: Record<string, unknown>): Twin2dNode {
  const node = normalizeNode(raw)
  if (node === null) throw new Error('节点归一化失败')
  return node
}

/**
 * 归一化原始连线对象并确保结果非空。
 * @param raw 原始连线配置
 * @param ids 合法节点标识集合
 */
function edgeOf(
  raw: Record<string, unknown>,
  ids: ReadonlySet<string>,
): Twin2dEdge {
  const edge = normalizeEdge(raw, ids)
  if (edge === null) throw new Error('连线归一化失败')
  return edge
}

/**
 * 按名称查找九宫格锚点字面量。
 * @param name 锚点名称
 */
function anchorOf(name: string): Twin2dAnchor9 {
  const found = TWIN_2D_ANCHORS.find((one) => one === name)
  if (found === undefined) throw new Error(`没有锚点 ${name}`)
  return found
}

/**
 * 查找指定样式中的槽位定义。
 * @param styleId 节点样式标识
 * @param key 槽位键名
 */
function slotOf(styleId: string, key: string): Twin2dSlot {
  const slot = styleOf(styleId).slots.find((one) => one.key === key)
  if (slot === undefined) throw new Error(`样式 ${styleId} 没有槽位 ${key}`)
  return slot
}

/**
 * 获取指定派生槽位的表达式定义。
 * @param styleId 节点样式标识
 * @param key 槽位键名
 */
function exprOf(styleId: string, key: string): Twin2dExpr {
  const expr = slotOf(styleId, key).expr
  if (expr === null) throw new Error(`槽位 ${key} 不是派生槽`)
  return expr
}

/**
 * 构建样式槽位键名到槽位定义的映射表。
 * @param styleId 节点样式标识
 */
function formatsOf(styleId: string): Map<string, Twin2dSlot> {
  return new Map(styleOf(styleId).slots.map((slot) => [slot.key, slot]))
}

const BADGE_VAR = 'var(--t2-badge)' // 角标底色 CSS 变量引用

// 外置显示名在顶部位置的默认定位配置
const NAME_AT_TOP = {
  kind: 'abs',
  left: '50%',
  right: null,
  top: 0,
  bottom: null,
  tx: '-50%',
  ty: 'calc(-100% - 4px)',
}

/**
 * 构造仅设置标签位置字段的变体求值上下文。
 * @param pos 标签位置取值
 */
function labelPosCtx(pos: string): Twin2dVariantCtx {
  return {
    states: new Set(),
    status: null,
    tags: new Map(),
    slots: new Map(),
    fields: new Map([['labelPos', pos]]),
  }
}

/**
 * 判断指定标签图元在给定标签位置下是否可见。
 * @param primId 标签图元标识
 * @param pos 标签位置取值
 */
function labelShownAt(primId: string, pos: string): boolean {
  const prim = searchPrims(styleOf(SOURCE).prims, primId)
  if (prim === null || prim.when === null) throw new Error(`${primId} 没有条件`)
  return evalCondition(prim.when, labelPosCtx(pos))
}

/**
 * 获取指定标签位置变体作用于外置标签的补丁定义。
 * @param pos 标签位置取值
 */
function labelPatchAt(pos: string): Twin2dPrimPatch {
  return patchOf(SOURCE, `label-${pos}`, 'label-outer')
}

/**
 * 构造用于数值格式化测试的槽位口径对象。
 * @param format 格式化档位
 * @param precision 小数精度
 * @param unit 显示单位
 */
function fmtSlot(
  format: Twin2dValueFormat,
  precision: number | null,
  unit: string,
): Twin2dSlotFormat {
  return {
    format,
    precision,
    unit,
    enumMap: {},
    placeholder: TWIN_2D_DEFAULT_PLACEHOLDER,
  }
}

/**
 * 查找预置传感器槽位定义。
 * @param key 传感器槽位键名
 */
function sensorSlotOf(key: string): Twin2dSlot {
  const slot = TWIN_2D_SENSOR_SLOTS.find((one) => one.key === key)
  if (slot === undefined) throw new Error(`没有传感器槽位 ${key}`)
  return slot
}

/**
 * 判断派生槽位表达式是否引用了指定槽位键。
 * @param slot 槽位定义
 * @param key 待检测的槽位键名
 */
function exprMentions(slot: Twin2dSlot, key: string): boolean {
  return slot.expr === null ? false : exprSlotRefs(slot.expr).includes(key)
}

/**
 * 按标识查找预置连线样式。
 * @param id 连线样式标识
 */
function edgeStyleOf(id: string): Twin2dEdgeStyle {
  const found = TWIN_2D_EDGE_PRESETS.find((style) => style.id === id)
  if (found === undefined) throw new Error(`没有预置连线样式 ${id}`)
  return found
}

/**
 * 获取指定预置连线样式的最顶层描边通道。
 * @param presetIndex 预置连线索引
 */
function lastStroke(presetIndex: number): Twin2dStrokePass {
  const style = TWIN_2D_EDGE_PRESETS[presetIndex]
  if (style === undefined) throw new Error(`没有第 ${presetIndex} 份预置连线`)
  return strokeAt(style.strokes, style.strokes.length - 1)
}

/**
 * 构造单条水流连线的视图求值结果。
 * @param animate 是否开启流动动画总开关
 * @param speed 全局流动速度倍率
 * @param states 连线运行状态映射表
 */
function edgeViews(
  animate: boolean,
  speed: number,
  states: Readonly<Record<string, Twin2dEdgeState>> = {},
): Twin2dEdgeView[] {
  const ids = new Set(['a', 'b'])
  return buildEdgeViews({
    edges: [
      edgeOf(
        {
          id: 'e1',
          styleId: 'water',
          from: { nodeId: 'a' },
          to: { nodeId: 'b' },
        },
        ids,
      ),
    ],
    edgeStyles: TWIN_2D_EDGE_PRESETS,
    nodes: [
      nodeOf({ id: 'a', styleId: 'water-tank', x: 0, y: 0, w: 100, h: 60 }),
      nodeOf({ id: 'b', styleId: 'water-tank', x: 300, y: 0, w: 100, h: 60 }),
    ],
    nodeStyles: TWIN_2D_VESSEL_STYLES,
    states,
    flow: { animate, speed },
  })
}

// 舞台挂载测试共用的最小节点样式
const STAGE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  defaultStatus: 'online',
  prims: [{ id: 'frame', kind: 'box' }],
}

/** 挂载测试舞台时可覆盖的配置字段。 */
interface StageOverrides {
  canvas?: Record<string, unknown>
  nodes?: readonly unknown[]
  marks?: readonly unknown[]
}

/**
 * 挂载标注图形组件并返回标签文本坐标属性数组。
 * @param raw 原始标注配置
 */
function labelOf(raw: Record<string, unknown>): (string | undefined)[] {
  const mark = normalizeMark(raw)
  if (mark === null) throw new Error('标注造不出来')
  const wrapper = mount(Twin2dMarkShape, { props: { mark } })
  const label = wrapper.get('[data-test="mark-label"]')
  const at = [label.attributes('x'), label.attributes('y')]
  wrapper.unmount()
  return at
}

/**
 * 挂载测试舞台组件实例。
 * @param over 需要覆盖的画布、节点或标注配置
 * @param box 舞台容器尺寸
 */
function mountStage(over: StageOverrides, box: { w: number; h: number }) {
  const doc = normalizeTwin2dConfig({
    canvas: { width: 400, height: 200, ...over.canvas },
    styles: [STAGE_STYLE],
    edgeStyles: [],
    nodes: over.nodes ?? [
      { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
    ],
    edges: [],
    marks: over.marks ?? [],
  })
  return mount(Twin2dStage, {
    props: {
      canvas: doc.canvas,
      nodes: doc.nodes,
      edges: doc.edges,
      marks: doc.marks,
      nodeStyles: doc.styles,
      edgeStyles: doc.edgeStyles,
      containerSize: box,
    },
  })
}

/**
 * 读取已挂载舞台视口元素的内联样式字符串。
 * @param wrapper 已挂载的舞台组件包装器
 */
function viewportStyleOf(wrapper: ReturnType<typeof mountStage>): string {
  return wrapper.get('.t2-stage__viewport').attributes('style') ?? ''
}

/** 雪碧图单个 symbol 的统计摘要。 */
interface SpriteSymbol {
  viewBox: string
  /** 去重升序排列的硬编码色值列表。 */
  colors: string[]
  currentColor: number
  gradients: string[]
  stops: string[]
}

const SYMBOL_RE = /<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g // 匹配雪碧图 symbol 元素的正则
const HEX_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_-])/g // 匹配硬编码十六进制色值的正则
const GRADIENT_RE = /<(?:linear|radial)Gradient\b[^>]*\bid="([^"]+)"/g // 匹配渐变定义标识的正则
const STOP_RE = /<stop\b[^>]*\bstop-color="([^"]+)"/g // 匹配渐变色标颜色的正则

/**
 * 提取雪碧图中指定图标 symbol 的属性串与主体内容。
 * @param id 图标 symbol 标识
 */
function symbolBody(id: string): SourceFile {
  for (const match of SPRITE_SVG.matchAll(SYMBOL_RE)) {
    const attrs = match[1] ?? ''
    if (attrs.includes(`id="${id}"`)) return [attrs, match[2] ?? '']
  }
  throw new Error(`icons.svg 里没有 ${id}`)
}

/**
 * 解析雪碧图中指定图标 symbol 的结构摘要。
 * @param id 图标 symbol 标识
 */
function symbolOf(id: string): SpriteSymbol {
  const [attrs, body] = symbolBody(id)
  const hexes = (body.match(HEX_RE) ?? []).map((hex) => hex.toUpperCase())
  return {
    viewBox: /viewBox="([^"]+)"/.exec(attrs)?.[1] ?? '',
    colors: [...new Set(hexes)].sort(),
    currentColor: (body.match(/currentColor/g) ?? []).length,
    gradients: [...body.matchAll(GRADIENT_RE)].map((one) => one[1] ?? ''),
    stops: [...body.matchAll(STOP_RE)].map((one) =>
      (one[1] ?? '').toUpperCase(),
    ),
  }
}

/**
 * 判断指定图标标识是否属于固定色图标集合。
 * @param id 图标 symbol 标识
 */
function isFixedColor(id: string): boolean {
  return TWIN_2D_FIXED_COLOR_SPRITES.some((one) => one === id)
}

/**
 * 查找指定源子类对应的图标标识。
 * @param id 源子类标识
 */
function subtypeSprite(id: string): string {
  const def = TWIN_2D_SOURCE_SUBTYPE_DEFS.find((one) => one.id === id)
  if (def === undefined) throw new Error(`没有源子类 ${id}`)
  return def.sprite
}

/**
 * 查找指定末端子类对应的图标标识。
 * @param id 末端子类标识
 */
function terminalSprite(id: string): string {
  const def = TWIN_2D_TERMINAL_SUBTYPE_DEFS.find((one) => one.id === id)
  if (def === undefined) throw new Error(`没有末端子类 ${id}`)
  return def.sprite
}

/** 收集内置预置库中的全部标识列表。 */
function presetIds(): string[] {
  return [
    ...ALL_NODE_STYLES.map((style) => style.id),
    ...TWIN_2D_CIRCUIT_STYLES.map((style) => style.id),
    ...TWIN_2D_EDGE_PRESETS.map((style) => style.id),
    ...TWIN_2D_SENSOR_DEFS.map((def) => def.id),
    ...TWIN_2D_SOURCE_SUBTYPE_DEFS.map((def) => def.id),
    ...TWIN_2D_TERMINAL_SUBTYPE_DEFS.map((def) => def.id),
  ]
}

// 图元与渲染枚举使用的闭合词汇集合
const KIND_WORDS: ReadonlySet<string> = new Set([
  ...TWIN_2D_TXT_SRC_KINDS,
  ...TWIN_2D_PRIM_KINDS,
  ...TWIN_2D_ICO_SRC_KINDS,
  ...TWIN_2D_STATES,
  ...TWIN_2D_STATUSES,
  ...TWIN_2D_ROUTE_KINDS,
])

const SOURCE = 'waste-heat-source' // 代表性源类节点样式标识
const TERMINAL = 'bath-terminal' // 代表性末端类节点样式标识

/** 验证 box 形态节点的容器布局、图标底板、标题与主读数规格。 */
describe('§7.1 shape=box（7 件）', () => {
  /** 验证 box 外框的布局、描边、圆角、渐变填充与阴影规格。 */
  it('§7-1 .tnv-box 容器：row/gap 8/pad 6 10、1.5px accent 描边、radius-md、150° 渐变、内 14px 12% + 外 8px 22%', () => {
    const frame = boxOf(SOURCE, 'frame')

    expect(frame.layout).toEqual({
      flow: 'row',
      gap: 8,
      align: 'center',
      justify: 'start',
      wrap: false,
      pad: [6, 10, 6, 10],
    })
    expect(frame.border.width).toBe(1.5)
    expect(frame.border.color).toBe(ACCENT)
    expect(frame.radius).toBe(8)
    const base = fillAt(frame.fills, 0)
    expect(base.kind === 'linear' ? base.angle : null).toBe(150)
    expect(
      base.kind === 'linear' ? base.stops.map((s) => s.color) : [],
    ).toEqual(['var(--t2-fill-a)', 'var(--t2-fill-b)'])
    expect(shadowTuple(shadowAt(frame.shadows, 0))).toEqual([
      true,
      0,
      0,
      14,
      0,
      mix(12),
    ])
    expect(shadowTuple(shadowAt(frame.shadows, 1))).toEqual([
      false,
      0,
      0,
      8,
      0,
      mix(22),
    ])
  })

  /** 验证图标底板的尺寸、圆角、底色、边框与内部图标尺寸。 */
  it('§7-2 .tnv-box__icon 图标底板：34×34、radius-sm、底色照抄写死的 rgba(--accent-primary-rgb, .06)、border 1px accent40%、内 svg 26×26', () => {
    const plate = boxOf(SOURCE, 'icon')
    const glyph = asIco(primOf(SOURCE, 'glyph'))

    expect(plate.size).toEqual({ w: 34, h: 34 })
    expect(plate.layout.flow).toBe('none')
    expect(plate.radius).toBe(4)
    const fill = fillAt(plate.fills, 0)
    expect(fill.kind === 'solid' ? fill.color : '').toBe(
      'rgba(var(--accent-primary-rgb), 0.06)',
    )
    expect(plate.border.width).toBe(1)
    expect(plate.border.color).toBe(mix(40))
    expect(glyph.size).toEqual({ w: 26, h: 26 })
  })

  /** 验证主体容器的纵向布局、间距与最小宽度常量。 */
  it('§7-3 .tnv-box__body：col/gap 2，min-width:0 由 box 恒定输出', () => {
    const body = boxOf(SOURCE, 'body')

    expect(body.layout.flow).toBe('col')
    expect(body.layout.gap).toBe(2)
    expect(TWIN_2D_BOX_CONSTANTS['min-width']).toBe('0')
  })

  /** 验证标题图元的文本来源、字体与省略属性。 */
  it('§7-4 .tnv-box__title：18px/600/--text-primary、nowrap + 省略号、完整文本挂 title', () => {
    const title = txtOf(SOURCE, 'label-natural')

    expect(title.src).toEqual({ kind: 'label' })
    expect(title.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect([title.nowrap, title.ellipsis, title.titleAttr]).toEqual([
      true,
      true,
      true,
    ])
  })

  /** 验证读数行容器的横向基线对齐与间距。 */
  it('§7-5 .tnv-box__readings：row / 基线对齐 / gap 8', () => {
    const readings = boxOf(TERMINAL, 'readings')

    expect(readings.layout.flow).toBe('row')
    expect(readings.layout.align).toBe('baseline')
    expect(readings.layout.gap).toBe(8)
  })

  /** 验证主读数文本的字体、字距、颜色与发光阴影。 */
  it('§7-6 .tnv-val 主读数：--font-digit / 32px / ls .5 / accent / 字晕 3px 70%', () => {
    const value = txtOf(TERMINAL, 'value')

    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 32,
      letterSpacing: 0.5,
      color: ACCENT,
    })
    expect(shadowTuple(shadowAt(value.shadows, 0))).toEqual([
      false,
      0,
      0,
      3,
      0,
      mix(70),
    ])
  })

  /** 验证能量型读数区的排版、字号与显示条件。 */
  it('§7-7 tnv--energy 三件套：space-between / gap 10 / 大字降到 28px，显示条件是三个能量槽任一有值', () => {
    const readings = boxOf(SOURCE, 'readings')
    const value = txtOf(SOURCE, 'output-value')

    expect(readings.layout.justify).toBe('between')
    expect(readings.layout.gap).toBe(10)
    expect(value.font.size).toBe(28)
    expect(readings.when).toEqual({
      kind: 'has',
      slots: ['input_kwh', 'output_kwh', 'efficiency_pct'],
      mode: 'any',
    })
  })
})

/** 验证悬停样式变化、过渡属性、指针穿透与动效减弱规则。 */
describe('§7.2 悬停、过渡与合成层（10 件）', () => {
  /** 验证各预置图元的过渡时长、缓动函数与支持的过渡属性表。 */
  it('§7-8 七处 0.18s ease：六处落在预置图元上、逐处 180ms + ease，过渡属性表闭合六档且没有 stroke 那两项', () => {
    const carriers = [
      boxOf(SOURCE, 'frame').transition,
      boxOf(SOURCE, 'icon').transition,
      boxOf(SOURCE, 'energy-pct').transition,
      boxOf(SOURCE, 'energy-tip').transition,
      boxOf('water-tank', 'frame').transition,
      boxOf('heat-exchanger', 'frame').transition,
    ]

    for (const transition of carriers) {
      expect(transition?.durationMs).toBe(180)
      expect(transition?.easing).toBe('ease')
    }
    expect(boxOf(SOURCE, 'energy-tip').transition?.props).toEqual([
      'opacity',
      'transform',
    ])
    expect([...TWIN_2D_TRANSITION_PROPS]).toEqual([
      'transform',
      'opacity',
      'background',
      'border-color',
      'box-shadow',
      'filter',
    ])
  })

  /** 验证 box 形态悬停态的抬升、缩放、描边、叠加径向填充与阴影。 */
  it('§7-9 hover box：抬 3px + 放大 1.025、描边掺 text-primary 86%、**追加**一层左上径向、三重阴影 18px 18% / 0 8px 18px .24 / 18px 42%', () => {
    const variant = variantOf(SOURCE, 'hover')
    const frame = patchOf(SOURCE, 'hover', 'frame')

    expect(variant.when).toEqual({ kind: 'state', state: 'hover' })
    expect(variant.rootPatch.lift).toBe(3)
    expect(variant.rootPatch.scale).toBe(1.025)
    expect(frame.border?.color).toBe(
      `color-mix(in srgb, ${ACCENT} 86%, var(--text-primary))`,
    )
    expect(frame.fills?.length).toBe(2)
    const halo = fillAt(frame.fills ?? [], 1)
    expect(halo.kind === 'radial' ? [halo.cx, halo.cy] : []).toEqual([0.25, 0])
    expect(halo.kind === 'radial' ? halo.stops.map((s) => s.at) : []).toEqual([
      0, 0.54,
    ])
    expect((frame.shadows ?? []).map(shadowTuple)).toEqual([
      [true, 0, 0, 18, 0, mix(18)],
      [false, 0, 8, 18, 0, 'rgba(0, 0, 0, 0.24)'],
      [false, 0, 0, 18, 0, mix(42)],
    ])
  })

  /** 验证图标底板悬停态的缩放、边框色、底色与发光阴影。 */
  it('§7-10 hover 图标底板：scale 1.08 / border 62% / 底色 accent16% / 发光 12px 34%', () => {
    const icon = patchOf(SOURCE, 'hover', 'icon')

    expect(icon.scale).toBe(1.08)
    expect(icon.border?.color).toBe(mix(62))
    const fill = fillAt(icon.fills ?? [], 0)
    expect(fill.kind === 'solid' ? fill.color : '').toBe(mix(16))
    expect(shadowTuple(shadowAt(icon.shadows ?? [], 0))).toEqual([
      false,
      0,
      0,
      12,
      0,
      mix(34),
    ])
  })

  /** 验证罐体形态悬停态的缩放与阴影规格。 */
  it('§7-11 hover tank：scale 1.02（≠ box 的 1.025）/ 内 20px 18% / 落影 .22（≠ box 的 .24）/ 外 18px 40%（≠ box 的 42%）', () => {
    const variant = variantOf('water-tank', 'hover')
    const frame = patchOf('water-tank', 'hover', 'frame')

    expect(variant.rootPatch.lift).toBe(3)
    expect(variant.rootPatch.scale).toBe(1.02)
    expect((frame.shadows ?? []).map(shadowTuple)).toEqual([
      [true, 0, 0, 20, 0, mix(18)],
      [false, 0, 8, 18, 0, 'rgba(0, 0, 0, 0.22)'],
      [false, 0, 0, 18, 0, mix(40)],
    ])
  })

  /** 验证方形形态悬停态的缩放、抬升与阴影规格。 */
  it('§7-12 hover square 的可见面：scale 1.04 + 抬 3px（参考项目这一件同样 translateY(-3px)）/ 内 18px 18% / .22 / 18px 42%', () => {
    const variant = variantOf('heat-exchanger', 'hover')
    const tile = patchOf('heat-exchanger', 'hover', 'frame')

    expect(variant.rootPatch.scale).toBe(1.04)
    expect(variant.rootPatch.lift).toBe(3)
    expect((tile.shadows ?? []).map(shadowTuple)).toEqual([
      [true, 0, 0, 18, 0, mix(18)],
      [false, 0, 8, 18, 0, 'rgba(0, 0, 0, 0.22)'],
      [false, 0, 0, 18, 0, mix(42)],
    ])
  })

  /** 验证圆柱形态悬停态的描边宽度、颜色与外发光阴影。 */
  it('§7-13 hover cyl 体身：描边转 accent、线宽 1.8、外加 8px 64% 的光', () => {
    const outline = patchOf('manifold', 'hover', 'frame')
    const pass = strokeAt(outline.strokes ?? [], 0)

    expect(pass.width).toBe(1.8)
    expect(pass.color).toBe(ACCENT)
    expect(
      shadowTuple(
        shadowAt(variantOf('manifold', 'hover').rootPatch.shadows ?? [], 0),
      ),
    ).toEqual([false, 0, 0, 8, 0, mix(64)])
  })

  /** 验证各类节点形态悬停态统一抬升层级至 30。 */
  it('§7-14 hover 抬 z 到 30：不抬的话能量悬浮卡被右邻节点整块盖住', () => {
    const lifted = [
      'waste-heat-source',
      'water-tank',
      'manifold',
      TERMINAL,
      'heat-exchanger',
    ]

    for (const id of lifted) {
      expect(variantOf(id, 'hover').rootPatch.z).toBe(30)
    }
  })

  /** 验证五类覆盖图元均禁用指针事件接收。 */
  it('§7-15 五处 pointer-events:none：悬浮卡 / 圆柱文字层 / 管接头 / 外置显示名 / 传感器药丸', () => {
    expect(boxOf(SOURCE, 'energy-tip').pointerEvents).toBe('none')
    expect(boxOf('manifold', 'body').pointerEvents).toBe('none')
    expect(boxOf('water-tank', 'stubs').pointerEvents).toBe('none')
    for (const style of ALL_NODE_STYLES) {
      const outer = searchPrims(style.prims, 'label-outer')
      expect([style.id, outer?.pointerEvents]).toEqual([style.id, 'none'])
    }
    const pill = TWIN_2D_SENSOR_PILLS[0]
    expect(pill?.pointerEvents).toBe('none')
    expect(
      pill?.children.every((child) => child.pointerEvents === 'none'),
    ).toBe(true)
  })

  /** 验证节点合成层提示与舞台容器 containment 规则。 */
  it('§7-16 will-change: transform 逐节点一层 + 舞台 contain: layout style', () => {
    expect(/\.t2-node\s*\{[^}]*will-change:\s*transform/.test(SCSS)).toBe(true)
    expect(/\.t2-stage\s*\{[^}]*contain:\s*layout style/.test(SCSS)).toBe(true)
    expect(SCSS.includes('contain: layout style paint')).toBe(false)
  })

  /** 验证减弱动效媒体查询关闭关键帧动画并保留过渡效果。 */
  it('§7-17 一段 prefers-reduced-motion 关掉四个 keyframes，**不关** transition', () => {
    const blocks = SCSS.split('@media (prefers-reduced-motion: reduce)')
    const guard = blocks[1] ?? ''

    expect(blocks.length).toBe(2)
    for (const cls of [
      't2-anim-pulse',
      't2-anim-blink',
      't2-anim-breathe',
      't2-anim-dash',
    ]) {
      expect(guard.includes(cls)).toBe(true)
    }
    expect(guard.includes('animation: none')).toBe(true)
    expect(guard.includes('transition')).toBe(false)
  })
})

/** 验证能量悬浮卡的结构、排版、箭头与状态档位规格。 */
describe('§7.3 能量悬浮卡（7 件）', () => {
  /** 验证能量主读数行的对齐方式与辅助文本字面量样式。 */
  it('§7-18 energy-main 三件：inline 基线对齐 gap 4，「输出」「kWh」两个字面量 12px --text-secondary', () => {
    const main = boxOf(SOURCE, 'energy-main')
    const label = txtOf(SOURCE, 'energy-label')
    const unit = txtOf(SOURCE, 'energy-unit')

    expect([main.layout.flow, main.layout.align, main.layout.gap]).toEqual([
      'row',
      'baseline',
      4,
    ])
    expect(label.src).toEqual({ kind: 'lit', text: '输出' })
    expect(unit.src).toEqual({ kind: 'lit', text: 'kWh' })
    expect(label.font).toEqual({
      size: 12,
      letterSpacing: 0,
      color: 'var(--text-secondary)',
    })
    expect(unit.font).toEqual(label.font)
  })

  /** 验证能效胶囊的边距、边框、圆角、背景、阴影与过渡属性。 */
  it('§7-19 energy-pct 能效胶囊：pad 1 6 / border 1px 52% / pill / digit 20px / ls .4 / 底 14% / 发光 8px 26% / 过渡四属性', () => {
    const pill = boxOf(SOURCE, 'energy-pct')
    const value = txtOf(SOURCE, 'efficiency-value')

    expect(pill.layout.pad).toEqual([1, 6, 1, 6])
    expect([pill.border.width, pill.border.color]).toEqual([1, mix(52)])
    expect(pill.radius).toBe('pill')
    const fill = fillAt(pill.fills, 0)
    expect(fill.kind === 'solid' ? fill.color : '').toBe(mix(14))
    expect(shadowTuple(shadowAt(pill.shadows, 0))).toEqual([
      false,
      0,
      0,
      8,
      0,
      mix(26),
    ])
    expect(pill.transition?.props).toEqual([
      'border-color',
      'background',
      'box-shadow',
      'transform',
    ])
    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 20,
      letterSpacing: 0.4,
      color: ACCENT,
    })
  })

  /** 验证悬浮卡主体的定位、层级、尺寸、毛玻璃背景与初始缩放。 */
  it('§7-20 energy-tip 卡体：abs 50%/-10、z 10、min-width 188、pad 8 10、border 1px 62%、radius-sm、底走 --surface-overlay、blur 8、opacity 0 + scale .96、基点 50% 100%', () => {
    const tip = boxOf(SOURCE, 'energy-tip')

    expect(tip.at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: -10,
      bottom: null,
      tx: '-50%',
      ty: 'calc(-100% - 4px)',
    })
    expect([tip.minWidth, tip.z, tip.opacity, tip.scale]).toEqual([
      188, 10, 0, 0.96,
    ])
    expect(tip.transformOrigin).toBe('50% 100%')
    expect(tip.layout.pad).toEqual([8, 10, 8, 10])
    expect([tip.border.width, tip.border.color]).toEqual([1, mix(62)])
    expect(tip.radius).toBe(4)
    expect(tip.backdropBlur).toBe(8)
    const base = fillAt(tip.fills, 0)
    expect(base.kind === 'solid' ? base.color : '').toBe(
      'var(--surface-overlay)',
    )
  })

  /** 验证悬浮卡小箭头的尺寸、旋转角、折线形状与描边色。 */
  it('§7-21 tip 小箭头：8×8 转 45°，只描右下两条边（开口折线，斜边不描）', () => {
    const arrow = vecOf(SOURCE, 'tip-arrow')

    expect(arrow.size).toEqual({ w: 8, h: 8 })
    expect(arrow.rotate).toBe(45)
    expect(arrow.shape).toEqual({
      kind: 'poly',
      points: [
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      closed: false,
    })
    expect(arrow.fill).toEqual({
      kind: 'color',
      color: 'var(--surface-overlay)',
    })
    expect(strokeAt(arrow.strokes, 0).color).toBe(mix(48))
  })

  /** 验证交互状态枚举包含翻转态档位。 */
  it('§7-22 tip 翻转档：交互态里留着 flipped 这一档（运行时按同一条 y < 120 判定并注入）', () => {
    expect([...TWIN_2D_STATES]).toEqual([
      'hover',
      'selected',
      'alarm',
      'active',
      'flipped',
    ])
  })

  /** 验证悬浮卡标题、明细行对齐与读数字体阴影规格。 */
  it('§7-23 tip 抬头 max-width 220 + 三行 space-between gap 14 + 右侧读数 digit 15px 字晕 6px 38%', () => {
    const title = txtOf(SOURCE, 'tip-title')
    const row = boxOf(SOURCE, 'tip-row-input')
    const value = txtOf(SOURCE, 'tip-input-value')

    expect(title.maxWidth).toBe(220)
    expect(title.font).toEqual({
      size: 12,
      weight: 600,
      color: 'var(--text-title)',
    })
    expect([row.layout.justify, row.layout.align, row.layout.gap]).toEqual([
      'between',
      'baseline',
      14,
    ])
    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 15,
      weight: 400,
      color: ACCENT,
    })
    expect(shadowTuple(shadowAt(value.shadows, 0))).toEqual([
      false,
      0,
      0,
      6,
      0,
      mix(38),
    ])
    expect(boxOf(SOURCE, 'tip-rows').children.length).toBe(3)
  })

  /** 验证能量型节点外框光标样式为 help。 */
  it('§7-24 悬浮卡整体 cursor: help', () => {
    expect(boxOf(SOURCE, 'frame').cursor).toBe('help')
  })
})

/** 验证罐体形态节点的胶囊外壳、图标、主体、读数与管接头规格。 */
describe('§7.4 shape=tank（6 件）', () => {
  /** 验证罐体外框的胶囊圆角、内边距、渐变方向与阴影规格。 */
  it('§7-25 .tnv-tank 胶囊：pill 圆角 / pad 4 14 / **180°** 渐变（≠ box 的 150°）/ 内 16px 12% + 外 9px 26%', () => {
    const frame = boxOf('water-tank', 'frame')

    expect(frame.radius).toBe('pill')
    expect(frame.layout.pad).toEqual([4, 14, 4, 14])
    const base = fillAt(frame.fills, 0)
    expect(base.kind === 'linear' ? base.angle : null).toBe(180)
    expect(frame.shadows.map(shadowTuple)).toEqual([
      [true, 0, 0, 16, 0, mix(12)],
      [false, 0, 0, 9, 0, mix(26)],
    ])
  })

  /** 验证罐体图标尺寸为 30x30。 */
  it('§7-26 .tnv-tank__icon 30×30（比 box 一形的 26 大）', () => {
    expect(asIco(primOf('water-tank', 'icon')).size).toEqual({ w: 30, h: 30 })
  })

  /** 验证罐体主体容器的纵向居中布局与读数文本居中对齐。 */
  it('§7-27 .tnv-tank__body：col / 两轴居中 / gap 2 / 文字居中', () => {
    const body = boxOf('water-tank', 'body')

    expect([
      body.layout.flow,
      body.layout.align,
      body.layout.justify,
      body.layout.gap,
    ]).toEqual(['col', 'center', 'center', 2])
    expect(txtOf('water-tank', 'reading').align).toBe('center')
  })

  /** 验证罐体标题最大宽度、字体与单行省略配置。 */
  it('§7-28 .tnv-tank__title：18/600 省略号 max-width 100%', () => {
    const title = txtOf('water-tank', 'label-natural')

    expect(title.maxWidth).toBe('100%')
    expect(title.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect([title.nowrap, title.ellipsis]).toEqual([true, true])
  })

  /** 验证罐体读数字体、阴影与派生槽位绑定。 */
  it('§7-29 .tnv-tank__reading：digit 30px / ls .5 / accent / 字晕 3px 70%，内容取「温度 · 液位」派生槽', () => {
    const reading = txtOf('water-tank', 'reading')

    expect(reading.font).toEqual({
      family: 'var(--font-digit)',
      size: 30,
      letterSpacing: 0.5,
      color: ACCENT,
    })
    expect(shadowTuple(shadowAt(reading.shadows, 0))).toEqual([
      false,
      0,
      0,
      3,
      0,
      mix(70),
    ])
    expect(reading.src).toEqual({ kind: 'slot', slot: 'reading' })
  })

  /** 验证罐体底部管接头的定位、尺寸、透明度与重复渐变填充。 */
  it('§7-30 .tnv-tank__stubs 管接头：abs 24%/24%/-5、高 5、90° 重复渐变（18px 空 + 2px 实）、opacity .45、不吃指针', () => {
    const stubs = boxOf('water-tank', 'stubs')
    const fill = fillAt(stubs.fills, 0)

    expect(stubs.at).toEqual({
      kind: 'abs',
      left: '24%',
      right: '24%',
      top: null,
      bottom: -5,
      tx: '0',
      ty: '0',
    })
    expect(stubs.size.h).toBe(5)
    expect(stubs.opacity).toBe(0.45)
    expect(
      fill.kind === 'repeat'
        ? [fill.angle, fill.gap, fill.width, fill.color]
        : [],
    ).toEqual([90, 18, 2, ACCENT])
  })
})

const CYL_W = 224 // 圆柱测试设计盒宽度
const CYL_H = 126 // 圆柱测试设计盒高度

/**
 * 计算圆柱预置矢量图元在标准设计盒下的 SVG 几何属性。
 * @param id 圆柱矢量图元标识
 */
function cylAt(id: string): Record<string, string> {
  const vec = vecOf('manifold', id)
  return svgShapeAttrs(vec.shape, vec.coord, CYL_W, CYL_H)
}

const CYL_BODY_INK = 'rgba(123, 213, 255, 0.62)' // 圆柱体身描边色
const CYL_CAP_INK = 'rgba(123, 213, 255, 0.7)' // 圆柱端盖描边色
const CYL_WARM_INK = 'rgba(255, 92, 122, 0.6)' // 圆柱暖管描边色
const CYL_COOL_INK = 'rgba(47, 233, 255, 0.6)' // 圆柱冷管描边色

/** 验证圆柱形态节点的矢量图元几何、描边色、状态样式与文字层规格。 */
describe('§7.5 shape=cylinder（10 件，全 SVG）', () => {
  /** 验证圆柱五枚矢量图元均铺满节点盒并启用双轴独立拉伸。 */
  it('§7-31 .tnv-cyl__svg：五枚 vec 铺满节点盒并两轴各自拉伸（= preserveAspectRatio="none"）', () => {
    for (const id of [
      'frame',
      'cap-left',
      'cap-right',
      'line-warm',
      'line-cool',
    ]) {
      const vec = vecOf('manifold', id)
      expect(vec.stretch).toBe(true)
      expect(vec.coord).toBe('unit')
      expect(vec.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
    }
  })

  /** 验证圆柱体身矩形的几何属性、填充色与描边参数。 */
  it('§7-32 体身那一枚：rect x10 y0 w=W−20 h=H **rx 0**、底 --surface-panel、描边水色 62% / 1.2 / non-scaling', () => {
    const outline = vecOf('manifold', 'frame')
    const pass = strokeAt(outline.strokes, 0)

    expect(cylAt('frame')).toEqual({
      x: '10',
      y: '0',
      width: '204',
      height: '126',
      rx: '0',
      ry: '0',
    })
    expect(outline.fill).toEqual({
      kind: 'color',
      color: 'var(--surface-panel)',
    })
    expect([pass.width, pass.color, pass.nonScaling]).toEqual([
      1.2,
      CYL_BODY_INK,
      true,
    ])
    expect(TWIN_2D_PALETTE_RGB.water).toBe('123, 213, 255')
  })

  /** 验证圆柱端盖与体身采用不同的背景填充色。 */
  it('§7-33 端盖与体身不同色：cap 取 --surface-overlay，body 取 --surface-panel', () => {
    const cap = vecOf('manifold', 'cap-left')
    const outline = vecOf('manifold', 'frame')

    expect(cap.fill).toEqual({ kind: 'color', color: 'var(--surface-overlay)' })
    expect(cap.fill).not.toEqual(outline.fill)
  })

  /** 验证圆柱左右椭圆端盖的几何尺寸与描边色。 */
  it('§7-34 __cap ×2 的几何与描边：cx 10 / W−10，cy = H/2，rx **固定 10**，ry = 半高，描边水色 70%', () => {
    const left = vecOf('manifold', 'cap-left')
    const right = vecOf('manifold', 'cap-right')

    expect(cylAt('cap-left')).toEqual({
      cx: '10',
      cy: '63',
      rx: '10',
      ry: '63',
    })
    expect(cylAt('cap-right')).toEqual({
      cx: '214',
      cy: '63',
      rx: '10',
      ry: '63',
    })
    expect(strokeAt(left.strokes, 0).color).toBe(CYL_CAP_INK)
    expect(strokeAt(right.strokes, 0).color).toBe(CYL_CAP_INK)
  })

  /** 验证圆柱暖管线条坐标与描边参数。 */
  it('§7-35 __line--warm：y = cy−3，x 14 → W−14，蒸汽色 60%，1.2，圆头，non-scaling', () => {
    const warm = vecOf('manifold', 'line-warm')
    const pass = strokeAt(warm.strokes, 0)

    expect(cylAt('line-warm')).toEqual({
      x1: '14',
      y1: '60',
      x2: '210',
      y2: '60',
    })
    expect([pass.color, pass.width, pass.cap, pass.nonScaling]).toEqual([
      CYL_WARM_INK,
      1.2,
      'round',
      true,
    ])
  })

  /** 验证圆柱冷管线条坐标、偏移对称性与描边色。 */
  it('§7-36 __line--cool：y = cy+6（与暖管的 −3 **不对称**），太阳能色 60%', () => {
    const cool = vecOf('manifold', 'line-cool')

    expect(cylAt('line-cool')).toEqual({
      x1: '14',
      y1: '69',
      x2: '210',
      y2: '69',
    })
    expect(strokeAt(cool.strokes, 0).color).toBe(CYL_COOL_INK)
    const warmY = Number(cylAt('line-warm')['y1'])
    const coolY = Number(cylAt('line-cool')['y1'])
    expect([63 - warmY, coolY - 63]).toEqual([3, 6])
  })

  /** 验证圆柱选中态与报警态的描边宽度、颜色及外发光变化。 */
  it('§7-37 cyl 的 selected / alarm：选中线宽 2.5 + 一层 8px 光；报警只换危险色、线宽仍 1.2', () => {
    const selected = strokeAt(
      patchOf('manifold', 'selected', 'frame').strokes ?? [],
      0,
    )
    const alarm = strokeAt(
      patchOf('manifold', 'alarm', 'frame').strokes ?? [],
      0,
    )

    expect([selected.width, selected.color]).toEqual([2.5, CYL_BODY_INK])
    expect(
      shadowTuple(
        shadowAt(variantOf('manifold', 'selected').rootPatch.shadows ?? [], 0),
      ),
    ).toEqual([false, 0, 0, 8, 0, ACCENT])
    expect([alarm.width, alarm.color]).toEqual([1.2, 'var(--state-danger)'])
    expect(
      shadowTuple(
        shadowAt(variantOf('manifold', 'alarm').rootPatch.shadows ?? [], 0),
      ),
    ).toEqual([false, 0, 0, 8, 0, 'var(--state-danger)'])
  })

  /** 验证圆柱图标的定位、尺寸与层级。 */
  it('§7-38 __icon：abs left 7% / top 50% / ty −50%、26×26、z 2', () => {
    const icon = asIco(primOf('manifold', 'icon'))

    expect(icon.at).toEqual({
      kind: 'abs',
      left: '7%',
      right: null,
      top: '50%',
      bottom: null,
      tx: '0',
      ty: '-50%',
    })
    expect(icon.size).toEqual({ w: 26, h: 26 })
    expect(icon.z).toBe(2)
  })

  /** 验证圆柱主体文字层的内边距定位、居中布局、层级与指针穿透。 */
  it('§7-39 __body：abs inset 0 14% 0 24%、col 居中、z 2、不吃指针', () => {
    const body = boxOf('manifold', 'body')

    expect(body.at).toEqual({ kind: 'fill', inset: [0, '14%', 0, '24%'] })
    expect([body.layout.flow, body.layout.align, body.layout.justify]).toEqual([
      'col',
      'center',
      'center',
    ])
    expect([body.z, body.pointerEvents]).toEqual([2, 'none'])
  })

  /** 验证圆柱标题阴影色与读数字体规格。 */
  it('§7-40 __title 的字晕取**背景色** --t2-fill-b（抄成 accent 会让标题在深色底上发绿光）；__reading digit 30px 且无字距', () => {
    const title = txtOf('manifold', 'label-natural')
    const reading = txtOf('manifold', 'reading')

    expect(shadowTuple(shadowAt(title.shadows, 0))).toEqual([
      false,
      0,
      0,
      4,
      0,
      'var(--t2-fill-b)',
    ])
    expect(reading.font).toEqual({
      family: 'var(--font-digit)',
      size: 30,
      color: ACCENT,
    })
  })
})

/** 验证方形与纯文本形态节点的布局、标签及缺失样式诊断规格。 */
describe('§7.6 shape=square / text（5 件）', () => {
  /** 验证方形外壳布局、填充、边框、阴影及内部图标百分比尺寸。 */
  it('§7-41 .tnv-square 外壳 + __tile：shell 只居中，frame 铺满 + 1.5 描边 + radius-md + 150° 渐变 + 内 14px 14% / 外 8px 24%，图标 50%/50%', () => {
    const shell = boxOf('heat-exchanger', 'shell')
    const tile = boxOf('heat-exchanger', 'frame')
    const glyph = asIco(primOf('heat-exchanger', 'glyph'))

    expect(shell.layout.flow).toBe('none')
    expect(tile.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
    expect([tile.border.width, tile.radius]).toEqual([1.5, 8])
    const base = fillAt(tile.fills, 0)
    expect(base.kind === 'linear' ? base.angle : null).toBe(150)
    expect(tile.shadows.map(shadowTuple)).toEqual([
      [true, 0, 0, 14, 0, mix(14)],
      [false, 0, 0, 8, 0, mix(24)],
    ])
    expect(glyph.size).toEqual({ w: '50%', h: '50%' })
  })

  /** 验证方形节点下方自然标签的定位、字体与阴影规格。 */
  it('§7-42 .tnv-square__label：abs 50% / bottom −2 / translate(−50%, 100%)、**17px**（= 18−1）/ 600 / 字晕 4px 50%', () => {
    const label = txtOf('heat-exchanger', 'label-natural')

    expect(label.at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: null,
      bottom: -2,
      tx: '-50%',
      ty: '100%',
    })
    expect(label.font).toEqual({
      size: 17,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect(shadowTuple(shadowAt(label.shadows, 0))).toEqual([
      false,
      0,
      0,
      4,
      0,
      mix(50),
    ])
  })

  /** 验证纯文本节点左侧强调条的尺寸、无圆角、颜色与发光。 */
  it('§7-43 .tnv-text__bar：3px × 1em、实心 accent、6px 同色发光、**无圆角**', () => {
    const bar = boxOf('label', 'bar')
    const fill = fillAt(bar.fills, 0)

    expect(bar.size).toEqual({ w: 3, h: '1em' })
    expect(bar.radius).toBe(0)
    expect(fill.kind === 'solid' ? fill.color : '').toBe(ACCENT)
    expect(shadowTuple(shadowAt(bar.shadows, 0))).toEqual([
      false,
      0,
      0,
      6,
      0,
      ACCENT,
    ])
  })

  /** 验证纯文本节点标题的字体、不换行与阴影规格。 */
  it('§7-44 .tnv-text__label：18/600 nowrap 字晕 5px 45%', () => {
    const label = txtOf('label', 'label-natural')

    expect(label.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect(label.nowrap).toBe(true)
    expect(shadowTuple(shadowAt(label.shadows, 0))).toEqual([
      false,
      0,
      0,
      5,
      0,
      mix(45),
    ])
  })

  /** 验证节点引用未知样式时输出错误级别悬空样式诊断。 */
  it('§7-45 shape 兜底：样式 id 找不到 → 整个不画，**并进诊断**说清后果（参考项目那边是纯静默）', () => {
    const issues = collectTwin2dIssues({
      canvas: {},
      styles: [],
      nodes: [{ id: 'n1', styleId: '找不到的样式' }],
      edges: [],
      marks: [],
    })
    const dangling = issues.filter((issue) => issue.code === 'dangling-style')

    expect(dangling.length).toBe(1)
    expect(dangling[0]?.level).toBe('error')
    expect(dangling[0]?.message.includes('__fallback')).toBe(false)
    expect(dangling[0]?.message.includes('无法显示')).toBe(true)
  })
})

/** 验证节点根容器变量注入、选中与报警态、角标、状态点及显示名位置规格。 */
describe('§7.7 根容器、角标、状态点、显示名（11 件）', () => {
  /** 验证节点根字体族声明与 injectVars 注入的全部 CSS 变量集合。 */
  it('§7-46 .tnv 根：字体族改走 var(--font-sans)，六个局部变量由 injectVars 注入', () => {
    const node = nodeOf({ id: 'n1', styleId: SOURCE })
    const vars = injectVars(node, styleOf(SOURCE), '', 'online')

    expect(
      /\.t2-node\s*\{[^}]*font-family:\s*var\(--font-sans\)/.test(SCSS),
    ).toBe(true)
    expect(Object.keys(vars).sort()).toEqual([
      '--t2-accent',
      '--t2-anim-dur',
      '--t2-badge',
      '--t2-fill-a',
      '--t2-fill-b',
      '--t2-status',
    ])
  })

  /** 验证强调色按节点、样式、默认变量三级顺序解析且字面色直接终止。 */
  it('§7-47 强调色三级兜底链：节点 → 样式 → --accent-primary（参考项目节点侧无二级兜底，这里统一成有）', () => {
    expect(resolveAccent('', '')).toBe('var(--accent-primary)')
    expect(resolveAccent('', 'var(--chart-series-1)')).toBe(
      'var(--chart-series-1, var(--accent-primary))',
    )
    expect(resolveAccent('--node-c', 'var(--style-c)')).toBe(
      'var(--node-c, var(--style-c, var(--accent-primary)))',
    )
    expect(resolveAccent('#62ff8a', 'var(--style-c)')).toBe('#62ff8a')
  })

  /** 验证选中态描边与外发光阴影作用于各形态带圆角可见面而非根节点。 */
  it('§7-48 is-selected：一圈 2px 实边 + 16px 45% 外发光，四形一律落在有圆角的那块可见面上', () => {
    const want = [
      [false, 0, 0, 0, 2, ACCENT],
      [false, 0, 0, 16, 0, mix(45)],
    ]
    const faces: readonly (readonly [string, string, Twin2dRadius])[] = [
      [SOURCE, 'frame', 8],
      ['water-tank', 'frame', 'pill'],
      ['heating-terminal', 'frame', 8],
      ['heat-exchanger', 'frame', 8],
    ]

    for (const [styleId, primId, radius] of faces) {
      const face = patchOf(styleId, 'selected', primId)
      expect((face.shadows ?? []).map(shadowTuple)).toEqual(want)
      expect(variantOf(styleId, 'selected').rootPatch.shadows).toBeUndefined()
      expect(boxOf(styleId, primId).radius).toEqual(radius)
    }
  })

  /** 验证报警态切换危险色描边与呼吸动画且预置数据不含 !important。 */
  it('§7-49 is-alarm：描边转 --state-danger + 1s 呼吸；新模型里没有 !important', () => {
    const frame = patchOf(SOURCE, 'alarm', 'frame')

    expect(variantOf(SOURCE, 'alarm').when).toEqual({
      kind: 'status',
      in: ['alarm'],
    })
    expect(frame.border?.color).toBe('var(--state-danger)')
    expect(frame.anim).toEqual({ kind: 'breathe', durationMs: 1000 })
    expect(JSON.stringify(ALL_NODE_STYLES).includes('!important')).toBe(false)
  })

  /** 验证角标容器的定位、尺寸、颜色变量与基于节点字段的显示条件。 */
  it('§7-50 .tnv-badge 盒：abs tl / translate(-40%,-40%) / min-w 18 h 18 / pad 0 3 / pill / 1.5px 边 / 7px 75% 发光，取色 = node.badgeColor || accent', () => {
    const style = styleOf(SOURCE)
    const plain = injectVars(
      nodeOf({ id: 'n1', styleId: SOURCE }),
      style,
      '',
      'online',
    )
    const painted = injectVars(
      nodeOf({ id: 'n1', styleId: SOURCE, badgeColor: 'var(--state-warning)' }),
      style,
      '',
      'online',
    )

    expect(plain['--t2-badge']).toBe(plain['--t2-accent'])
    expect(painted['--t2-badge']).toBe(
      `var(--state-warning, ${plain['--t2-accent'] ?? ''})`,
    )

    const badge = boxOf(SOURCE, 'badge')
    const fill = fillAt(badge.fills, 0)

    expect(badge.at).toEqual({
      kind: 'abs',
      left: 0,
      right: null,
      top: 0,
      bottom: null,
      tx: '-40%',
      ty: '-40%',
    })
    expect([badge.minWidth, badge.size]).toEqual([18, { w: 'auto', h: 18 }])
    expect(badge.layout.pad).toEqual([0, 3, 0, 3])
    expect([badge.radius, badge.z]).toEqual(['pill', 5])
    expect(fill.kind === 'solid' ? fill.color : '').toBe(BADGE_VAR)
    expect([badge.border.width, badge.border.color]).toEqual([
      1.5,
      `color-mix(in srgb, var(--text-primary) 35%, ${BADGE_VAR})`,
    ])
    expect(shadowTuple(shadowAt(badge.shadows, 0))).toEqual([
      false,
      0,
      0,
      7,
      0,
      `color-mix(in srgb, ${BADGE_VAR} 75%, transparent)`,
    ])
    expect(badge.when).toEqual({
      kind: 'field',
      field: 'badge',
      test: 'present',
      in: [],
    })
    for (const style of ALL_NODE_STYLES) {
      expect([style.id, searchPrims(style.prims, 'badge') !== null]).toEqual([
        style.id,
        true,
      ])
    }
  })

  /** 验证角标文本的字体、行高与父盒居中布局。 */
  it('§7-51 .tnv-badge 字：15 / 700 / --text-primary / line-height 1 / 字体族走 --font-display，父盒 none + 居中', () => {
    const text = txtOf(SOURCE, 'badge-text')
    const parent = boxOf(SOURCE, 'badge')

    expect(text.src).toEqual({ kind: 'badge' })
    expect(text.font).toEqual({
      family: 'var(--font-display)',
      size: 15,
      weight: 700,
      color: 'var(--text-primary)',
    })
    expect(text.lineHeight).toBe(1)
    expect(
      paintText(text, {
        node: nodeOf({ id: 'n1', styleId: SOURCE }),
        boxW: 18,
        boxH: 18,
        idPrefix: 'p',
      }).style['line-height'],
    ).toBe('1')
    expect([
      parent.layout.flow,
      parent.layout.align,
      parent.layout.justify,
    ]).toEqual(['none', 'center', 'center'])
  })

  /** 验证角标形状枚举及旧值向圆角形态的映射规则。 */
  it('§7-52 badgeShape 三档：参考项目那两档（circle-number / circle-letter）都映射到 round，square / diamond 是新增', () => {
    expect([...TWIN_2D_BADGE_SHAPES]).toEqual(['round', 'square', 'diamond'])
    expect(nodeOf({ id: 'n1', styleId: SOURCE }).badgeShape).toBe('round')
    expect(
      nodeOf({ id: 'n1', styleId: SOURCE, badgeShape: 'circle-number' })
        .badgeShape,
    ).toBe('round')
  })

  /** 验证状态点的位置、尺寸、发光、层级与报警脉冲动画。 */
  it('§7-53 .tnv-dot 状态点：abs r5 b5、7×7、圆、取 --t2-status、6px 同色发光、z 5，报警时脉冲', () => {
    const dot = boxOf(SOURCE, 'status-dot')
    const fill = fillAt(dot.fills, 0)

    expect(dot.at).toEqual({
      kind: 'abs',
      left: null,
      right: 5,
      top: null,
      bottom: 5,
      tx: '0',
      ty: '0',
    })
    expect(dot.size).toEqual({ w: 7, h: 7 })
    expect([dot.radius, dot.z]).toEqual(['pill', 5])
    expect(fill.kind === 'solid' ? fill.color : '').toBe('var(--t2-status)')
    expect(shadowTuple(shadowAt(dot.shadows, 0))).toEqual([
      false,
      0,
      0,
      6,
      0,
      'var(--t2-status)',
    ])
    expect(patchOf(SOURCE, 'alarm', 'status-dot').anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
  })

  /** 验证五档状态颜色映射及隐藏状态返回空值。 */
  it('§7-54 status 五档配色：offline 走 **--state-idle**（不是 --state-offline），hidden 整点不渲染', () => {
    expect(statusColor('online')).toBe('var(--state-success)')
    expect(statusColor('offline')).toBe('var(--state-idle)')
    expect(statusColor('warning')).toBe('var(--state-warning)')
    expect(statusColor('alarm')).toBe('var(--state-danger)')
    expect(statusColor('hidden')).toBe(null)
  })

  /** 验证默认状态由样式声明且渲染与绘制模块不按 category 分支。 */
  it('§7-55 status 缺省两种行为落成样式上的 defaultStatus：装饰类 hidden、设备类 online；category 一处渲染判断都不参与', () => {
    expect(styleOf('label').defaultStatus).toBe('hidden')
    for (const style of ALL_NODE_STYLES.filter(
      (one) => one.category !== 'label',
    )) {
      expect(style.defaultStatus).toBe('online')
    }
    for (const [name, text] of renderAndPaintSources()) {
      expect([name, text.includes('.category')]).toEqual([name, false])
    }
  })

  /** 验证六档标签位置对应的自然与外置标签显隐条件。 */
  it('§7-56 labelPos 六档：bottom 走各形状内部的自然名位，另四档走外置那一枚，hidden 两枚都不画', () => {
    expect([...TWIN_2D_LABEL_POSITIONS]).toEqual([
      'bottom',
      'top',
      'left',
      'right',
      'inside',
      'hidden',
    ])
    expect(nodeOf({ id: 'n1', styleId: SOURCE }).labelPos).toBe('bottom')
    for (const style of ALL_NODE_STYLES) {
      const natural = searchPrims(style.prims, 'label-natural')
      const outer = searchPrims(style.prims, 'label-outer')

      expect([style.id, natural?.when, outer?.when]).toEqual([
        style.id,
        { kind: 'field', field: 'labelPos', test: 'in', in: ['bottom'] },
        {
          kind: 'field',
          field: 'labelPos',
          test: 'in',
          in: ['top', 'left', 'right', 'inside'],
        },
      ])
    }
    for (const pos of ['bottom', 'top', 'left', 'right', 'inside', 'hidden']) {
      const shown = ['label-natural', 'label-outer'].filter((id) =>
        labelShownAt(id, pos),
      )
      expect([pos, shown]).toEqual([
        pos,
        pos === 'hidden'
          ? []
          : [pos === 'bottom' ? 'label-natural' : 'label-outer'],
      ])
    }
  })

  /** 验证外置显示名在四个方位的定位、最大宽度与排版样式。 */
  it('§7-56b 外置显示名逐值：abs 四档 / 上限 160 而 inside 一档 92% / 18-600 / 单行省略 / 4px 50% 字晕 / z 4', () => {
    const outer = txtOf(SOURCE, 'label-outer')

    expect(outer.at).toEqual(NAME_AT_TOP)
    expect([outer.maxWidth, outer.z]).toEqual([160, 4])
    expect(outer.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect([outer.nowrap, outer.ellipsis]).toEqual([true, true])
    expect(shadowTuple(shadowAt(outer.shadows, 0))).toEqual([
      false,
      0,
      0,
      4,
      0,
      mix(50),
    ])
    expect(labelPatchAt('left')).toEqual({
      at: {
        kind: 'abs',
        left: null,
        right: '100%',
        top: '50%',
        bottom: null,
        tx: '-6px',
        ty: '-50%',
      },
      align: 'end',
    })
    expect(labelPatchAt('right')).toEqual({
      at: {
        kind: 'abs',
        left: '100%',
        right: null,
        top: '50%',
        bottom: null,
        tx: '6px',
        ty: '-50%',
      },
      align: 'start',
    })
    expect(labelPatchAt('inside')).toEqual({
      at: {
        kind: 'abs',
        left: '50%',
        right: null,
        top: '50%',
        bottom: null,
        tx: '-50%',
        ty: '-50%',
      },
      align: 'center',
      maxWidth: '92%',
    })
  })
})

/** 验证传感器药丸容器样式、子文本排版以及周长和九宫格定位规格。 */
describe('§7.8 传感器药丸（4 件）', () => {
  /** 验证传感器药丸外框的间距、圆角、边框、底色与发光阴影。 */
  it('§7-57 .topo-sensor 药丸：基准 16px、gap .28em、pad .12em .5em、pill、1px 主色描边、底走 --t2-fill-a、6px 55% 发光', () => {
    const pill = TWIN_2D_SENSOR_PILLS[0]
    if (pill === undefined) throw new Error('没有预置药丸')
    const fill = fillAt(pill.fills, 0)

    expect([pill.layout.gap, pill.layout.pad]).toEqual([
      4.48,
      [1.92, 8, 1.92, 8],
    ])
    expect(pill.layout.align).toBe('baseline')
    expect(pill.radius).toBe('pill')
    expect([pill.border.width, pill.border.color]).toEqual([
      1,
      TWIN_2D_PALETTE.wasteHeat,
    ])
    expect(fill.kind === 'solid' ? fill.color : '').toBe(
      'var(--t2-fill-a, var(--surface-panel))',
    )
    expect(shadowTuple(shadowAt(pill.shadows, 0))).toEqual([
      false,
      0,
      0,
      6,
      0,
      `color-mix(in srgb, ${TWIN_2D_PALETTE.wasteHeat} 55%, transparent)`,
    ])
  })

  /** 验证传感器药丸内标签、数值与单位三段的字体样式及空单位隐藏。 */
  it('§7-58 __kind / __val / __unit：700 + ls .04em、digit + 700 + 5px 自身色字晕、.78em + opacity .82，且没有单位时整片不渲染', () => {
    const def = TWIN_2D_SENSOR_DEFS[0]
    if (def === undefined) throw new Error('没有预置传感器')
    const pill = TWIN_2D_SENSOR_PILLS[0]
    const [tag, value, unit] = (pill?.children ?? []).map(asTxt)
    if (tag === undefined || value === undefined || unit === undefined) {
      throw new Error('药丸不是三片')
    }

    expect([tag.font.weight, tag.font.letterSpacing, tag.font.size]).toEqual([
      700, 0.64, 16,
    ])
    expect(tag.src).toEqual({ kind: 'lit', text: 'TT' })
    expect([value.font.family, value.font.weight]).toEqual([
      'var(--font-digit)',
      700,
    ])
    expect(shadowTuple(shadowAt(value.shadows, 0))).toEqual([
      false,
      0,
      0,
      5,
      0,
      'currentColor',
    ])
    expect([unit.font.size, unit.opacity, unit.hidden]).toEqual([
      12.48,
      0.82,
      false,
    ])
    const noUnit = twin2dSensorPill(
      { ...def, unit: '' },
      TWIN_2D_SENSOR_DEFAULT_AT,
      'x',
    )
    expect(asTxt(noUnit.children[2] ?? noUnit).hidden).toBe(true)
  })

  /** 验证周长参数定位输出的百分比坐标与法向偏移变换。 */
  it('§7-59 perimT 落点：left/top 取周长点占盒的百分比，transform 用法线推出半个自身尺寸，GAP 恒 0', () => {
    const top = perimCss(
      { kind: 'perim', t: 0.125, gap: 0, dx: 0, dy: 0 },
      200,
      100,
    )

    expect(top['left']).toBe('50%')
    expect(top['top']).toBe('0%')
    expect(top['transform']).toBe(
      'translate(calc(-50% + 0px), calc(-100% + 0px))',
    )
    expect(top['position']).toBe('absolute')
  })

  /** 验证九宫格锚点位移表与传感器默认锚点位置。 */
  it('§7-60 anchor 九档：一张固定的 tx/ty 百分比表，逐档照抄；缺省落点是上边中点外侧', () => {
    const table: readonly (readonly [string, string, string])[] = [
      ['t', '-50%', '-115%'],
      ['b', '-50%', '115%'],
      ['l', '-110%', '-50%'],
      ['r', '110%', '-50%'],
      ['tl', '-20%', '-115%'],
      ['tr', '20%', '-115%'],
      ['bl', '-20%', '115%'],
      ['br', '20%', '115%'],
      ['c', '-50%', '-50%'],
    ]

    expect([...TWIN_2D_ANCHORS]).toEqual(table.map((row) => row[0]))
    for (const [anchor, tx, ty] of table) {
      const style = anchor9Css(anchorOf(anchor), 0, 0)
      expect([anchor, style['transform']]).toEqual([
        anchor,
        `translate(calc(${tx} + 0px), calc(${ty} + 0px))`,
      ])
    }
    expect(TWIN_2D_SENSOR_DEFAULT_AT).toEqual({
      kind: 'anchor',
      anchor: 't',
      dx: 0,
      dy: 0,
    })
  })
})

/** 验证预置连线样式、路径路由、圆角折线、箭头、流动动画与标签规格。 */
describe('§7.9 连线（10 件）', () => {
  /** 验证五类预置连线的标识、名称与主色调色板取值。 */
  it('§7-61 连线颜色：5 种预置的主色逐值同 --chart-series-1..5，取色走同一条兜底链', () => {
    expect(
      TWIN_2D_EDGE_PRESETS.map((style) => [style.id, style.name, style.accent]),
    ).toEqual([
      ['waste-heat', '余热', TWIN_2D_PALETTE.wasteHeat],
      ['steam', '蒸汽', TWIN_2D_PALETTE.steam],
      ['air', '空气能', TWIN_2D_PALETTE.airEnergy],
      ['solar', '太阳能', TWIN_2D_PALETTE.solar],
      ['water', '水流', TWIN_2D_PALETTE.water],
    ])
    expect(resolveAccent('', TWIN_2D_PALETTE.water)).toBe(TWIN_2D_PALETTE.water)
  })

  /** 验证连线芯线的线宽、虚线样式、端点形状与非缩放描边属性。 */
  it('§7-62 .topo-edge 芯线：宽 2 / dash 10 10 / 圆头圆角 / non-scaling', () => {
    const core = lastStroke(0)

    expect([core.width, core.cap, core.join, core.nonScaling]).toEqual([
      2,
      'round',
      'round',
      true,
    ])
    expect([...core.dash]).toEqual([10, 10])
    expect(core.color).toBe('currentColor')
  })

  /** 验证四类连线路径路由及显式拐点优先于路由模式的规则。 */
  it('§7-63 四种路径：waypoints 非空**优先于** route；orthogonal ≡ step 同一实现；预置给 auto 不钉死一档', () => {
    const base = {
      start: { x: 0, y: 0 },
      end: { x: 200, y: 120 },
      startSide: 'right' as const,
      endSide: 'left' as const,
      radius: 8,
      labelAt: 0.5,
      reversed: false,
    }

    expect([...TWIN_2D_ROUTE_KINDS]).toEqual([
      'orthogonal',
      'step',
      'bezier',
      'straight',
    ])
    expect(TWIN_2D_EDGE_PRESETS.every((style) => style.route === 'auto')).toBe(
      true,
    )
    expect(edgePath({ ...base, waypoints: [], route: 'orthogonal' })).toEqual(
      edgePath({ ...base, waypoints: [], route: 'step' }),
    )
    const withWp = edgePath({
      ...base,
      waypoints: [{ x: 100, y: 0 }],
      route: 'straight',
    })
    expect(withWp.points.length).toBe(3)
  })

  /** 验证折线圆角在短线段和近共线情况下的直角退化保护。 */
  it('§7-64 圆角折线 r=8：rr<0.5 与近共线（点积 >0.999）两条退化保护各出直角，坐标一位小数', () => {
    const arc = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      8,
    )
    const nearStraight = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 200, y: 1 },
      ],
      8,
    )
    const tooShort = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 0.4, y: 0 },
        { x: 0.4, y: 40 },
      ],
      8,
    )

    expect(arc.includes('A8,8')).toBe(true)
    expect(nearStraight.includes('A')).toBe(false)
    expect(tooShort.includes('A')).toBe(false)
    expect(TWIN_2D_DEFAULT_CORNER_RADIUS).toBe(8)
  })

  /** 验证预置连线末端箭头标记参数及起点无标记配置。 */
  it('§7-65 箭头：size 10 / 展开 ±0.42 rad / 实心 / opacity 0.82，起点一端不画标记', () => {
    const style = edgeStyleOf('water')

    expect(style.endMarker).toEqual({
      kind: 'arrow',
      size: 10,
      spread: 0.42,
      filled: true,
      opacity: 0.82,
    })
    expect(style.startMarker).toEqual({ kind: 'none' })
    const view = edgeViews(false, 1)[0]
    expect(view?.markers.length).toBe(1)
    expect(view?.markers[0]?.attrs['opacity']).toBe('0.82')
  })

  /** 验证连线方向反转同时互换端点、朝向并逆序拐点列表。 */
  it('§7-66 方向反转：端点互换 + side 互换 + **waypoints 整体 reverse** 三件同时做', () => {
    const wp = [
      { x: 60, y: 0 },
      { x: 60, y: 90 },
    ]
    const forward = {
      start: { x: 0, y: 0 },
      end: { x: 200, y: 120 },
      startSide: 'right' as const,
      endSide: 'left' as const,
      waypoints: wp,
      route: 'orthogonal' as const,
      radius: 8,
      labelAt: 0.5,
      reversed: false,
    }
    const flipped = edgePath({ ...forward, reversed: true })

    expect(flipped).toEqual(
      edgePath({
        ...forward,
        start: forward.end,
        end: forward.start,
        startSide: 'left',
        endSide: 'right',
        waypoints: [...wp].reverse(),
      }),
    )
    expect(flipped.points[1]).toEqual({ x: 60, y: 90 })
  })

  /** 验证连线流动时长、虚线偏移终点与顶层描边动画开关。 */
  it('§7-67 流动：总闸 → flow.enabled → 时长 = 800ms ÷ speed，dashoffset 终点由 dash 求和算出（不写死 −20）', () => {
    const style = edgeStyleOf('water')

    expect(style.flow).toEqual({
      enabled: true,
      dash: [10, 10],
      durationMs: 800,
    })
    expect(edgeViews(false, 1)[0]?.flow).toBe(null)
    expect(edgeViews(true, 1)[0]?.flow).toEqual({
      durationMs: 800,
      dashEnd: -20,
    })
    expect(edgeViews(true, 2)[0]?.flow).toEqual({
      durationMs: 400,
      dashEnd: -20,
    })
    expect(edgeViews(true, 1)[0]?.strokes.map((pass) => pass.flowing)).toEqual([
      false,
      true,
    ])
  })

  /** 验证非活跃连线的透明度降低、动画停止与虚线拉直行为。 */
  it('§7-68 非活跃边：照常渲染，只压整组 opacity .5 并拉直虚线；编辑器与运行态共用同一份', () => {
    const style = edgeStyleOf('water')
    const view = edgeViews(true, 1, {
      e1: { active: false, reversed: false, label: '' },
    })[0]

    expect(style.inactive).toEqual({ opacity: 0.5, dashOff: true, color: '' })
    expect(view?.opacity).toBe(0.5)
    expect(view?.flow).toBe(null)
    expect(view?.strokes[1]?.attrs['stroke-dasharray']).toBe(undefined)
  })

  /** 验证预置连线的双层描边宽度、颜色与虚线设置。 */
  it('§7-69 多遍描边（参考项目没有）：宽底 6px 22% + 窄芯 2px，双线靠两遍叠出来', () => {
    const style = edgeStyleOf('water')
    const base = strokeAt(style.strokes, 0)

    expect(style.strokes.length).toBe(2)
    expect([base.width, base.color]).toEqual([
      6,
      'color-mix(in srgb, currentColor 22%, transparent)',
    ])
    expect([...base.dash]).toEqual([])
  })

  /** 验证预置连线标签的字体、药丸底板及运行时文本透传。 */
  it('§7-70 连线标签（参考项目没有）：digit 12px/600，底板 pill + pad 2 6 + 无描边，沿弧长 labelAt 摆', () => {
    const label = edgeStyleOf('water').label
    const box = label.box
    if (box === null) throw new Error('预置连线标签没有底板')

    expect(label.font).toEqual({
      family: 'var(--font-digit)',
      size: 12,
      weight: 600,
    })
    expect(box.radius).toBe('pill')
    expect(box.pad).toEqual([2, 6, 2, 6])
    expect(box.border.width).toBe(0)
    expect(box.fill).toBe(
      'color-mix(in srgb, var(--surface-base) 80%, transparent)',
    )
    const view = edgeViews(false, 1, {
      e1: { active: true, reversed: false, label: '流量' },
    })[0]
    expect(view?.label?.text).toBe('流量')
  })
})

/** 验证标注默认属性、标签排版、舞台分层、缩放适配、底板纹理与空态规格。 */
describe('§7.10 标注、舞台、底板（8 件）', () => {
  /** 验证标注归一化后的默认描边、透明度、层级与缩放描边选项。 */
  it('§7-71 标注缺省：strokeWidth 2 / opacity 1 / 描边填充留空交给渲染层 / zOrder below / **non-scaling 缺省关**（与参考项目一致）', () => {
    const mark = normalizeMark({ id: 'm1', kind: 'rect' })

    expect(mark?.strokeWidth).toBe(2)
    expect(mark?.opacity).toBe(1)
    expect([mark?.stroke, mark?.fill]).toEqual(['', ''])
    expect(mark?.zOrder).toBe('below')
    expect(mark?.nonScalingStroke).toBe(false)
  })

  /** 验证矩形标注与辅助线标注在各位置选项下的标签坐标。 */
  it('§7-73 标注标签落点：框内九宫格贴边 10、框外上下各 8、辅助线上方 10 下方 14（上下不对称是有意的，下方那一档要多让出一个字的升部）', () => {
    /**
     * 计算矩形标注在指定标签位置与对齐方式下的标签坐标。
     * @param labelPos 标签相对矩形的位置
     * @param alignH 水平对齐方式
     * @param alignV 垂直对齐方式
     */
    const boxAt = (labelPos: string, alignH = 'center', alignV = 'middle') =>
      labelOf({
        id: 'm1',
        kind: 'rect',
        x: 100,
        y: 50,
        w: 200,
        h: 80,
        text: '一号机组',
        labelPos,
        labelAlignH: alignH,
        labelAlignV: alignV,
      })
    /**
     * 计算辅助线标注在指定标签位置下的标签坐标。
     * @param labelPos 标签相对辅助线的位置
     */
    const lineAt = (labelPos: string) =>
      labelOf({
        id: 'l1',
        kind: 'line',
        x: 10,
        y: 20,
        x2: 110,
        y2: 80,
        text: '母线',
        labelPos,
      })

    expect(boxAt('inside', 'left', 'top')).toEqual(['110', '60'])
    expect(boxAt('inside', 'right', 'bottom')).toEqual(['290', '120'])
    expect([boxAt('top'), boxAt('bottom')]).toEqual([
      ['200', '42'],
      ['200', '138'],
    ])
    expect([lineAt('top'), lineAt('bottom')]).toEqual([
      ['60', '40'],
      ['60', '64'],
    ])
  })

  /** 验证描边文字输出 paint-order 及描边宽度和颜色样式。 */
  it('§7-72 标注标签排版：描边字走 paint-order: stroke（少了它描边盖在字上，字变虚）', () => {
    const outline = 'color-mix(in srgb, var(--surface-base) 80%, transparent)'
    const prim = normalizePrim(
      { id: 't', kind: 'txt', outline: { width: 3, color: outline } },
      0,
    )
    if (prim === null) throw new Error('归一化失败')
    const out = paintText(asTxt(prim), {
      node: nodeOf({ id: 'n1', styleId: SOURCE }),
      boxW: 200,
      boxH: 100,
      idPrefix: 'p',
    })

    expect(out.style['paint-order']).toBe('stroke')
    expect(out.style['-webkit-text-stroke-width']).toBe('3px')
    expect(out.style['-webkit-text-stroke-color']).toBe(outline)
  })

  /** 验证标注层样式类与 aria-hidden 无障碍属性。 */
  it('§7-71b 两层标注都不吃指针、也不进无障碍树（吃了的话铺满画布的图框会把节点全挡掉）', () => {
    const wrapper = mount(Twin2dMarkLayer, {
      props: { marks: [], width: 400, height: 200 },
    })

    expect(wrapper.classes()).toContain('t2-marks')
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(SCSS).toContain('.t2-marks {')
    wrapper.unmount()
  })

  /** 验证舞台按 zOrder 将标注分别挂载到上下两个渲染层。 */
  it('§7-74 标注 zOrder 在编辑器里也生效：舞台按 below / above 分两层，运行态与编辑器同一个组件', () => {
    const marks = [
      { id: 'm-below', kind: 'rect', x: 0, y: 0 },
      { id: 'm-above', kind: 'rect', x: 0, y: 0, zOrder: 'above' },
    ]
    const wrapper = mountStage({ marks }, { w: 800, h: 400 })
    /**
     * 读取指定渲染层中全部标注元素的标识列表。
     * @param layer 标注渲染层名称
     */
    const idsOf = (layer: string) =>
      wrapper
        .findAll(`[data-layer="${layer}"] [data-test="mark"]`)
        .map((node) => node.attributes('data-id'))

    expect(idsOf('marks-below')).toEqual(['m-below'])
    expect(idsOf('marks-above')).toEqual(['m-above'])
  })

  /** 验证舞台留白默认值及零尺寸容器时的隐藏与无变换保护。 */
  it('§7-75 舞台等比缩放：fitPadding 缺省 4（= 参考项目那 4% 安全留白），量不出容器时只藏起来、**不产 transform**', () => {
    expect([
      TWIN_2D_MIN_FIT_PADDING,
      TWIN_2D_DEFAULT_FIT_PADDING,
      TWIN_2D_MAX_FIT_PADDING,
    ]).toEqual([0, 4, 20])
    const fitted = viewportStyleOf(mountStage({}, { w: 400, h: 200 }))
    const blind = viewportStyleOf(mountStage({}, { w: 0, h: 0 }))

    expect(fitted.includes('scale(0.96, 0.96)')).toBe(true)
    expect(blind.includes('visibility: hidden')).toBe(true)
    expect(blind.includes('translate')).toBe(false)
    expect(blind.includes('NaN')).toBe(false)
  })

  /** 验证画布斜织底纹的角度、间距、线宽与默认色彩表达式。 */
  it('§7-76 模块底板斜织：45° 与 −45° 两层、缺省 26px 间距 / 1px 线宽，图案色照抄参考项目那条只活在兜底位的表达式', () => {
    expect([
      TWIN_2D_DEFAULT_PATTERN_GAP,
      TWIN_2D_DEFAULT_PATTERN_WIDTH,
    ]).toEqual([26, 1])
    const style = mountStage(
      { canvas: { pattern: 'weave' } },
      { w: 800, h: 400 },
    )
      .get('[data-layer="pattern"]')
      .attributes('style')

    expect(style?.includes('45deg')).toBe(true)
    expect(style?.includes('-45deg')).toBe(true)
    expect(style?.includes('26px')).toBe(true)
    expect(
      style?.includes(
        'color-mix(in srgb, var(--accent-primary) 5%, transparent)',
      ),
    ).toBe(true)
  })

  /** 验证舞台空态提示文案内容。 */
  it('§7-77 空态：一行字，文案里不出现旧名', () => {
    const wrapper = mountStage({ nodes: [], marks: [] }, { w: 800, h: 400 })
    const empty = wrapper.get('.t2-stage__empty')

    expect(empty.text()).toBe('这张 2D 孪生还没有画任何节点')
    expect(empty.text().includes('拓扑')).toBe(false)
  })

  /** 验证包源码中不存在 clickable 开关字段。 */
  it('§7-78 可点外观不设 clickable 开关：整个包里一处 clickable 都没有', () => {
    for (const [name, text] of allSources()) {
      expect([name, text.includes('clickable')]).toEqual([name, false])
    }
  })
})

/** 验证全部内置图标 symbol 的画布尺寸、渐变、配色与固定色名单。 */
describe('§7.11 内置图标 sprite（11 件）', () => {
  /** 验证余热源图标的视图框、渐变色标、固定色列表与子类映射。 */
  it('§7-79 ico-src-waste-heat：viewBox 0 0 240 150、渐变 recoveryFill(17495D→0C2A38)、六色写死、ico.color 对它无效', () => {
    const symbol = symbolOf('ico-src-waste-heat')

    expect(symbol.viewBox).toBe('0 0 240 150')
    expect(symbol.gradients).toEqual(['recoveryFill'])
    expect(symbol.stops).toEqual(['#17495D', '#0C2A38'])
    expect(symbol.colors).toEqual([
      '#0C2A38',
      '#17495D',
      '#2FE9FF',
      '#62FF8A',
      '#FF5C7A',
      '#FF9B54',
    ])
    expect(isFixedColor('ico-src-waste-heat')).toBe(true)
    expect(subtypeSprite('waste-heat')).toBe('ico-src-waste-heat')
  })

  /** 验证蒸汽源图标的视图框、渐变色标、固定色列表与子类映射。 */
  it('§7-80 ico-src-steam：viewBox 0 0 220 180、渐变 hxFill(15425F→0B2738)、六色写死', () => {
    const symbol = symbolOf('ico-src-steam')

    expect(symbol.viewBox).toBe('0 0 220 180')
    expect(symbol.gradients).toEqual(['hxFill'])
    expect(symbol.stops).toEqual(['#15425F', '#0B2738'])
    expect(symbol.colors).toEqual([
      '#0B2738',
      '#15425F',
      '#2FE9FF',
      '#62DCFF',
      '#7BD5FF',
      '#FF9B54',
    ])
    expect(isFixedColor('ico-src-steam')).toBe(true)
    expect(subtypeSprite('steam')).toBe('ico-src-steam')
  })

  /** 验证空气能图标的视图框、渐变色标、固定色列表与子类映射。 */
  it('§7-81 ico-src-air-source：viewBox 0 0 148 148、渐变 pumpFill(16445F→0B2738)、**五**色写死', () => {
    const symbol = symbolOf('ico-src-air-source')

    expect(symbol.viewBox).toBe('0 0 148 148')
    expect(symbol.gradients).toEqual(['pumpFill'])
    expect(symbol.stops).toEqual(['#16445F', '#0B2738'])
    expect(symbol.colors).toEqual([
      '#0B2738',
      '#16445F',
      '#62DCFF',
      '#7BD5FF',
      '#D9F7FF',
    ])
    expect(isFixedColor('ico-src-air-source')).toBe(true)
    expect(subtypeSprite('air-energy')).toBe('ico-src-air-source')
  })

  /** 验证太阳能图标的视图框、渐变色标、固定色列表与子类映射。 */
  it('§7-82 ico-src-solar：viewBox 0 0 240 150、渐变 solarFill(1B4A62→0B2738)、六色写死', () => {
    const symbol = symbolOf('ico-src-solar')

    expect(symbol.viewBox).toBe('0 0 240 150')
    expect(symbol.gradients).toEqual(['solarFill'])
    expect(symbol.stops).toEqual(['#1B4A62', '#0B2738'])
    expect(symbol.colors).toEqual([
      '#0B2738',
      '#1B4A62',
      '#2FE9FF',
      '#62DCFF',
      '#7BD5FF',
      '#FFE65C',
    ])
    expect(isFixedColor('ico-src-solar')).toBe(true)
    expect(subtypeSprite('solar')).toBe('ico-src-solar')
  })

  /** 验证水箱图标的视图框、currentColor 引用数与水箱样式绑定。 */
  it('§7-83 ico-vsl-tank：48 见方、5 处 currentColor、ico.color 生效；水箱用它', () => {
    const symbol = symbolOf('ico-vsl-tank')

    expect([symbol.viewBox, symbol.currentColor, symbol.colors.length]).toEqual(
      ['0 0 48 48', 5, 0],
    )
    expect(isFixedColor('ico-vsl-tank')).toBe(false)
    expect(asIco(primOf('water-tank', 'icon')).src).toEqual({
      kind: 'sprite',
      id: 'ico-vsl-tank',
    })
  })

  /** 验证分集水器图标的视图框、currentColor 引用数与样式绑定。 */
  it('§7-84 ico-vsl-manifold：48 见方、10 处 currentColor；分集水器用它', () => {
    const symbol = symbolOf('ico-vsl-manifold')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 10])
    expect(isFixedColor('ico-vsl-manifold')).toBe(false)
    expect(asIco(primOf('manifold', 'icon')).src).toEqual({
      kind: 'sprite',
      id: 'ico-vsl-manifold',
    })
  })

  /** 验证板式换热器图标的视图框、currentColor 引用数与样式绑定。 */
  it('§7-85 ico-hx：48 见方、8 处 currentColor；板式换热器用它', () => {
    const symbol = symbolOf('ico-hx')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 8])
    expect(asIco(primOf('heat-exchanger', 'glyph')).src).toEqual({
      kind: 'sprite',
      id: 'ico-hx',
    })
  })

  /** 验证洗浴末端图标的视图框、currentColor 引用数与子类映射。 */
  it('§7-86 ico-term-shower：48 见方、7 处 currentColor；洗浴末端与 shower 子类用它', () => {
    const symbol = symbolOf('ico-term-shower')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 7])
    expect(asIco(primOf('bath-terminal', 'glyph')).src).toEqual({
      kind: 'sprite',
      id: 'ico-term-shower',
    })
    expect(terminalSprite('shower')).toBe('ico-term-shower')
  })

  /** 验证采暖末端图标的视图框、currentColor 引用数与子类映射。 */
  it('§7-87 ico-term-radiator：48 见方、10 处 currentColor；采暖末端与 **heating** 子类用它', () => {
    const symbol = symbolOf('ico-term-radiator')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 10])
    expect(asIco(primOf('heating-terminal', 'glyph')).src).toEqual({
      kind: 'sprite',
      id: 'ico-term-radiator',
    })
    expect(terminalSprite('heating')).toBe('ico-term-radiator')
  })

  /** 验证空调末端图标的视图框、currentColor 引用数与子类映射。 */
  it('§7-88 ico-term-ac：48 见方、7 处 currentColor；空调末端与 **hvac** 子类用它（名字对不上取值，照字面改会得到一枚空白图标）', () => {
    const symbol = symbolOf('ico-term-ac')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 7])
    expect(asIco(primOf('ac-terminal', 'glyph')).src).toEqual({
      kind: 'sprite',
      id: 'ico-term-ac',
    })
    expect(terminalSprite('hvac')).toBe('ico-term-ac')
  })

  /** 验证水龙头图标已注册且支持自定义着色。 */
  it('§7-89 ico-tap：48 见方、5 处 currentColor，在册但预置样式暂无人用', () => {
    const symbol = symbolOf('ico-tap')

    expect([symbol.viewBox, symbol.currentColor]).toEqual(['0 0 48 48', 5])
    expect(TWIN_2D_SPRITE_IDS.some((id) => id === 'ico-tap')).toBe(true)
    expect(isFixedColor('ico-tap')).toBe(false)
  })

  /** 验证内置图标总数、文档级渐变集合与固定色图标集合闭合。 */
  it('§7-79–89 名单闭合：11 枚 symbol、4 个文档级渐变、固定色名单正好是前四枚', () => {
    expect(TWIN_2D_SPRITE_IDS.length).toBe(11)
    expect([...TWIN_2D_SPRITE_GRADIENT_IDS]).toEqual([
      'recoveryFill',
      'hxFill',
      'pumpFill',
      'solarFill',
    ])
    expect([...TWIN_2D_FIXED_COLOR_SPRITES]).toEqual([
      'ico-src-waste-heat',
      'ico-src-steam',
      'ico-src-air-source',
      'ico-src-solar',
    ])
  })
})

/** 验证槽位占位符、数值与枚举格式化、状态枚举集合及派生表达式规则。 */
describe('§7.12 取值、格式化、状态归一与派生（11 件）', () => {
  /** 验证节点槽位与传感器槽位各自的默认占位符文本。 */
  it('§7-90 两套占位符：节点槽走 em dash「—」、传感器槽走两个 ASCII 连字符「--」，差异保留', () => {
    expect(TWIN_2D_DEFAULT_PLACEHOLDER).toBe('—')
    expect(TWIN_2D_SENSOR_PLACEHOLDER).toBe('--')
    for (const style of ALL_NODE_STYLES) {
      for (const slot of style.slots) {
        expect([style.id, slot.key, slot.placeholder]).toEqual([
          style.id,
          slot.key,
          '—',
        ])
      }
    }
    for (const def of TWIN_2D_SENSOR_DEFS) {
      expect(sensorSlotOf(def.slotKey).placeholder).toBe('--')
    }
  })

  /** 验证通用数值格式在默认精度与指定精度下的输出规则。 */
  it('§7-91 数值格式：precision 为 null 时整数直出、小数一位；给了数就定点补零；字母单位空格分隔', () => {
    const loose = fmtSlot('auto', null, '')
    const fixed = fmtSlot('auto', 2, 'kWh')

    expect(formatSlotValue(63, loose)).toBe('63')
    expect(formatSlotValue(63.44, loose)).toBe('63.4')
    expect(formatSlotValue(63.4, loose)).toBe('63.4')
    expect(formatSlotValue(63.4, fixed)).toBe('63.40 kWh')
    expect(formatSlotValue(null, loose)).toBe('—')
  })

  /** 验证枚举值按字符串键查找映射表并返回对应标签。 */
  it('§7-92 enum 值查映射表，键是**字符串**（数值读数与字符串读数查到同一格）', () => {
    const status = slotOf(SOURCE, 'status')

    expect(status.enumMap).toEqual({
      '0': '离线',
      '1': '运行',
      '2': '待机',
      '3': '报警',
    })
    expect(formatSlotValue(1, status)).toBe('运行')
    expect(formatSlotValue('1', status)).toBe('运行')
    expect(formatSlotValue(3, status)).toBe('报警')
  })

  /** 验证短格式电能值按取整后的数量级自动切换小数位数与单位后缀。 */
  it('§7-93 kWh 短档真的落在主读数那一槽上：judge 用**取整后**的绝对值，999.6 与 1000 同显 1k', () => {
    const output = slotOf(SOURCE, 'output')

    expect([output.format, output.precision, output.unit]).toEqual([
      'kwhShort',
      null,
      '',
    ])
    expect(formatSlotValue(3300, output)).toBe('3.3k')
    expect(formatSlotValue(1400, output)).toBe('1.4k')
    expect(formatSlotValue(12345, output)).toBe('12k')
    expect(formatSlotValue(999.6, output)).toBe('1k')
    expect(formatSlotValue(999.4, output)).toBe('999')
    expect(formatSlotValue(-2000, output)).toBe('-2k')
    expect(fmtKwh(12345, 2)).toBe('12.35k')
  })

  /** 验证全格式电能槽位使用千分位分组整数与 kWh 单位。 */
  it('§7-94 kWh 全档真的落在悬浮卡那两槽上：千分位 + kWh，locale 钉死 en-US', () => {
    for (const key of ['input_kwh', 'output_total']) {
      const slot = slotOf(SOURCE, key)

      expect([key, slot.format, slot.precision, slot.unit]).toEqual([
        key,
        'grouped',
        0,
        'kWh',
      ])
      expect([key, formatSlotValue(1234.6, slot)]).toEqual([key, '1,235 kWh'])
      expect([key, formatSlotValue(999999.5, slot)]).toEqual([
        key,
        '1,000,000 kWh',
      ])
    }
    expect(fmtNumber(Math.round(1234.6), 0)).toBe('1,235')
  })

  /** 验证能效槽位采用最多两位去尾随零百分比格式。 */
  it('§7-95 能效那一槽走 trim2：两位、去尾随零，不是主读数那档的一位', () => {
    const efficiency = slotOf(SOURCE, 'efficiency')

    expect([efficiency.format, efficiency.precision, efficiency.unit]).toEqual([
      'trim2',
      null,
      '%',
    ])
    expect(formatSlotValue(63.456, efficiency)).toBe('63.46%')
    expect(formatSlotValue(63.4, efficiency)).toBe('63.4%')
    expect(formatSlotValue(63, efficiency)).toBe('63%')
    expect(`${fmtTrim(63.456, 2)}%`).toBe('63.46%')
  })

  /** 验证状态枚举严格限定为四档且包内不含旧状态同义词。 */
  it('§7-96 状态归一：本包只认四档状态，一处都不再开第二份同义词表', () => {
    expect([...TWIN_2D_STATUSES]).toEqual([
      'online',
      'offline',
      'warning',
      'alarm',
    ])
    for (const word of ['disconnected', 'uncertain', 'degraded', 'critical']) {
      for (const [name, text] of allSources()) {
        expect([name, word, text.includes(word)]).toEqual([name, word, false])
      }
    }
  })

  /** 验证水箱读数派生槽按温度与液位各自精度及单位拼接输出。 */
  it('§7-98 容器读数拼接落成派生槽 join(["temperature_c","level_pct"], " · ")，逐段带单位与定点', () => {
    const reading = slotOf('water-tank', 'reading')
    const expr = reading.expr
    if (expr === null) throw new Error('reading 不是派生槽')

    expect(reading.kind).toBe('derived')
    expect(expr).toEqual({
      kind: 'join',
      of: [
        { kind: 'slot', slot: 'temperature_c' },
        { kind: 'slot', slot: 'level_pct' },
      ],
      sep: ' · ',
    })
    expect([
      slotOf('water-tank', 'temperature_c').precision,
      slotOf('water-tank', 'level_pct').precision,
    ]).toEqual([1, 0])
    expect(
      evalExpr(
        expr,
        new Map<string, unknown>([
          ['temperature_c', 55],
          ['level_pct', 60],
        ]),
        formatsOf('water-tank'),
      ),
    ).toBe('55.0℃ · 60%')
  })

  /** 验证输出与能效派生槽的多级回退表达式求值结果。 */
  it('§7-99 能量兜底链：输出 first(output_kwh → today_kwh)，能效 first(efficiency_pct → cop×100 → 输出÷投入×100)', () => {
    const output = exprOf(SOURCE, 'output')
    const efficiency = exprOf(SOURCE, 'efficiency')

    expect(
      evalExpr(output, new Map([['today_kwh', 12]]), formatsOf(SOURCE)),
    ).toBe(12)
    expect(
      evalExpr(
        output,
        new Map([
          ['output_kwh', 8],
          ['today_kwh', 12],
        ]),
        formatsOf(SOURCE),
      ),
    ).toBe(8)
    expect(
      evalExpr(efficiency, new Map([['cop', 3.2]]), formatsOf(SOURCE)),
    ).toBe(320)
    expect(
      evalExpr(
        efficiency,
        new Map([
          ['output_kwh', 60],
          ['input_kwh', 80],
        ]),
        formatsOf(SOURCE),
      ),
    ).toBe(75)
    expect(
      evalExpr(
        efficiency,
        new Map([
          ['efficiency_pct', 91.5],
          ['cop', 3.2],
        ]),
        formatsOf(SOURCE),
      ),
    ).toBe(91.5)
  })

  /** 验证主显槽位不存在隐式字段回退绑定。 */
  it('§7-100 ⛔ legacyPrimaryFieldKey 不做：主显键就是它自己那一格，绑不上就出占位符，没有任何隐式改绑', () => {
    const primary = slotOf(TERMINAL, 'today_kwh')

    expect(primary.primary).toBe(true)
    expect(primary.expr).toBe(null)
    expect(formatSlotValue(undefined, primary)).toBe('—')
    for (const style of ALL_NODE_STYLES) {
      for (const slot of style.slots.filter((one) => one.expr !== null)) {
        expect([style.id, slot.key, exprMentions(slot, 'demand_kw')]).toEqual([
          style.id,
          slot.key,
          false,
        ])
      }
    }
  })
})

/** 验证预置库不包含液位填充与次显数值特性。 */
describe('§7 收尾那三条「参考项目里根本不存在」的警告', () => {
  /** 验证水箱样式不包含按液位填充的图元。 */
  it('⛔ 罐形没有液位填充：水箱只有外壳 / 管接头 / 状态点三枚图元，一处都不按 level_pct 涂', () => {
    const tank = styleOf('water-tank')

    expect(tank.prims.map((prim) => prim.id)).toEqual([
      'frame',
      'stubs',
      'status-dot',
      'badge',
      'label-outer',
    ])
    expect(searchPrims(tank.prims, 'level')).toBe(null)
    for (const [name, text] of presetSources()) {
      expect([
        name,
        /level_pct[^']*fill|fill[^']*level_pct/.test(text),
      ]).toEqual([name, false])
    }
  })

  /** 验证槽位仅保留单主显标记且源码不含次显字段。 */
  it('⛔ 次显数值不做：槽位只有 primary 一档，整个包里没有 secondary', () => {
    for (const [name, text] of allSources()) {
      expect([name, text.includes('secondaryField')]).toEqual([name, false])
    }
    for (const style of ALL_NODE_STYLES) {
      expect(style.slots.filter((slot) => slot.primary).length <= 1).toBe(true)
    }
  })
})

/** 验证渲染与绘制源码不按预置样式标识编写硬编码分支。 */
describe('内置库只是预置数据，不是渲染分支', () => {
  /** 验证预置标识与闭合词汇表的重叠仅限于 label。 */
  it('预置 id 与图元词汇表的重叠正好只有 label 一处（新的重叠必须先在这里现身）', () => {
    const overlap = presetIds().filter((id) => KIND_WORDS.has(id))

    expect(overlap).toEqual(['label'])
  })

  /** 验证渲染组件与绘制模块不包含预置样式标识字面量。 */
  it('渲染件与 paint* 里一个预置样式 id 的字面量都没有——有了就是「预置数据长回了渲染分支」', () => {
    const scanned = presetIds().filter((id) => !KIND_WORDS.has(id))

    expect(scanned.length).toBeGreaterThan(20)
    for (const [name, text] of renderAndPaintSources()) {
      for (const id of scanned) {
        expect([name, id, text.includes(`'${id}'`)]).toEqual([name, id, false])
      }
    }
  })
})

/** 验证契约测试清单本身的用例数量下限。 */
describe('这份验收清单自己', () => {
  /** 验证测试文件包含不少于 100 条用例及 99 条编号断言。 */
  it('用例数不少于 100 条——删掉一半还报绿的话，这份清单就不是清单了', () => {
    const all = SPEC_SELF.match(/\bit\(\s*'/g)?.length ?? 0
    const numbered = SPEC_SELF.match(/\bit\(\s*'§7-/g)?.length ?? 0

    expect(all).toBeGreaterThanOrEqual(100)
    expect(numbered).toBeGreaterThanOrEqual(99)
  })

  /** 验证编号断言覆盖行数不低于基线 99 行。 */
  it('§7 那张 100 行表里有断言的行数不许倒退', () => {
    const rows = new Set(
      [...SPEC_SELF.matchAll(/\bit\(\s*'§7-(\d+)/g)].map((hit) => hit[1]),
    )

    expect(rows.size).toBeGreaterThanOrEqual(99)
    expect(rows.has('51')).toBe(true)
    expect(rows.has('56')).toBe(true)
  })
})
