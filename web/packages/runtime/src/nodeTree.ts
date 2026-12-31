/**
 * @fileoverview 扁平节点表到渲染树视图的转换工具，提供节点分组定序、默认配置合并与弹窗子树裁剪功能。
 */
import type {
  BindingView,
  DashboardNodeView,
  ModuleManifest,
} from '@dt/contracts'
import { configDefaults } from '@dt/modules'

import type { NodeBox } from './dashboardGeometry'

/** 按模块类型获取模块清单的解析函数类型。 */
export type GetModuleManifest = (
  moduleType: string,
) => ModuleManifest | undefined

/** 渲染树视图中的节点结构。 */
export interface RuntimeNode {
  id: string
  moduleType: string
  /** 节点在当前层坐标系中的位置与尺寸。 */
  box: NodeBox
  zIndex: number
  isVisible: boolean
  /** 是否为可承载子节点的容器模块。 */
  isContainer: boolean
  /** 合并清单默认值后的节点配置。 */
  config: Record<string, unknown>
  bindings: readonly BindingView[]
  children: readonly RuntimeNode[]
}

/** 节点树构建结果。 */
export interface NodeTreeView {
  /** 排序后的顶层节点列表。 */
  roots: readonly RuntimeNode[]
  /** 未能挂载进树的孤立或成环节点标识列表。 */
  detachedIds: readonly string[]
}

/** 按父节点标识分组的节点映射类型。 */
type NodesByParent = Map<string | null, DashboardNodeView[]>

/**
 * 将模块清单默认值与节点配置合并，节点配置优先。
 * @param manifest 模块清单
 * @param config 节点配置对象
 */
export function resolveModuleConfig(
  manifest: ModuleManifest | undefined,
  config: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...configDefaults(manifest?.configSchema ?? []),
    ...(config ?? {}),
  }
}

/**
 * 将扁平节点列表构建为有序渲染树视图，并识别未挂载的节点。
 * @param nodes 大屏全部节点列表
 * @param getManifest 按模块类型获取清单的解析函数
 */
export function buildNodeTree(
  nodes: readonly DashboardNodeView[],
  getManifest?: GetModuleManifest,
): NodeTreeView {
  const byParent = groupByParent(nodes)
  const attached = new Set<string>()
  const roots = buildLevel(null, byParent, attached, getManifest)
  return {
    roots,
    detachedIds: nodes
      .map((node) => node.id)
      .filter((id) => !attached.has(id))
      .sort(),
  }
}

/**
 * 按父节点标识将节点分组并对组内节点进行排序。
 * @param nodes 扁平节点列表
 */
function groupByParent(nodes: readonly DashboardNodeView[]): NodesByParent {
  const byParent: NodesByParent = new Map()
  for (const node of nodes) {
    const bucket = byParent.get(node.parentId)
    if (bucket === undefined) byParent.set(node.parentId, [node])
    else bucket.push(node)
  }
  for (const bucket of byParent.values()) bucket.sort(byLayerOrder)
  return byParent
}

/**
 * 比较同层节点的渲染顺序，按层级值与标识升序排列。
 * @param left 左侧节点
 * @param right 右侧节点
 */
function byLayerOrder(
  left: DashboardNodeView,
  right: DashboardNodeView,
): number {
  return left.zIndex - right.zIndex || left.id.localeCompare(right.id)
}

/**
 * 递归构建指定父节点下的子节点列表并防止重复挂载。
 * @param parentId 父节点标识
 * @param byParent 按父节点分组的节点映射
 * @param attached 已挂载节点标识集合
 * @param getManifest 按模块类型获取清单的解析函数
 */
function buildLevel(
  parentId: string | null,
  byParent: NodesByParent,
  attached: Set<string>,
  getManifest: GetModuleManifest | undefined,
): RuntimeNode[] {
  const level: RuntimeNode[] = []
  for (const payload of byParent.get(parentId) ?? []) {
    if (attached.has(payload.id)) continue
    attached.add(payload.id)
    level.push(toRuntimeNode(payload, byParent, attached, getManifest))
  }
  return level
}

/**
 * 将节点视图对象转换为包含默认配置与子节点的运行时节点。
 * @param payload 原始节点视图对象
 * @param byParent 按父节点分组的节点映射
 * @param attached 已挂载节点标识集合
 * @param getManifest 按模块类型获取清单的解析函数
 */
function toRuntimeNode(
  payload: DashboardNodeView,
  byParent: NodesByParent,
  attached: Set<string>,
  getManifest: GetModuleManifest | undefined,
): RuntimeNode {
  const manifest = getManifest?.(payload.moduleType)
  return {
    id: payload.id,
    moduleType: payload.moduleType,
    box: { x: payload.x, y: payload.y, w: payload.w, h: payload.h },
    zIndex: payload.zIndex,
    isVisible: payload.isVisible,
    isContainer: manifest?.isContainer === true,
    config: resolveModuleConfig(manifest, payload.configJson),
    bindings: payload.bindings,
    children: buildLevel(payload.id, byParent, attached, getManifest),
  }
}

/**
 * 提取指定节点及其全部后代并生成以原点为起点的弹窗渲染子树。
 * @param nodes 大屏全部节点列表
 * @param rootId 弹窗目标根节点标识
 * @param getManifest 按模块类型获取清单的解析函数
 */
export function buildModalSubtree(
  nodes: readonly DashboardNodeView[],
  rootId: string,
  getManifest?: GetModuleManifest,
): readonly RuntimeNode[] {
  const root = nodes.find((node) => node.id === rootId)
  if (root === undefined) return []
  const wanted = new Set<string>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (node.parentId === null || wanted.has(node.id)) continue
      if (!wanted.has(node.parentId)) continue
      wanted.add(node.id)
      grew = true
    }
  }
  const subtree = nodes
    .filter((node) => wanted.has(node.id))
    .map((node) =>
      node.id === rootId
        ? { ...node, parentId: null, x: 0, y: 0, isVisible: true }
        : node,
    )
  return buildNodeTree(subtree, getManifest).roots
}
