/** @fileoverview 大屏编辑器节点剪贴板的序列化、跨标签页读写与粘贴重建工具。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  InteractionAction,
  InteractionEventName,
  InteractionRule,
} from '@dt/contracts'

import { newClientUuid } from '@/api/idempotency'
import { topMostIds } from './editorDoc'

/** 剪贴板中的单条绑定数据。 */
export interface ClipboardBinding {
  fieldKey: string
  sourceKind: BindingPayload['sourceKind']
  nodeKey: string | null
  staticValueJson: BindingPayload['staticValueJson']
  computeJson: BindingPayload['computeJson']
  detailJson: BindingPayload['detailJson']
  transformJson: BindingPayload['transformJson']
}

/** 剪贴板中的单个节点数据。 */
export interface ClipboardNode {
  moduleType: string
  x: number
  y: number
  w: number
  h: number
  isVisible: boolean
  configJson: Record<string, unknown>
  bindings: ClipboardBinding[]
  ck: string
  parentCk: string | null
}

/** 剪贴板中的单条联动规则数据。 */
export interface ClipboardRule {
  sourceCk: string
  event: InteractionEventName
  /** 使用局部键引用的联动动作。 */
  action: InteractionAction
}

const CLIPBOARD_VERSION = 2 // 剪贴板载荷版本号

/** 剪贴板完整载荷结构。 */
export interface ClipboardPayload {
  version: typeof CLIPBOARD_VERSION
  /** 复制时间戳（毫秒）。 */
  stampMs: number
  nodes: ClipboardNode[]
  rules: ClipboardRule[]
}

/** 构建剪贴板载荷的结果与丢弃规则统计。 */
export interface ClipboardDraft {
  payload: ClipboardPayload
  droppedRules: number
}

const STORAGE_KEY = 'dt.editor.clipboard' // 剪贴板本地存储键名
const PASTE_OFFSET_PX = 16 // 每次粘贴累加的偏移像素

let memory: ClipboardPayload | null = null
let pasteSeq = 0

/**
 * 深拷贝 JSON 可序列化的值。
 * @param value 待拷贝的值
 */
function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 将节点绑定序列化为剪贴板绑定结构。
 * @param binding 原始绑定对象
 */
function packBinding(binding: BindingPayload): ClipboardBinding {
  return {
    fieldKey: binding.fieldKey,
    sourceKind: binding.sourceKind,
    nodeKey: binding.nodeKey,
    staticValueJson: jsonClone(binding.staticValueJson),
    computeJson: jsonClone(binding.computeJson),
    detailJson: jsonClone(binding.detailJson),
    transformJson: jsonClone(binding.transformJson),
  }
}

/**
 * 按映射函数重写联动动作中的节点引用，无有效目标时返回 null。
 * @param action 原始联动动作
 * @param map 节点标识映射函数
 */
function remapAction(
  action: InteractionAction,
  map: (nodeId: string) => string | null,
): InteractionAction | null {
  /**
   * 映射并过滤有效的目标节点标识。
   * @param ids 待映射的节点标识列表
   */
  const pick = (ids: readonly string[]): string[] =>
    ids.map(map).filter((id): id is string => id !== null)
  if (
    action.type === 'show' ||
    action.type === 'hide' ||
    action.type === 'toggle'
  ) {
    const targets = pick(action.targets)
    return targets.length === 0 ? null : { type: action.type, targets }
  }
  if (action.type === 'setActive') {
    const groups = action.groups
      .map((group) => ({ value: group.value, targets: pick(group.targets) }))
      .filter((group) => group.targets.length > 0)
    return groups.length === 0 ? null : { type: 'setActive', groups }
  }
  if (action.type === 'openModal') {
    const target = map(action.target)
    return target === null ? null : { ...action, target }
  }
  return action
}

/**
 * 筛选并打包源节点与目标节点均在复制范围内的联动规则。
 * @param rules 大屏联动规则列表
 * @param inScope 复制范围内的节点标识集合
 */
function packRules(
  rules: readonly InteractionRule[],
  inScope: ReadonlySet<string>,
): { rules: ClipboardRule[]; dropped: number } {
  const out: ClipboardRule[] = []
  let dropped = 0
  for (const rule of rules) {
    if (!inScope.has(rule.source.nodeId)) continue
    const action = remapAction(rule.action, (nodeId) =>
      inScope.has(nodeId) ? nodeId : null,
    )
    if (action === null) {
      dropped += 1
      continue
    }
    out.push({
      sourceCk: rule.source.nodeId,
      event: rule.source.event,
      action: jsonClone(action),
    })
  }
  return { rules: out, dropped }
}

/**
 * 摊平并打包待复制的根节点及其完整子树。
 * @param nodes 全量节点列表
 * @param roots 待复制的顶层根节点列表
 */
function packNodes(
  nodes: readonly DashboardNodePayload[],
  roots: readonly DashboardNodePayload[],
): ClipboardNode[] {
  const out: ClipboardNode[] = []
  const seen = new Set<string>()
  const queue: { node: DashboardNodePayload; parentCk: string | null }[] =
    roots.map((node) => ({ node, parentCk: null }))
  while (queue.length > 0) {
    const entry = queue.shift()
    if (entry === undefined || seen.has(entry.node.id)) continue
    seen.add(entry.node.id)
    out.push({
      moduleType: entry.node.moduleType,
      x: entry.node.x,
      y: entry.node.y,
      w: entry.node.w,
      h: entry.node.h,
      isVisible: entry.node.isVisible,
      configJson: jsonClone(entry.node.configJson),
      bindings: entry.node.bindings.map(packBinding),
      ck: entry.node.id,
      parentCk: entry.parentCk,
    })
    for (const child of nodes) {
      if (child.parentId === entry.node.id) {
        queue.push({ node: child, parentCk: entry.node.id })
      }
    }
  }
  return out
}

/**
 * 根据选中节点构建剪贴板载荷与闭合联动规则，无有效根节点时返回 null。
 * @param nodes 全量节点列表
 * @param selectedIds 当前选中的节点标识列表
 * @param isRegionType 判断模块类型是否为钉位区域单例
 * @param rules 当前大屏的联动规则列表
 */
export function buildClipboardPayload(
  nodes: readonly DashboardNodePayload[],
  selectedIds: readonly string[],
  isRegionType: (moduleType: string) => boolean,
  rules: readonly InteractionRule[],
): ClipboardDraft | null {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const roots = topMostIds(nodes, selectedIds)
    .map((id) => byId.get(id))
    .filter(
      (node): node is DashboardNodePayload =>
        node !== undefined && !isRegionType(node.moduleType),
    )
  if (roots.length === 0) return null

  const packed = packNodes(nodes, roots)
  const carried = packRules(rules, new Set(packed.map((item) => item.ck)))
  return {
    payload: {
      version: CLIPBOARD_VERSION,
      stampMs: Date.now(),
      nodes: packed,
      rules: carried.rules,
    },
    droppedRules: carried.dropped,
  }
}

/**
 * 更新内存剪贴板载荷并重置粘贴偏移计数。
 * @param payload 新的剪贴板载荷
 */
function adopt(payload: ClipboardPayload): void {
  memory = payload
  pasteSeq = 0
}

/**
 * 将载荷写入剪贴板并尝试同步至本地存储。
 * @param payload 待写入的剪贴板载荷
 */
export function writeClipboard(payload: ClipboardPayload): void {
  adopt(payload)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 校验未知值是否为合法的剪贴板载荷结构。
 * @param value 待校验的值
 */
function isPayload(value: unknown): value is ClipboardPayload {
  if (typeof value !== 'object' || value === null) return false
  const shape = value as Partial<ClipboardPayload>
  return (
    shape.version === CLIPBOARD_VERSION &&
    typeof shape.stampMs === 'number' &&
    Array.isArray(shape.nodes) &&
    shape.nodes.length > 0 &&
    Array.isArray(shape.rules)
  )
}

/** 从本地存储读取并校验剪贴板载荷，不可用时返回 null。 */
function stored(): ClipboardPayload | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    return isPayload(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 读取最新的剪贴板载荷，无可用载荷时返回 null。 */
export function readClipboard(): ClipboardPayload | null {
  const outside = stored()
  if (
    outside !== null &&
    (memory === null || outside.stampMs > memory.stampMs)
  ) {
    adopt(outside)
  }
  return memory
}

/** 递增并返回下一次粘贴使用的偏移像素。 */
export function nextPasteOffset(): number {
  pasteSeq += 1
  return pasteSeq * PASTE_OFFSET_PX
}

/** 清空剪贴板状态与本地存储记录。 */
export function __resetClipboard(): void {
  memory = null
  pasteSeq = 0
  try {
    localStorage.removeItem(STORAGE_KEY)
    // eslint-disable-next-line no-empty
  } catch {}
}

/** 一次粘贴操作返回的节点列表、新建节点标识与重建规则。 */
export interface PasteResult {
  nodes: DashboardNodePayload[]
  pastedIds: readonly string[]
  rules: InteractionRule[]
}

/** 生成新建草稿节点使用的 ISO 时间戳。 */
function draftMoment(): string {
  return new Date().toISOString()
}

/**
 * 克隆剪贴板绑定并赋予新的标识与归属节点。
 * @param binding 剪贴板绑定数据
 * @param nodeId 归属的新节点标识
 * @param moment 草稿时间戳
 */
function cloneBinding(
  binding: ClipboardBinding,
  nodeId: string,
  moment: string,
): BindingPayload {
  return {
    id: newClientUuid(),
    nodeId,
    fieldKey: binding.fieldKey,
    sourceKind: binding.sourceKind,
    nodeKey: binding.nodeKey,
    staticValueJson: jsonClone(binding.staticValueJson),
    computeJson: jsonClone(binding.computeJson),
    detailJson: jsonClone(binding.detailJson),
    transformJson: jsonClone(binding.transformJson),
    createdAt: moment,
    updatedAt: moment,
  }
}

/**
 * 解析粘贴节点的新父节点标识。
 * @param item 剪贴板节点数据
 * @param idOf 局部键到新节点标识的映射
 * @param targetParentId 粘贴目标父节点标识
 */
function parentIdOf(
  item: ClipboardNode,
  idOf: ReadonlyMap<string, string>,
  targetParentId: string | null,
): string | null {
  if (item.parentCk === null) return targetParentId
  return idOf.get(item.parentCk) ?? targetParentId
}

/**
 * 将剪贴板节点重建为新的画布节点。
 * @param input 重建节点所需的载荷与上下文参数
 */
function rebuildNode(input: {
  item: ClipboardNode
  id: string
  dashboardId: string
  parentId: string | null
  isRoot: boolean
  offset: number
  zIndex: number
  moment: string
}): DashboardNodePayload {
  const { item, id, isRoot, moment } = input
  return {
    id,
    dashboardId: input.dashboardId,
    parentId: input.parentId,
    clientKey: null,
    moduleType: item.moduleType,
    x: isRoot ? item.x + input.offset : item.x,
    y: isRoot ? item.y + input.offset : item.y,
    w: item.w,
    h: item.h,
    zIndex: input.zIndex,
    isVisible: item.isVisible,
    configJson: jsonClone(item.configJson),
    bindings: item.bindings.map((binding) => cloneBinding(binding, id, moment)),
    createdAt: moment,
    updatedAt: moment,
  }
}

/**
 * 按新节点标识映射重建剪贴板中的联动规则。
 * @param packed 剪贴板规则列表
 * @param idOf 局部键到新节点标识的映射
 */
function rebuildRules(
  packed: readonly ClipboardRule[],
  idOf: ReadonlyMap<string, string>,
): InteractionRule[] {
  const out: InteractionRule[] = []
  for (const rule of packed) {
    const nodeId = idOf.get(rule.sourceCk)
    if (nodeId === undefined) continue
    const action = remapAction(rule.action, (ck) => idOf.get(ck) ?? null)
    if (action === null) continue
    out.push({
      id: newClientUuid(),
      source: { nodeId, event: rule.event },
      action,
    })
  }
  return out
}

/**
 * 将剪贴板载荷粘贴进节点表并返回新建节点与重建联动规则。
 * @param input 粘贴操作所需的现有节点、剪贴板载荷与目标层信息
 */
export function pasteNodes(input: {
  nodes: readonly DashboardNodePayload[]
  payload: ClipboardPayload
  dashboardId: string
  targetParentId: string | null
  offset: number
  zIndexStart: number
}): PasteResult {
  const idOf = new Map<string, string>()
  for (const item of input.payload.nodes) {
    idOf.set(item.ck, newClientUuid())
  }
  const moment = draftMoment()
  let rootZ = input.zIndexStart
  const childZ = new Map<string, number>()
  /**
   * 分配指定父节点下的下一个子节点层级序号。
   * @param parentId 父节点标识
   */
  const nextChildZ = (parentId: string): number => {
    const z = childZ.get(parentId) ?? 0
    childZ.set(parentId, z + 1)
    return z
  }
  const created: DashboardNodePayload[] = []
  for (const item of input.payload.nodes) {
    const id = idOf.get(item.ck)
    if (id === undefined) continue
    const isRoot = item.parentCk === null
    const parentId = parentIdOf(item, idOf, input.targetParentId)
    created.push(
      rebuildNode({
        item,
        id,
        dashboardId: input.dashboardId,
        parentId,
        isRoot,
        offset: input.offset,
        zIndex: isRoot ? rootZ++ : nextChildZ(parentId ?? ''),
        moment,
      }),
    )
  }
  return {
    nodes: [...input.nodes, ...created],
    pastedIds: created
      .filter((node) => node.parentId === input.targetParentId)
      .map((node) => node.id),
    rules: rebuildRules(input.payload.rules, idOf),
  }
}
