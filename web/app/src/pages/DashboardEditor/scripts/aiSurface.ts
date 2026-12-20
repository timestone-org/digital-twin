/**
 * @fileoverview 大屏编辑器的助手工作面，提供画布摘要快照与客户端工具分派能力。
 */
import {
  isChromeKey,
  type AssistantToolCall,
  type BindingPayload,
  type BindingSpec,
  type DashboardNodePayload,
  type ModuleManifest,
} from '@dt/contracts'

import { manifestBindingRows } from '@/features/ai/bindingReport'
import { assertConfigRemovalSafe } from '@/features/ai/configBindings'
import {
  checkedConfigPatch,
  deleteOverride,
} from '@/features/ai/configValidation'
import type { ConfigPath } from '@/features/dashboard/configPath'
import { createBinding } from '@/features/dashboard/editorDoc'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import { withSource } from '@/features/ai/bindingSource'
import { captureCanvas } from '@/features/ai/captureWithGl'
import {
  PAGED_POINT_VALUES,
  type AiSurface,
  type SurfaceSnapshot,
} from '@/features/ai/surfaces'
import { BINDING_TOOLS, runBindingTool } from './aiSurfaceBindings'
import { COMPOSE_TOOLS, runCompose } from './aiSurfaceCompose'
import { CONFIG_TOOLS, runConfig } from './aiSurfaceConfig'
import { INTERACTION_TOOLS, runInteraction } from './aiSurfaceInteraction'
import { PAGE_STYLE_TOOLS, runPageStyle } from './aiSurfacePageStyle'
import { runCanvasRead } from './aiSurfaceCanvas'
import type {
  ComposeDeps,
  EditorSurfaceDeps,
  EditorToolDeps,
} from './aiSurfaceTypes'

export type { ComposeDeps, EditorSurfaceDeps, EditorToolDeps }

const MAX_LISTED = 120 // 快照最多列出的画布节点数
const MAX_SELECTED = 30 // 快照最多列出的选中项数
const MAX_BRIEF_LABEL = 60 // 节点名片标签最大字符数
// 规范的数组子槽键格式
const STRICT_ARRAY_FIELD_KEY =
  /^(?<key>[A-Za-z_$][\w$-]*)\[(?<index>0|[1-9]\d*)\]\.(?<sub>[A-Za-z_$][\w$-]*)$/

const CARD_STYLE = '__cardStyle' // 模块级卡片外观配置键

// 当前工作面声明的客户端工具名清单
export const EDITOR_TOOLS = [
  'dashboard.list_nodes',
  'dashboard.read_canvas',
  'dashboard.write_binding',
  'dashboard.remove_binding',
  'dashboard.set_config',
  'dashboard.capture',
  ...BINDING_TOOLS,
  ...COMPOSE_TOOLS,
  ...CONFIG_TOOLS,
  ...INTERACTION_TOOLS,
  ...PAGE_STYLE_TOOLS,
] as const

/**
 * 创建大屏编辑器的助手工作面实例。
 * @param deps 编辑器状态与工具执行依赖
 */
export function createEditorSurface(deps: EditorToolDeps): AiSurface {
  return {
    kind: 'dashboard-editor',
    label: '大屏编辑器',
    capabilities: [PAGED_POINT_VALUES],
    tools: EDITOR_TOOLS,
    snapshot: () => snapshotOf(deps),
    run: (call) => settle(deps, call),
  }
}

/**
 * 截断过长的节点显示标签。
 * @param label 原始节点标签
 */
function clipLabel(label: string): string {
  return label.length > MAX_BRIEF_LABEL
    ? `${label.slice(0, MAX_BRIEF_LABEL)}…`
    : label
}

/**
 * 生成当前画布节点与选中集的摘要快照。
 * @param deps 编辑器状态依赖
 */
function snapshotOf(deps: EditorSurfaceDeps): SurfaceSnapshot {
  const nodes = deps.editor.nodes.value
  const allSelectedIds = deps.editor.selectedIds.value
  const allSelectedNodes = deps.editor.selectedNodes.value
  return {
    node_count: nodes.length,
    selected_id: deps.editor.selectedId.value,
    selected_ids: allSelectedIds.slice(-MAX_SELECTED),
    selected: allSelectedNodes
      .slice(-MAX_SELECTED)
      .map((node) => briefOf(deps, node)),
    selected_count: allSelectedIds.length,
    selected_truncated: allSelectedIds.length > MAX_SELECTED,
    nodes: nodes.slice(0, MAX_LISTED).map((node) => briefOf(deps, node)),
    is_truncated: nodes.length > MAX_LISTED,
  }
}

/**
 * 构造单个画布节点的摘要名片。
 * @param deps 编辑器状态依赖
 * @param node 目标画布节点
 */
function briefOf(
  deps: EditorSurfaceDeps,
  node: EditorSurfaceDeps['editor']['nodes']['value'][number],
): SurfaceSnapshot {
  return {
    id: node.id,
    module_type: node.moduleType,
    label: clipLabel(nodeLabelOf(node, deps.getManifest)),
    x: node.x,
    y: node.y,
    w: node.w,
    h: node.h,
    binding_count: node.bindings.length,
  }
}

/**
 * 将工具分派执行统一包装为异步结果并捕获同步异常。
 * @param deps 工具执行依赖
 * @param call 工具调用请求
 */
function settle(
  deps: EditorToolDeps,
  call: AssistantToolCall,
): Promise<unknown> {
  try {
    return Promise.resolve(dispatch(deps, call))
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error('执行失败'),
    )
  }
}

/** 单个工具分派器函数签名。 */
type ToolRunner = (deps: EditorToolDeps, call: AssistantToolCall) => unknown

// 各领域工具分派器列表
const RUNNERS: readonly ToolRunner[] = [
  runCanvasRead,
  runBindingTool,
  runCompose,
  runConfig,
  runInteraction,
  runPageStyle,
]

/**
 * 按工具名将调用路由到对应的处理器。
 * @param deps 工具执行依赖
 * @param call 工具调用请求
 */
function dispatch(deps: EditorToolDeps, call: AssistantToolCall): unknown {
  if (call.name === 'dashboard.read_canvas') return snapshotOf(deps)
  if (call.name === 'dashboard.write_binding') return writeBinding(deps, call)
  if (call.name === 'dashboard.remove_binding') return dropBinding(deps, call)
  if (call.name === 'dashboard.set_config') return setConfig(deps, call)
  if (call.name === 'dashboard.capture') return captureCanvas(deps.stageEl())
  for (const run of RUNNERS) {
    const got = run(deps, call)
    if (got !== null) return got
  }
  throw new Error(`当前页面没有实现 ${call.name}`)
}

/** 解析后的数组子槽键结构。 */
interface ParsedArrayFieldKey {
  slotKey: string
  index: number
  subKey: string
}

/**
 * 解析形如 slotKey[0].subKey 的数组子槽键。
 * @param fieldKey 待解析的绑定字段键
 */
function parseArrayFieldKey(fieldKey: string): ParsedArrayFieldKey | null {
  const groups = STRICT_ARRAY_FIELD_KEY.exec(fieldKey)?.groups
  if (
    groups?.key === undefined ||
    groups.index === undefined ||
    groups.sub === undefined
  ) {
    return null
  }
  return {
    slotKey: groups.key,
    index: Number(groups.index),
    subKey: groups.sub,
  }
}

/**
 * 校验并解析模块绑定槽声明与数组索引。
 * @param specs 模块声明的绑定槽列表
 * @param fieldKey 目标绑定字段键
 */
function resolveStrictSpec(
  specs: readonly BindingSpec[],
  fieldKey: string,
): { parent: BindingSpec; spec: BindingSpec; arrayIndex: number | null } {
  const parsed = parseArrayFieldKey(fieldKey)
  if (parsed === null) {
    const scalar = specs.find(
      (one) => one.key === fieldKey && one.isArray !== true,
    )
    if (scalar === undefined) {
      throw new Error(`没有声明过的绑定子槽 ${fieldKey}`)
    }
    return { parent: scalar, spec: scalar, arrayIndex: null }
  }
  const parent = specs.find(
    (one) => one.key === parsed.slotKey && one.isArray === true,
  )
  const sub = parent?.arrayFields?.find((one) => one.key === parsed.subKey)
  if (parent === undefined || sub === undefined) {
    throw new Error(`没有声明过的绑定子槽 ${fieldKey}`)
  }
  return { parent, spec: sub, arrayIndex: parsed.index }
}

/**
 * 收集指定数组绑定槽已存在的行索引集合。
 * @param bindings 节点当前绑定列表
 * @param slotKey 数组绑定槽键名
 */
function arrayRowIndices(
  bindings: readonly BindingPayload[],
  slotKey: string,
): Set<number> {
  const indices = new Set<number>()
  for (const binding of bindings) {
    const parsed = parseArrayFieldKey(binding.fieldKey)
    if (parsed !== null && parsed.slotKey === slotKey) {
      indices.add(parsed.index)
    }
  }
  return indices
}

/**
 * 判断索引集合是否从 0 开始连续递增。
 * @param indices 待检查的索引集合
 */
function isContiguousFromZero(indices: ReadonlySet<number>): boolean {
  for (let i = 0; i < indices.size; i += 1) {
    if (!indices.has(i)) return false
  }
  return true
}

/**
 * 为目标节点写入或更新单条数据绑定。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function writeBinding(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const fieldKey = textArg(call, 'field_key')
  deps.editor.select(node.id)
  deps.editor.flush()
  const current = node.bindings.find((one) => one.fieldKey === fieldKey)
  const written = withSource(
    current ?? createBinding(node.id, fieldKey),
    call,
    true,
  )
  const resolved = assertSeriesSource(deps, node.moduleType, written)
  assertArrayTarget(deps, node, fieldKey, resolved.parent, resolved.arrayIndex)
  deps.actions.writeBinding(written)
  deps.editor.flush()
  return {
    ok: true,
    node_id: node.id,
    field_key: fieldKey,
    source_kind: written.sourceKind,
  }
}

/**
 * 校验绑定来源类型是否与槽位时序要求匹配。
 * @param deps 编辑器状态依赖
 * @param moduleType 节点模块类型
 * @param written 待写入的绑定载荷
 */
function assertSeriesSource(
  deps: EditorSurfaceDeps,
  moduleType: string,
  written: BindingPayload,
): { parent: BindingSpec; spec: BindingSpec; arrayIndex: number | null } {
  const manifest = deps.getManifest(moduleType)
  const resolved = resolveStrictSpec(manifest?.bindings ?? [], written.fieldKey)
  const isSeries =
    written.sourceKind === 'archive' || written.sourceKind === 'dataset'
  if (resolved.spec.isTimeSeries === true && !isSeries)
    throw new Error('此槽需要历史序列，请使用 archive 或 dataset 来源')
  if (isSeries && resolved.spec.isTimeSeries !== true)
    throw new Error('此槽不接收历史序列，请先读取模块的时序槽声明')
  return resolved
}

/**
 * 校验数组绑定目标行是否存在或满足索引连续性要求。
 * @param deps 编辑器状态依赖
 * @param node 目标画布节点
 * @param fieldKey 目标绑定字段键
 * @param parent 父级数组绑定槽声明
 * @param arrayIndex 数组行索引，非数组槽为 null
 */
function assertArrayTarget(
  deps: EditorSurfaceDeps,
  node: DashboardNodePayload,
  fieldKey: string,
  parent: BindingSpec,
  arrayIndex: number | null,
): void {
  if (arrayIndex === null) return
  if (parent.isEntityPinned === true) {
    const manifest = deps.getManifest(node.moduleType)
    const rows = manifestBindingRows({
      manifest,
      config: node.configJson,
      bindings: node.bindings,
    })
    if (!rows.some((row) => row.fieldKey === fieldKey))
      throw new Error('该槽没有对应的配置实体，请先添加配置项')
    return
  }
  const indices = arrayRowIndices(node.bindings, parent.key)
  indices.add(arrayIndex)
  if (!isContiguousFromZero(indices)) {
    throw new Error(
      `数组槽 ${parent.key} 的索引必须从 0 连续递增，不能跳过前序行写入 ${fieldKey}`,
    )
  }
}

/**
 * 解绑目标节点的指定绑定槽。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function dropBinding(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const fieldKey = textArg(call, 'field_key')
  if (!node.bindings.some((one) => one.fieldKey === fieldKey)) {
    throw new Error(`${node.id} 上没有 ${fieldKey} 这条绑定`)
  }
  deps.editor.select(node.id)
  deps.editor.flush()
  const parsed = parseArrayFieldKey(fieldKey)
  const parent =
    parsed === null
      ? undefined
      : deps
          .getManifest(node.moduleType)
          ?.bindings.find((one) => one.key === parsed.slotKey)
  if (
    parsed !== null &&
    parent?.isArray === true &&
    parent.isEntityPinned !== true
  ) {
    const remaining = node.bindings.filter((one) => one.fieldKey !== fieldKey)
    if (!isContiguousFromZero(arrayRowIndices(remaining, parent.key))) {
      deps.actions.removeBindingRow(parent.key, parsed.index)
      return { ok: true, node_id: node.id, field_key: fieldKey }
    }
  }
  deps.actions.dropSlot(fieldKey)
  return { ok: true, node_id: node.id, field_key: fieldKey }
}

/**
 * 更新目标节点的配置字段或卡片外观。
 * @param deps 编辑器状态与动作依赖
 * @param call 工具调用请求
 */
function setConfig(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const path = pathArg(call)
  refuseSilentNoop(
    deps.getManifest(node.moduleType),
    path,
    call.arguments.value,
  )
  deps.editor.select(node.id)
  deps.editor.flush()
  const manifest = deps.getManifest(node.moduleType)
  if (
    manifest !== undefined &&
    typeof path[0] === 'string' &&
    path[0] !== CARD_STYLE
  ) {
    const next = checkedConfigPatch(
      manifest,
      node.configJson,
      path,
      call.arguments.value,
    )
    if (path.length === 1) assertConfigRemovalSafe(manifest, node, next, 0)
    deps.actions.changeConfig([], next, false)
  } else {
    if (call.arguments.value === null)
      deps.actions.changeConfig(
        [],
        deleteOverride(node.configJson, path),
        false,
      )
    else deps.actions.changeConfig(path, call.arguments.value, false)
  }
  return { ok: true, node_id: node.id, path }
}

/**
 * 校验模块卡片外观配置写入是否合法且受支持。
 * @param manifest 目标模块清单
 * @param path 外观配置路径
 * @param value 待写入的值
 */
function validateCardStyleWrite(
  manifest: ModuleManifest,
  path: ConfigPath,
  value: unknown,
): void {
  if (manifest.chromeConfigurable === false) {
    throw new Error(`${manifest.type} 自绘外壳，统一外观键对它没有效果`)
  }
  const unsupported = manifest.unsupportedChromeKeys ?? []
  if (path.length === 1) {
    if (value === null) return
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${CARD_STYLE} 必须是对象或 null`)
    }
    const keys = Object.keys(value)
    const unknown = keys.filter((key) => !isChromeKey(key))
    if (unknown.length > 0) {
      throw new Error(
        `外观键不在词汇表里：${unknown.join('、')}；用 dashboard.chrome_keys 看有哪些`,
      )
    }
    const rejected = keys.filter((key) =>
      unsupported.some((one) => one === key),
    )
    if (rejected.length > 0) {
      throw new Error(
        `${manifest.type} 画不出 ${rejected.join('、')}，写了也看不见`,
      )
    }
    return
  }
  const key = path[1]
  if (typeof key !== 'string' || !isChromeKey(key)) {
    throw new Error(
      `外观键不在词汇表里：${String(key)}；用 dashboard.chrome_keys 看有哪些`,
    )
  }
  if (unsupported.some((one) => one === key)) {
    throw new Error(`${manifest.type} 画不出 ${key}，写了也看不见`)
  }
}

/**
 * 校验配置路径与值是否会被模块有效识别并拒绝无效写入。
 * @param manifest 目标模块清单
 * @param path 配置路径
 * @param value 待写入的值
 */
function refuseSilentNoop(
  manifest: ModuleManifest | undefined,
  path: ConfigPath,
  value: unknown,
): void {
  const head = path[0]
  if (manifest === undefined || typeof head !== 'string') return
  if (head !== CARD_STYLE) {
    const declared = manifest.configSchema.some((field) => field.key === head)
    if (!declared) {
      throw new Error(`${manifest.type} 没有 ${head} 这个配置字段`)
    }
    return
  }
  validateCardStyleWrite(manifest, path, value)
}

/**
 * 根据调用参数查找目标画布节点。
 * @param deps 编辑器状态依赖
 * @param call 工具调用请求
 */
function nodeOf(deps: EditorSurfaceDeps, call: AssistantToolCall) {
  const nodeId = textArg(call, 'node_id')
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node === undefined) throw new Error(`画布上没有 ${nodeId} 这个节点`)
  return node
}

/**
 * 读取必填的非空字符串参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}

/**
 * 读取并校验配置路径参数。
 * @param call 工具调用请求
 */
function pathArg(call: AssistantToolCall): ConfigPath {
  const given = call.arguments.path
  if (!Array.isArray(given)) throw new Error('set_config 的 path 必须是数组')
  const parts: unknown[] = given
  if (parts.length === 0) throw new Error('set_config 必须指向一个声明过的字段')
  if (typeof parts[0] !== 'string') {
    throw new Error('set_config 的根路径必须是字段名')
  }
  return parts.map((one) => {
    if (typeof one !== 'string') {
      if (typeof one !== 'number' || !Number.isSafeInteger(one) || one < 0)
        throw new Error('配置路径的下标必须是非负安全整数')
      return one
    }
    if (['__proto__', 'constructor', 'prototype'].includes(String(one)))
      throw new Error('不允许此配置路径')
    return one
  })
}
