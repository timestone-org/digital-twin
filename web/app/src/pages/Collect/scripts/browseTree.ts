/** @fileoverview 地址空间浏览树的状态构建、节点查找、勾选汇总与点位编码建议。 */
import type {
  CollectBrowseItem,
  CollectDataType,
  CollectSubtreeItem,
} from '@dt/contracts'

/** 地址空间浏览树节点。 */
export interface TreeNode {
  address: string
  name: string
  hasChildren: boolean
  isVariable: boolean
  /** 节点数据类型；未读取到时为 null。 */
  dataType: CollectDataType | null
  /** 已加载的子节点列表；尚未加载时为 null。 */
  children: TreeNode[] | null
  nextToken: string | null
  isIncomplete: boolean
  /** 节点当前是否处于展开状态。 */
  isOpen: boolean
  isLoading: boolean
  error: string | null
}

/** 节点的勾选状态（未选、部分选中、全选）。 */
export type NodeSelection = 'none' | 'some' | 'all'

/**
 * 将浏览结果列表转换为树节点列表。
 * @param items 浏览返回的节点项列表
 */
export function toNodes(items: readonly CollectBrowseItem[]): TreeNode[] {
  return items.map(toNode)
}

/**
 * 将单条浏览项转换为树节点。
 * @param item 单条浏览项
 */
function toNode(item: CollectBrowseItem): TreeNode {
  return {
    address: item.address,
    name: item.name,
    hasChildren: item.has_children,
    isVariable: item.is_variable,
    dataType: item.data_type,
    children: null,
    nextToken: null,
    isIncomplete: false,
    isOpen: false,
    isLoading: false,
    error: null,
  }
}

/**
 * 将子树遍历结果挂载到指定根节点下，保留已有节点的展开与勾选身份。
 * @param root 目标子树根节点
 * @param items 平铺的子树节点列表
 * @param isWhole 本次遍历是否已完整覆盖整棵子树
 */
export function graftSubtree(
  root: TreeNode,
  items: readonly CollectSubtreeItem[],
  isWhole: boolean,
): void {
  const byParent = new Map<string, CollectSubtreeItem[]>()
  for (const item of items) {
    if (item.parent === null) continue
    const siblings = byParent.get(item.parent)
    if (siblings === undefined) byParent.set(item.parent, [item])
    else siblings.push(item)
  }
  attach(root, byParent, isWhole)
}

/**
 * 挂载指定节点的子层数据。
 * @param node 当前挂载的目标节点
 * @param byParent 按父地址分组的子节点列表
 * @param isWhole 子树是否已完整遍历
 */
function attach(
  node: TreeNode,
  byParent: ReadonlyMap<string, readonly CollectSubtreeItem[]>,
  isWhole: boolean,
): void {
  const items = byParent.get(node.address)
  if (items === undefined) {
    completeEmptyNode(node, isWhole)
    return
  }
  const kept = new Map((node.children ?? []).map((one) => [one.address, one]))
  const wasComplete = hasCompleteChildren(node)
  const received = items.map((item) => kept.get(item.address) ?? toNode(item))
  const children = isWhole
    ? received
    : mergeNodes(node.children ?? [], received)
  node.isIncomplete = !isWhole && !wasComplete && node.nextToken === null
  if (isWhole) node.nextToken = null
  node.children = children
  node.hasChildren = true
  for (const child of children) attach(child, byParent, isWhole)
}

/**
 * 判断节点的子层是否已完整加载。
 * @param node 待检查的树节点
 */
function hasCompleteChildren(node: TreeNode): boolean {
  return node.children !== null && node.nextToken === null && !node.isIncomplete
}

/**
 * 在完整遍历未返回子节点时将非变量节点标记为无子节点。
 * @param node 待更新的树节点
 * @param isWhole 子树是否已完整遍历
 */
function completeEmptyNode(node: TreeNode, isWhole: boolean): void {
  if (!isWhole || node.isVariable) return
  node.children = []
  node.hasChildren = false
  node.nextToken = null
  node.isIncomplete = false
}

/**
 * 合并续页节点列表并保留已有节点对象身份。
 * @param current 当前已存在的节点列表
 * @param received 新获取的节点列表
 */
export function mergeNodes(
  current: readonly TreeNode[],
  received: readonly TreeNode[],
): TreeNode[] {
  const merged = new Map(current.map((node) => [node.address, node]))
  for (const node of received)
    if (!merged.has(node.address)) merged.set(node.address, node)
  return [...merged.values()]
}

/**
 * 按寻址串在树中查找节点，未找到时返回 null。
 * @param nodes 起始节点列表
 * @param address 目标寻址串
 */
export function findNode(
  nodes: readonly TreeNode[],
  address: string,
): TreeNode | null {
  for (const node of nodes) {
    if (node.address === address) return node
    const found =
      node.children === null ? null : findNode(node.children, address)
    if (found !== null) return found
  }
  return null
}

/**
 * 收集树中所有已加载的变量节点并按寻址串索引。
 * @param nodes 起始节点列表
 * @param found 用于累积结果的索引映射
 */
export function variableIndex(
  nodes: readonly TreeNode[],
  found: Map<string, TreeNode> = new Map(),
): Map<string, TreeNode> {
  for (const node of nodes) {
    if (node.isVariable) found.set(node.address, node)
    if (node.children !== null) variableIndex(node.children, found)
  }
  return found
}

/**
 * 收集子树（含自身）内已加载的全部变量节点。
 * @param node 子树根节点
 */
export function variablesUnder(node: TreeNode): TreeNode[] {
  const found: TreeNode[] = []
  walk(node, (one) => {
    if (one.isVariable) found.push(one)
  })
  return found
}

/**
 * 收集子树（含自身）内尚未加载完整的节点。
 * @param node 子树根节点
 */
export function unloadedUnder(node: TreeNode): TreeNode[] {
  const found: TreeNode[] = []
  walk(node, (one) => {
    if (
      one.hasChildren &&
      (one.children === null || one.nextToken !== null || one.isIncomplete)
    )
      found.push(one)
  })
  return found
}

/**
 * 遍历指定节点及其全部已加载后代。
 * @param node 起始节点
 * @param visit 节点访问回调
 */
function walk(node: TreeNode, visit: (one: TreeNode) => void): void {
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

/**
 * 计算树中每个节点的勾选状态。
 * @param nodes 根节点列表
 * @param selected 已勾选的寻址串集合
 * @param taken 已创建点位的寻址串集合
 */
export function selectionStates(
  nodes: readonly TreeNode[],
  selected: ReadonlySet<string>,
  taken: ReadonlySet<string> = new Set(),
): Map<string, NodeSelection> {
  const states = new Map<string, NodeSelection>()
  for (const node of nodes) fill(node, selected, taken, states)
  return states
}

/**
 * 填充节点及其子孙的勾选状态并返回变量统计信息。
 * @param node 当前节点
 * @param selected 已勾选的寻址串集合
 * @param taken 已创建点位的寻址串集合
 * @param states 勾选状态输出映射
 */
function fill(
  node: TreeNode,
  selected: ReadonlySet<string>,
  taken: ReadonlySet<string>,
  states: Map<string, NodeSelection>,
): { total: number; picked: number; isComplete: boolean } {
  if (node.isVariable) {
    const isPicked = selected.has(node.address)
    states.set(node.address, isPicked ? 'all' : 'none')
    const total = taken.has(node.address) ? 0 : 1
    return { total, picked: isPicked && total === 1 ? 1 : 0, isComplete: true }
  }
  let total = 0
  let picked = 0
  let isComplete = !node.hasChildren || hasCompleteChildren(node)
  for (const child of node.children ?? []) {
    const part = fill(child, selected, taken, states)
    total += part.total
    picked += part.picked
    isComplete = isComplete && part.isComplete
  }
  states.set(node.address, verdict(total, picked, isComplete))
  return { total, picked, isComplete }
}

/**
 * 根据可选变量数、已选变量数与完整度判定勾选态。
 * @param total 可选变量总数
 * @param picked 已选变量数
 * @param isComplete 子树是否已完整加载
 */
function verdict(
  total: number,
  picked: number,
  isComplete: boolean,
): NodeSelection {
  if (picked === 0) return 'none'
  return picked === total && isComplete ? 'all' : 'some'
}

const SEPARATORS = /[^A-Za-z0-9]+/g // 编码分隔符匹配规则
const NON_ASCII = /[^\u0020-\u007e]/ // 非 ASCII 可打印字符匹配规则

/** 将中文文本转写为拉丁字母的函数类型。 */
export type Romanize = (text: string) => string

/**
 * 根据协议寻址串生成建议点位编码；无法推导时返回空串。
 * @param address 协议寻址串
 * @param romanize 中文转写函数
 */
export function suggestCode(
  address: string,
  romanize: Romanize = () => '',
): string {
  const tail = (address.split(/[.;/]/).at(-1) ?? '').replace(/^[A-Za-z]+=/, '')
  const body = normalize(NON_ASCII.test(tail) ? romanize(tail) : tail)
  return /^[a-z0-9]/.test(body) ? body : ''
}

/**
 * 将文本归一化为小写字母、数字与下划线组成的编码片段。
 * @param text 待归一化文本
 */
function normalize(text: string): string {
  return text
    .replace(SEPARATORS, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
}
