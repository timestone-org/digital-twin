/** @fileoverview 编辑器文档的不可变纯操作集合，覆盖节点增删改、层序调整、配置与绑定管理及布局保存入参组装。 */
import type {
  BindingPayload,
  BindingView,
  ConfigField,
  DashboardNodePayload,
  DashboardNodeView,
  ModuleManifest,
} from '@dt/contracts'

import { fromBindingDetail, fromComputeSpec } from '@/api/dashboardWire'
import type { LayoutBindingInput, LayoutNodeInput } from '@/api/dashboard'
import { newClientUuid } from '@/api/idempotency'
import { readConfigAt, writeConfigAt, type ConfigPath } from './configPath'

const NEW_NODE_ORIGIN = { x: 80, y: 80 } // 新节点初始位置（设计像素）
const NEW_NODE_CASCADE_PX = 24 // 错开步长（设计像素）
const NEW_NODE_CASCADE_LIMIT = 12 // 单串最大错开数量
const NEW_NODE_WRAP_PX = 160 // 换行串水平间距（设计像素）
const NEW_NODE_WRAP_LIMIT = 5 // 错开串数上限

/** 节点几何的可改部分。 */
export interface NodeGeometry {
  x: number
  y: number
  w: number
  h: number
}

/** 几何的一个维度键，属性面板单维输入的撤销合并键按它细分。 */
export type GeometryDimension = keyof NodeGeometry

/** 节点在同层兄弟里排第几；`index` 越大越靠上。 */
export interface LayerPosition {
  index: number
  total: number
}

const GEOMETRY_LIMIT_PX = 100000 // 坐标与边长绝对值上限（设计像素）

const MIN_SIDE_PX = 1 // 最小边长（设计像素）

/**
 * 将数值取整并夹取至指定闭区间，非有限数按 0 处理。
 * @param value 待夹取的数值
 * @param low 下界
 * @param high 上界
 */
function clampTo(value: number, low: number, high: number): number {
  const finite = Number.isFinite(value) ? Math.round(value) : 0
  return Math.min(high, Math.max(low, finite))
}

/**
 * 将节点几何参数规整为合法整数范围。
 * @param geometry 待规整的节点几何
 */
export function normalizeGeometry(geometry: NodeGeometry): NodeGeometry {
  return {
    x: clampTo(geometry.x, -GEOMETRY_LIMIT_PX, GEOMETRY_LIMIT_PX),
    y: clampTo(geometry.y, -GEOMETRY_LIMIT_PX, GEOMETRY_LIMIT_PX),
    w: clampTo(geometry.w, MIN_SIDE_PX, GEOMETRY_LIMIT_PX),
    h: clampTo(geometry.h, MIN_SIDE_PX, GEOMETRY_LIMIT_PX),
  }
}

/**
 * 判断节点当前几何与目标几何是否完全一致。
 * @param node 目标节点
 * @param next 比较的几何值
 */
function isSameGeometry(
  node: DashboardNodePayload,
  next: NodeGeometry,
): boolean {
  return (
    node.x === next.x &&
    node.y === next.y &&
    node.w === next.w &&
    node.h === next.h
  )
}

/** 生成本地草稿节点使用的 ISO 时间戳。 */
function draftMoment(): string {
  return new Date().toISOString()
}

/**
 * 创建一个新节点草稿。
 * @param input 新建节点所需的大屏、清单、父节点与层序信息
 */
export function createNode(input: {
  dashboardId: string
  manifest: ModuleManifest
  parentId: string | null
  siblingCount: number
  zIndex: number
}): DashboardNodePayload {
  const step =
    (input.siblingCount % NEW_NODE_CASCADE_LIMIT) * NEW_NODE_CASCADE_PX
  const wrap =
    (Math.floor(input.siblingCount / NEW_NODE_CASCADE_LIMIT) %
      NEW_NODE_WRAP_LIMIT) *
    NEW_NODE_WRAP_PX
  const moment = draftMoment()
  return {
    id: newClientUuid(),
    dashboardId: input.dashboardId,
    parentId: input.parentId,
    clientKey: null,
    moduleType: input.manifest.type,
    x: NEW_NODE_ORIGIN.x + step + wrap,
    y: NEW_NODE_ORIGIN.y + step,
    w: input.manifest.defaultSize.width,
    h: input.manifest.defaultSize.height,
    zIndex: input.zIndex,
    isVisible: true,
    configJson: structuredClone(input.manifest.defaultConfig ?? {}),
    createdAt: moment,
    updatedAt: moment,
    bindings: [],
  }
}

/**
 * 计算指定父层下的下一个可用层级序号。
 * @param nodes 全量节点列表
 * @param parentId 目标父节点标识
 */
export function nextZIndex(
  nodes: readonly DashboardNodePayload[],
  parentId: string | null,
): number {
  const siblings = nodes.filter((node) => node.parentId === parentId)
  return siblings.reduce((top, node) => Math.max(top, node.zIndex + 1), 0)
}

/**
 * 统计指定父层下的子节点数量。
 * @param nodes 全量节点列表
 * @param parentId 目标父节点标识
 */
export function siblingCount(
  nodes: readonly DashboardNodePayload[],
  parentId: string | null,
): number {
  return nodes.filter((node) => node.parentId === parentId).length
}

/**
 * 查找指定节点的模块类型，未找到时返回空串。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function moduleTypeOf(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): string {
  return nodes.find((node) => node.id === nodeId)?.moduleType ?? ''
}

/**
 * 收集指定节点及其全部后代节点的标识列表。
 * @param nodes 全量节点列表
 * @param rootId 子树根节点标识
 */
export function subtreeIds(
  nodes: readonly DashboardNodePayload[],
  rootId: string,
): readonly string[] {
  const found = new Set<string>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (node.parentId === null || found.has(node.id)) continue
      if (!found.has(node.parentId)) continue
      found.add(node.id)
      grew = true
    }
  }
  return [...found]
}

/**
 * 从选中集中筛选出不包含被选中祖先的最上层节点标识。
 * @param nodes 全量节点列表
 * @param selectedIds 选中节点标识列表
 */
export function topMostIds(
  nodes: readonly DashboardNodePayload[],
  selectedIds: readonly string[],
): readonly string[] {
  const selected = new Set(selectedIds)
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  return selectedIds.filter((id) => {
    let cursor = byId.get(id)?.parentId ?? null
    while (cursor !== null) {
      if (selected.has(cursor)) return false
      cursor = byId.get(cursor)?.parentId ?? null
    }
    return true
  })
}

/**
 * 删除指定节点及其完整子树。
 * @param nodes 全量节点列表
 * @param rootId 待删除的子树根节点标识
 */
export function removeSubtree(
  nodes: readonly DashboardNodePayload[],
  rootId: string,
): DashboardNodePayload[] {
  const doomed = new Set(subtreeIds(nodes, rootId))
  return nodes.filter((node) => !doomed.has(node.id))
}

/**
 * 替换节点列表中指定标识的节点。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param change 节点转换函数
 */
function replaceNode(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  change: (node: DashboardNodePayload) => DashboardNodePayload,
): DashboardNodePayload[] {
  return nodes.map((node) => (node.id === nodeId ? change(node) : node))
}

/**
 * 更新指定节点的几何参数，无变化时保持原节点引用。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param geometry 新的几何参数
 */
export function setGeometry(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  geometry: NodeGeometry,
): DashboardNodePayload[] {
  const next = normalizeGeometry(geometry)
  return replaceNode(nodes, nodeId, (node) =>
    isSameGeometry(node, next) ? node : { ...node, ...next },
  )
}

/**
 * 设置指定节点的可见性。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param isVisible 是否可见
 */
export function setVisible(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  isVisible: boolean,
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => ({ ...node, isVisible }))
}

/**
 * 批量设置多个节点的可见性。
 * @param nodes 全量节点列表
 * @param ids 目标节点标识列表
 * @param isVisible 是否可见
 */
export function setVisibleBatch(
  nodes: readonly DashboardNodePayload[],
  ids: readonly string[],
  isVisible: boolean,
): DashboardNodePayload[] {
  const wanted = new Set(ids)
  return nodes.map((node) =>
    !wanted.has(node.id) || node.isVisible === isVisible
      ? node
      : { ...node, isVisible },
  )
}

/**
 * 批量更新多个节点的几何参数，无变化的节点保持原引用。
 * @param nodes 全量节点列表
 * @param changes 节点标识到新几何参数的映射
 */
export function setGeometryBatch(
  nodes: readonly DashboardNodePayload[],
  changes: ReadonlyMap<string, NodeGeometry>,
): DashboardNodePayload[] {
  return nodes.map((node) => {
    const change = changes.get(node.id)
    if (change === undefined) return node
    const next = normalizeGeometry(change)
    return isSameGeometry(node, next) ? node : { ...node, ...next }
  })
}

/**
 * 获取同层兄弟节点按层序从底到顶排列的标识列表。
 * @param nodes 全量节点列表
 * @param parentId 父节点标识
 */
function siblingOrder(
  nodes: readonly DashboardNodePayload[],
  parentId: string | null,
): string[] {
  return nodes
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id))
    .map((node) => node.id)
}

/**
 * 重新编排同层兄弟节点的连续层级序号。
 * @param nodes 全量节点列表
 * @param parentId 父节点标识
 * @param placed 可选的指定重排节点及目标位置
 */
function rerankSiblings(
  nodes: readonly DashboardNodePayload[],
  parentId: string | null,
  placed?: { nodeId: string; at: 'front' | 'back' | number },
): DashboardNodePayload[] {
  let order = siblingOrder(nodes, parentId)
  if (placed !== undefined) {
    order = order.filter((id) => id !== placed.nodeId)
    if (placed.at === 'front') order.push(placed.nodeId)
    else if (placed.at === 'back') order.unshift(placed.nodeId)
    else
      order.splice(
        Math.max(0, Math.min(placed.at, order.length)),
        0,
        placed.nodeId,
      )
  }
  const zOf = new Map(order.map((id, index) => [id, index] as const))
  return nodes.map((node) => {
    const z = zOf.get(node.id)
    return z === undefined || node.zIndex === z ? node : { ...node, zIndex: z }
  })
}

/**
 * 将指定节点移至同层最顶部。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function bringToFront(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): DashboardNodePayload[] {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return [...nodes]
  return rerankSiblings(nodes, node.parentId, { nodeId, at: 'front' })
}

/**
 * 将指定节点移至同层最底部。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function sendToBack(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): DashboardNodePayload[] {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return [...nodes]
  return rerankSiblings(nodes, node.parentId, { nodeId, at: 'back' })
}

/**
 * 获取指定节点在同层中的层序位置，不存在时返回 null。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function layerPositionOf(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): LayerPosition | null {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return null
  const order = siblingOrder(nodes, node.parentId)
  return { index: order.indexOf(nodeId), total: order.length }
}

/**
 * 将指定节点与相邻兄弟交换层序位置。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param step 移动步长，1 为上移一层，-1 为下移一层
 */
function stepLayer(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  step: 1 | -1,
): DashboardNodePayload[] {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return [...nodes]
  const order = siblingOrder(nodes, node.parentId)
  const at = order.indexOf(nodeId) + step
  if (at < 0 || at >= order.length) return [...nodes]
  return rerankSiblings(nodes, node.parentId, { nodeId, at })
}

/**
 * 将指定节点上移一层。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function bringForward(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): DashboardNodePayload[] {
  return stepLayer(nodes, nodeId, 1)
}

/**
 * 将指定节点下移一层。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 */
export function sendBackward(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): DashboardNodePayload[] {
  return stepLayer(nodes, nodeId, -1)
}

/**
 * 将指定节点移动到新父层或同层新位置，禁止移入自身子树。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param newParentId 目标父节点标识
 * @param at 目标层内的插入索引，缺省置于顶部
 */
export function moveNode(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  newParentId: string | null,
  at?: number,
): DashboardNodePayload[] {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return [...nodes]
  if (newParentId !== null && subtreeIds(nodes, nodeId).includes(newParentId)) {
    return [...nodes]
  }
  const oldParentId = node.parentId
  const reparented = replaceNode(nodes, nodeId, (item) => ({
    ...item,
    parentId: newParentId,
  }))
  const placedTarget = rerankSiblings(reparented, newParentId, {
    nodeId,
    at: at ?? 'front',
  })
  return oldParentId === newParentId
    ? placedTarget
    : rerankSiblings(placedTarget, oldParentId)
}

/**
 * 按配置路径更新指定节点的配置值。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param path 配置字段路径
 * @param value 新的配置值
 */
export function setConfigValue(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  path: ConfigPath,
  value: unknown,
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => ({
    ...node,
    configJson: writeConfigAt(node.configJson, path, value),
  }))
}

/**
 * 批量按配置路径更新多个节点的配置值，值未变时保留原节点引用。
 * @param nodes 全量节点列表
 * @param ids 目标节点标识列表
 * @param path 配置字段路径
 * @param value 新的配置值
 * @param fields 可选的配置字段定义列表
 */
export function setConfigValueBatch(
  nodes: readonly DashboardNodePayload[],
  ids: readonly string[],
  path: ConfigPath,
  value: unknown,
  fields?: readonly ConfigField[],
): DashboardNodePayload[] {
  const wanted = new Set(ids)
  return nodes.map((node) => {
    if (!wanted.has(node.id)) return node
    if (Object.is(readConfigAt(node.configJson, path, fields), value))
      return node
    return {
      ...node,
      configJson: writeConfigAt(node.configJson, path, value, fields),
    }
  })
}

/**
 * 批量将补丁浅合并至多个节点的配置对象中。
 * @param nodes 全量节点列表
 * @param ids 目标节点标识列表
 * @param patch 待合并的配置键值补丁
 */
export function mergeConfigBatch(
  nodes: readonly DashboardNodePayload[],
  ids: readonly string[],
  patch: Record<string, unknown>,
): DashboardNodePayload[] {
  const wanted = new Set(ids)
  return nodes.map((node) =>
    wanted.has(node.id)
      ? { ...node, configJson: { ...node.configJson, ...patch } }
      : node,
  )
}

/**
 * 整体替换指定节点的配置对象。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param config 新的配置对象
 */
export function setConfig(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  config: Record<string, unknown>,
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => ({
    ...node,
    configJson: config,
  }))
}

/**
 * 创建一个静态来源的空白绑定草稿。
 * @param nodeId 所属节点标识
 * @param fieldKey 绑定的字段键名
 */
export function createBinding(
  nodeId: string,
  fieldKey: string,
): BindingPayload {
  const moment = draftMoment()
  return {
    id: newClientUuid(),
    nodeId,
    fieldKey,
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: moment,
    updatedAt: moment,
  }
}

/**
 * 写入或替换节点上同字段键的绑定，并保留既有绑定标识。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param binding 待写入的绑定对象
 */
export function upsertBinding(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  binding: BindingPayload,
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => {
    const existing = node.bindings.find(
      (item) => item.fieldKey === binding.fieldKey,
    )
    const merged: BindingPayload =
      existing === undefined ? binding : { ...binding, id: existing.id }
    const kept = node.bindings.filter(
      (item) => item.fieldKey !== binding.fieldKey,
    )
    return { ...node, bindings: sortBindings([...kept, merged]) }
  })
}

/**
 * 整体替换指定节点的绑定列表。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param bindings 新的绑定列表
 */
export function setBindings(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  bindings: readonly BindingPayload[],
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => ({
    ...node,
    bindings: sortBindings([...bindings]),
  }))
}

/**
 * 移除节点上指定字段键的绑定。
 * @param nodes 全量节点列表
 * @param nodeId 目标节点标识
 * @param fieldKey 待移除的字段键名
 */
export function removeBinding(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
  fieldKey: string,
): DashboardNodePayload[] {
  return replaceNode(nodes, nodeId, (node) => ({
    ...node,
    bindings: node.bindings.filter((item) => item.fieldKey !== fieldKey),
  }))
}

/**
 * 按字段键与标识对绑定列表进行稳定排序。
 * @param bindings 待排序的绑定列表
 */
export function sortBindings(
  bindings: readonly BindingPayload[],
): BindingPayload[] {
  return [...bindings].sort(
    (left, right) =>
      left.fieldKey.localeCompare(right.fieldKey) ||
      left.id.localeCompare(right.id),
  )
}

/**
 * 判断两份节点列表是否长度相同且逐项引用一致。
 * @param next 新的节点列表
 * @param current 当前节点列表
 */
export function isSameNodeList(
  next: readonly DashboardNodePayload[],
  current: readonly DashboardNodePayload[],
): boolean {
  return (
    next.length === current.length &&
    next.every((node, at) => node === current[at])
  )
}

/**
 * 按父节点标识、层序与节点标识对节点列表进行稳定排序。
 * @param nodes 待排序的节点列表
 */
export function sortNodes(
  nodes: readonly DashboardNodePayload[],
): DashboardNodePayload[] {
  return [...nodes].sort(
    (left, right) =>
      (left.parentId ?? '').localeCompare(right.parentId ?? '') ||
      left.zIndex - right.zIndex ||
      left.id.localeCompare(right.id),
  )
}

/**
 * 将绑定载荷转换为布局保存接口入参。
 * @param binding 绑定载荷对象
 */
function toBindingInput(binding: BindingPayload): LayoutBindingInput {
  return {
    id: binding.id,
    field_key: binding.fieldKey,
    source_kind: binding.sourceKind,
    node_key: binding.nodeKey,
    static_value_json: binding.staticValueJson,
    compute_json: fromComputeSpec(binding.computeJson),
    detail_json:
      binding.detailJson === null
        ? null
        : fromBindingDetail(binding.detailJson),
    transform_json: binding.transformJson,
  }
}

/**
 * 将节点列表组装为排序后的布局保存接口入参。
 * @param nodes 当前草稿的全部节点
 */
export function toLayoutInput(
  nodes: readonly DashboardNodePayload[],
): LayoutNodeInput[] {
  return sortNodes(nodes).map((node) => ({
    id: node.id,
    parent_id: node.parentId,
    client_key: node.clientKey,
    module_type: node.moduleType,
    x: node.x,
    y: node.y,
    w: node.w,
    h: node.h,
    z_index: node.zIndex,
    is_visible: node.isVisible,
    config_json: node.configJson,
    bindings: node.bindings.map(toBindingInput),
  }))
}

/**
 * 提取绑定列表中去重且排序后的全部 OPC UA 点位键。
 * @param bindings 绑定视图列表
 */
export function boundPointKeysOf(
  bindings: readonly BindingView[],
): readonly string[] {
  const keys = new Set<string>()
  for (const binding of bindings) {
    if (binding.sourceKind === 'opcua' && binding.nodeKey !== null) {
      keys.add(binding.nodeKey)
    }
  }
  return [...keys].sort()
}

/**
 * 提取节点列表中去重且排序后的全部 OPC UA 点位键。
 * @param nodes 包含绑定列表的节点集合
 */
export function boundPointKeys(
  nodes: readonly Pick<DashboardNodeView, 'bindings'>[],
): readonly string[] {
  return boundPointKeysOf(nodes.flatMap((node) => node.bindings))
}
