/**
 * @fileoverview 大屏编辑器作为助手的工作面：它能读什么、能被要求做什么。
 *
 * ⚠ 每一件事都落到已有的 `EditorActions` 上，于是三件事是白拿的：改动立刻
 * 显示在画布上、一次 Ctrl+Z 撤掉一步、不保存就能预览（ADR-0023）。
 *
 * ⚠ 动手之前**先选中那个画布节点**。不只是因为动作层按选中项写——更因为用户
 * 得看见助手在动哪一个。改了一个屏幕外的节点而没有任何指示，是这套东西最容易
 * 让人失去信任的地方。
 *
 * ⚠ 快照是**摘要**不是整棵树。一屏最多 2000 个画布节点，整份塞进去会把上下文
 * 占满，而被挤掉的是技能正文与工具结果。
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

/** 快照里最多列几个画布节点。再多就只给计数——列到第 200 个也没人读得完。 */
const MAX_LISTED = 120
/** 快照里最多列出多少条选中项：防止全选/arrange 大批节点突破后端 40k 上下文上限。 */
const MAX_SELECTED = 30
/** 节点名片标签最大字符数：防止超长自定义 `__label` 撑爆上下文。 */
const MAX_BRIEF_LABEL = 60
/** 规范的数组子槽键：`slotKey[0].subKey`（非负无前导零整数索引 + 显式子槽名）。 */
const STRICT_ARRAY_FIELD_KEY =
  /^(?<key>[A-Za-z_$][\w$-]*)\[(?<index>0|[1-9]\d*)\]\.(?<sub>[A-Za-z_$][\w$-]*)$/

/** 模块级卡片外观住在配置袋子的这一段。 */
const CARD_STYLE = '__cardStyle'

/** 这一页实现了哪些客户端工具。⚠ 与技能清单里声明的名字逐字相同。 */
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

/** 造出大屏编辑器这个工作面。 */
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

function clipLabel(label: string): string {
  return label.length > MAX_BRIEF_LABEL
    ? `${label.slice(0, MAX_BRIEF_LABEL)}…`
    : label
}

function snapshotOf(deps: EditorSurfaceDeps): SurfaceSnapshot {
  const nodes = deps.editor.nodes.value
  const allSelectedIds = deps.editor.selectedIds.value
  const allSelectedNodes = deps.editor.selectedNodes.value
  return {
    node_count: nodes.length,
    // ⚠ 单选那一格**留着**：会话是跨版本的，删掉它会让老前端发来的快照
    //   在后端连选中项都读不出来（docs/AI_ASSISTANT_DESIGN.md §1.3.2）
    selected_id: deps.editor.selectedId.value,
    selected_ids: allSelectedIds.slice(-MAX_SELECTED),
    // ⚠ 选中集**单拎出来给一份**并限幅：既让模型看得清「这几个」，又防止全选撑爆 40k 上限
    selected: allSelectedNodes
      .slice(-MAX_SELECTED)
      .map((node) => briefOf(deps, node)),
    selected_count: allSelectedIds.length,
    selected_truncated: allSelectedIds.length > MAX_SELECTED,
    nodes: nodes.slice(0, MAX_LISTED).map((node) => briefOf(deps, node)),
    is_truncated: nodes.length > MAX_LISTED,
  }
}

/** 一个画布节点的名片。⚠ 不带 configJson：整屏的配置能有几十万字。 */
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
 * 把同步的分派收成一个 Promise。
 * ⚠ 必须接住同步抛：`Promise.resolve(dispatch(...))` 会在建出 Promise 之前
 * 就把异常扔出去，于是只挂了 `.catch()` 的调用方一个都收不到——而那正是
 * 「工具失败要如实回给模型」这条最容易断的地方。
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

/**
 * 一半工具的分派入口：认领了就给结果，认不出给 null。
 * ⚠ 收成一张表按序问，而不是一串 `??`：每加一半就多一格 `??`，加到第六半时
 * 复杂度闸会红，那时最省事的改法是把新工具塞进已有的某一半里——名字与实现
 * 于是开始分家。
 */
type ToolRunner = (deps: EditorToolDeps, call: AssistantToolCall) => unknown

const RUNNERS: readonly ToolRunner[] = [
  runCanvasRead,
  runBindingTool,
  runCompose,
  runConfig,
  runInteraction,
  runPageStyle,
]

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

interface ParsedArrayFieldKey {
  slotKey: string
  index: number
  subKey: string
}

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

function isContiguousFromZero(indices: ReadonlySet<number>): boolean {
  for (let i = 0; i < indices.size; i += 1) {
    if (!indices.has(i)) return false
  }
  return true
}

function writeBinding(
  deps: EditorSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const fieldKey = textArg(call, 'field_key')
  // 先选中：动作层按选中项写，而用户也要看见助手在动哪一个
  deps.editor.select(node.id)
  deps.editor.flush()
  // ⚠ **一次写完**，不走「先建槽再挑点」那两步。两步的话一次 Ctrl+Z 只退回
  // 点位、留下一条空绑定，而「助手的一步 = 用户的一次撤销」是这套东西的
  // 基本承诺（ADR-0023）。
  // ⚠ 也不能直接调 `applyPickedPoint`：它是为「用户先点绑点、再挑点位」那条路
  // 写的，对不存在的绑定**静默返回**——助手每次都「成功」而一条都没写出来。
  const current = node.bindings.find((one) => one.fieldKey === fieldKey)
  const written = withSource(
    current ?? createBinding(node.id, fieldKey),
    call,
    true,
  )
  const resolved = assertSeriesSource(deps, node.moduleType, written)
  assertArrayTarget(deps, node, fieldKey, resolved.parent, resolved.arrayIndex)
  deps.actions.writeBinding(written)
  // 写入完成后立即闭合合并窗口，防止用户随后的手动同槽编辑并进助手撤销步
  deps.editor.flush()
  return {
    ok: true,
    node_id: node.id,
    field_key: fieldKey,
    source_kind: written.sourceKind,
  }
}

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

/** 解掉一条绑定。⚠ 换点位不要用它——直接重写那一条，绑定 id 要沿用。 */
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
  // ⚠ `some` 而不是 `includes`：清单那格是 `ChromeKey[]`，而模型给的是裸串，
  // `includes` 会因为两边类型对不上而编译失败
  if (unsupported.some((one) => one === key)) {
    throw new Error(`${manifest.type} 画不出 ${key}，写了也看不见`)
  }
}

/**
 * 拦下那些「写得进去、但一定不生效」的键。
 *
 * ⚠ 这是本页最该做的一件事：配置是一只自由袋子，写一个清单里没有的键既不报错
 * 也不渲染，画面上表现为「配了没反应」，而配置确实存下去了。服务端的模块目录
 * 又不带 `chromeConfigurable` / `unsupportedChromeKeys` 两格——只有浏览器手里的
 * 这份清单知道哪几个外观键这个模块画不出来。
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

function nodeOf(deps: EditorSurfaceDeps, call: AssistantToolCall) {
  const nodeId = textArg(call, 'node_id')
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  // 认不出就抛：把「这个画布节点不在这一屏上」如实告诉模型，它下一轮会重读画布
  if (node === undefined) throw new Error(`画布上没有 ${nodeId} 这个节点`)
  return node
}

function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}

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
