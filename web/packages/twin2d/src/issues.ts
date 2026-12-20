/** @fileoverview 2D 孪生图配置诊断入口，检查引用完整性、画布越界及归一化丢弃问题。 */
import { isIconName } from '@dt/ui'

import { collectTwin2dDroppedIssues } from './issuesDropped'
import { normalizeTwin2dConfig } from './normalize'
import {
  twin2dNodeScope,
  twin2dSlotRefs,
  twin2dStyleScope,
  twin2dWalkPrims,
} from './slotRefs'
import type { Twin2dIssue } from './issueTypes'
import type { Twin2dPrimSite, Twin2dSlotRef, Twin2dSlotScope } from './slotRefs'
import type {
  Twin2dConfig,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dWaypoint,
} from './types'

/** 按样式标识查询节点样式的函数类型。 */
type Twin2dStyleLookup = (id: string) => Twin2dNodeStyle | null

/**
 * 收集文档中样式与节点追加的全部图元及其字段路径。
 * @param config 归一化后的配置
 */
function primSites(config: Twin2dConfig): Twin2dPrimSite[] {
  const inStyles = config.styles.flatMap((style, index) =>
    twin2dWalkPrims(style.prims, `styles[${index}].prims`),
  )
  const inNodes = config.nodes.flatMap((node, index) =>
    twin2dWalkPrims(node.layers, `nodes[${index}].layers`),
  )
  return [...inStyles, ...inNodes]
}

/**
 * 构造节点样式查询函数，文档内样式优先于外部预置样式。
 * @param config 归一化后的配置
 * @param styleOf 外部预置样式查询函数
 */
function styleResolver(
  config: Twin2dConfig,
  styleOf: Twin2dStyleLookup | null,
): Twin2dStyleLookup {
  const inDoc = new Map(config.styles.map((style) => [style.id, style]))
  return (id) => inDoc.get(id) ?? styleOf?.(id) ?? null
}

/**
 * 检查节点引用的样式标识是否存在于已知样式集合中。
 * @param config 归一化后的配置
 * @param known 已知样式标识集合
 */
function danglingStyles(
  config: Twin2dConfig,
  known: ReadonlySet<string>,
): Twin2dIssue[] {
  return config.nodes
    .map((node, index) => ({ node, index }))
    .filter((ref) => !known.has(ref.node.styleId))
    .map((ref) => ({
      level: 'error' as const,
      code: 'dangling-style' as const,
      message: `未找到节点样式 ${ref.node.styleId}，节点无法显示或绑定读数。`,
      at: `nodes[${ref.index}].styleId`,
    }))
}

/**
 * 汇总样式与节点定义的全部端口标识。
 * @param style 节点所属样式
 * @param node 节点实例
 */
function portIdsOf(style: Twin2dNodeStyle, node: Twin2dNode): Set<string> {
  return new Set([...style.ports, ...node.ports].map((port) => port.id))
}

/** 连线端点的端口引用及其字段路径。 */
interface Twin2dPortRef {
  nodeId: string
  portId: string
  at: string
}

/**
 * 收集连线两端显式指定的端口引用。
 * @param config 归一化后的配置
 */
function portRefs(config: Twin2dConfig): Twin2dPortRef[] {
  return config.edges
    .flatMap((edge, index) => [
      {
        nodeId: edge.from.nodeId,
        portId: edge.from.portId,
        at: `edges[${index}].from.portId`,
      },
      {
        nodeId: edge.to.nodeId,
        portId: edge.to.portId,
        at: `edges[${index}].to.portId`,
      },
    ])
    .filter((ref) => ref.portId !== '')
}

/**
 * 检查连线端点引用的端口是否在目标节点上存在。
 * @param config 归一化后的配置
 * @param styleFor 样式查询函数
 */
function danglingPorts(
  config: Twin2dConfig,
  styleFor: Twin2dStyleLookup,
): Twin2dIssue[] {
  const refs = portRefs(config)
  return config.nodes.flatMap((node) => {
    const style = styleFor(node.styleId)
    if (style === null) return []
    const known = portIdsOf(style, node)
    return refs
      .filter((ref) => ref.nodeId === node.id && !known.has(ref.portId))
      .map((ref) => ({
        level: 'error' as const,
        code: 'dangling-port' as const,
        message: `节点 ${node.id} 不存在端口 ${ref.portId}，该端点将自动朝向另一节点的中心。`,
        at: ref.at,
      }))
  })
}

/**
 * 收集作用域内的槽位引用，并补全为相对文档根的字段路径。
 * @param scope 样式或节点作用域
 * @param at 作用域在文档中的字段路径
 */
function scopedSlotRefs(scope: Twin2dSlotScope, at: string): Twin2dSlotRef[] {
  return twin2dSlotRefs(scope).map((ref) => ({
    key: ref.key,
    at: `${at}.${ref.at}`,
  }))
}

/**
 * 检查槽位引用是否均落在可用槽位集合内。
 * @param refs 槽位引用列表
 * @param keys 可用槽位标识集合
 */
function slotIssues(
  refs: readonly Twin2dSlotRef[],
  keys: ReadonlySet<string>,
): Twin2dIssue[] {
  return refs
    .filter((ref) => !keys.has(ref.key))
    .map((ref) => ({
      level: 'warn' as const,
      code: 'dangling-slot' as const,
      message: `未找到槽位 ${ref.key}，相应读数将显示为占位符。`,
      at: ref.at,
    }))
}

/**
 * 检查全部样式内部的槽位引用完整性。
 * @param config 归一化后的配置
 */
function styleSlotIssues(config: Twin2dConfig): Twin2dIssue[] {
  return config.styles.flatMap((style, index) => {
    const keys = new Set(style.slots.map((slot) => slot.key))
    const refs = scopedSlotRefs(twin2dStyleScope(style), `styles[${index}]`)
    return slotIssues(refs, keys)
  })
}

/**
 * 检查全部节点作用域内的槽位引用完整性。
 * @param config 归一化后的配置
 * @param styleFor 样式查询函数
 */
function nodeSlotIssues(
  config: Twin2dConfig,
  styleFor: Twin2dStyleLookup,
): Twin2dIssue[] {
  return config.nodes.flatMap((node, index) => {
    const style = styleFor(node.styleId)
    if (style === null) return []
    const keys = new Set([...style.slots, ...node.slots].map((s) => s.key))
    const refs = scopedSlotRefs(twin2dNodeScope(node), `nodes[${index}]`)
    return slotIssues(refs, keys)
  })
}

/**
 * 检查节点级补丁键是否都能对应到可寻址图元。
 * @param config 归一化后的配置
 * @param styleFor 样式查询函数
 */
function danglingPatchKeys(
  config: Twin2dConfig,
  styleFor: Twin2dStyleLookup,
): Twin2dIssue[] {
  return config.nodes.flatMap((node, index) => {
    const style = styleFor(node.styleId)
    if (style === null) return []
    const sites = [
      ...twin2dWalkPrims(style.prims, ''),
      ...twin2dWalkPrims(node.layers, ''),
    ]
    const ids = new Set(sites.map((site) => site.prim.id))
    return Object.keys(node.patch)
      .filter((key) => !ids.has(key))
      .map((key) => ({
        level: 'warn' as const,
        code: 'dangling-prim' as const,
        message: `图元树中不存在 ${key}，相关属性覆盖无法生效。`,
        at: `nodes[${index}].patch.${key}`,
      }))
  })
}

/**
 * 收集使用指定样式的节点所追加的全部图元标识。
 * @param config 归一化后的配置
 * @param styleId 目标样式标识
 */
function layerIdsOf(config: Twin2dConfig, styleId: string): Set<string> {
  const ids = new Set<string>()
  for (const node of config.nodes) {
    if (node.styleId !== styleId) continue
    for (const site of twin2dWalkPrims(node.layers, '')) ids.add(site.prim.id)
  }
  return ids
}

/**
 * 检查样式变体补丁键是否都能对应到可寻址图元。
 * @param config 归一化后的配置
 */
function danglingVariantKeys(config: Twin2dConfig): Twin2dIssue[] {
  return config.styles.flatMap((style, index) => {
    const own = twin2dWalkPrims(style.prims, '').map((site) => site.prim.id)
    const ids = new Set([...own, ...layerIdsOf(config, style.id)])
    return style.variants.flatMap((variant, slot) =>
      Object.keys(variant.patch)
        .filter((key) => !ids.has(key))
        .map((key) => ({
          level: 'warn' as const,
          code: 'dangling-variant-prim' as const,
          message: `图元树中不存在 ${key}，变体 ${variant.id} 的对应属性覆盖无法生效。`,
          at: `styles[${index}].variants[${slot}].patch.${key}`,
        })),
    )
  })
}

/**
 * 检查矢量图元引用的渐变标识是否在自身渐变列表中定义。
 * @param sites 全部图元落点
 */
function danglingGradients(sites: readonly Twin2dPrimSite[]): Twin2dIssue[] {
  return sites.flatMap((site) => {
    const prim = site.prim
    if (prim.kind !== 'vec' || prim.fill.kind !== 'gradient') return []
    const known = new Set(prim.gradients.map((item) => item.id))
    if (known.has(prim.fill.id)) return []
    return [
      {
        level: 'error' as const,
        code: 'dangling-gradient' as const,
        message: `当前图元未定义渐变 ${prim.fill.id}，对应填充无法生效。`,
        at: `${site.at}.fill.id`,
      },
    ]
  })
}

/**
 * 检查图标图元按名称引用的图标是否存在于图标库中。
 * @param sites 全部图元落点
 */
function danglingIconNames(sites: readonly Twin2dPrimSite[]): Twin2dIssue[] {
  return sites.flatMap((site) => {
    const prim = site.prim
    if (prim.kind !== 'ico' || prim.src.kind !== 'name') return []
    if (isIconName(prim.src.name)) return []
    return [
      {
        level: 'error' as const,
        code: 'dangling-icon-name' as const,
        message: `图标库中未找到 ${prim.src.name}，该图标无法显示。`,
        at: `${site.at}.src.name`,
      },
    ]
  })
}

/**
 * 判断坐标点是否超出画布边界。
 * @param point 待检测坐标点
 * @param width 画布宽度
 * @param height 画布高度
 */
function isOutsideCanvas(
  point: Twin2dWaypoint,
  width: number,
  height: number,
): boolean {
  return point.x < 0 || point.y < 0 || point.x > width || point.y > height
}

/**
 * 检查连线拐点是否落在画布范围之外。
 * @param config 归一化后的配置
 */
function outOfCanvasWaypoints(config: Twin2dConfig): Twin2dIssue[] {
  const { width, height } = config.canvas
  return config.edges.flatMap((edge, index) =>
    edge.waypoints
      .map((point, slot) => ({ point, slot }))
      .filter((ref) => isOutsideCanvas(ref.point, width, height))
      .map((ref) => ({
        level: 'warn' as const,
        code: 'waypoint-out-of-canvas' as const,
        message: `拐点 (${ref.point.x}, ${ref.point.y}) 超出 ${width}×${height} 的画布范围，部分连线将不可见。`,
        at: `edges[${index}].waypoints[${ref.slot}]`,
      })),
  )
}

/**
 * 检查节点包围盒是否完全位于画布范围之外。
 * @param config 归一化后的配置
 * @param styleFor 样式查询函数
 */
function outOfCanvasNodes(
  config: Twin2dConfig,
  styleFor: (id: string) => Twin2dNodeStyle | null,
): Twin2dIssue[] {
  const { width, height } = config.canvas
  return config.nodes.flatMap((node, index) => {
    const size = styleFor(node.styleId)?.size
    if (size === undefined) return []
    const w = node.w > 0 ? node.w : size.w
    const h = node.h > 0 ? node.h : size.h
    const outside =
      node.x >= width || node.y >= height || node.x + w <= 0 || node.y + h <= 0
    if (!outside) return []
    return [
      {
        level: 'warn' as const,
        code: 'node-out-of-canvas' as const,
        message: `节点位于 ${width}×${height} 的画布外，左上角坐标为 (${node.x}, ${node.y})，运行时不可见。`,
        at: `nodes[${index}]`,
      },
    ]
  })
}

/** 诊断入口的可选预置样式库配置。 */
export interface Twin2dIssueOptions {
  knownStyleIds?: ReadonlySet<string>
  styleOf?: (id: string) => Twin2dNodeStyle | null
}

/**
 * 汇总原始 2D 孪生图配置中的全部诊断问题。
 * @param raw 原始配置对象
 * @param options 可选的预置样式库注入配置
 */
export function collectTwin2dIssues(
  raw: unknown,
  options: Twin2dIssueOptions = {},
): Twin2dIssue[] {
  const config = normalizeTwin2dConfig(raw)
  const styleFor = styleResolver(config, options.styleOf ?? null)
  const known = new Set([
    ...config.styles.map((style) => style.id),
    ...(options.knownStyleIds ?? []),
  ])
  const sites = primSites(config)
  return [
    ...danglingStyles(config, known),
    ...danglingPorts(config, styleFor),
    ...styleSlotIssues(config),
    ...nodeSlotIssues(config, styleFor),
    ...danglingPatchKeys(config, styleFor),
    ...danglingVariantKeys(config),
    ...danglingGradients(sites),
    ...danglingIconNames(sites),
    ...outOfCanvasNodes(config, styleFor),
    ...outOfCanvasWaypoints(config),
    ...collectTwin2dDroppedIssues(raw, config),
  ]
}
