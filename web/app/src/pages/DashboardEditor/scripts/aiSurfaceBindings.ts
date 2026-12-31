/**
 * @fileoverview 大屏编辑器助手工作面的绑点工具，支持读取绑定、复制绑定、读取实时数值与触发保存。
 */
import type { AssistantToolCall, DashboardNodePayload } from '@dt/contracts'

import {
  manifestBindingReport,
  manifestBindingRows,
  type BindingReport,
  type BindingRowInput,
} from '@/features/ai/bindingReport'
import {
  cloneCopiedBinding,
  copyFieldKeyMap,
  copyMatchOf,
  planCopyBindings,
  type CopiedBinding,
  type CopyPlan,
} from '@/features/ai/copyBindings'
import { runSaveTool } from '@/features/ai/saveTool'
import {
  pairRows,
  toolValueReport,
  type ToolValueReport,
  type ValueRow,
} from '@/features/ai/valueReport'
import { upsertBinding } from '@/features/dashboard/editorDoc'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import {
  bindingReportQuery,
  optionalReadNodeId,
} from '@/features/ai/bindingReportQuery'
import type { EditorToolDeps } from './aiSurfaceTypes'

// 绑点工具名清单
export const BINDING_TOOLS = [
  'dashboard.read_bindings',
  'dashboard.copy_bindings',
  'dashboard.read_values',
  'dashboard.save',
] as const

const NAME_SEPARATOR = ' · ' // 整屏读数时节点名与行名的分隔符

/**
 * 执行绑点相关工具调用，未识别工具名时返回 null。
 * @param deps 编辑器工具依赖
 * @param call 工具调用请求
 */
export function runBindingTool(
  deps: EditorToolDeps,
  call: AssistantToolCall,
): unknown {
  if (call.name === 'dashboard.read_bindings') return readBindings(deps, call)
  if (call.name === 'dashboard.copy_bindings') return copyBindings(deps, call)
  if (call.name === 'dashboard.read_values') return readValues(deps, call)
  if (call.name === 'dashboard.save') {
    return runSaveTool({ save: deps.save, version: deps.savedVersion })
  }
  return null
}

/**
 * 构建指定画布节点当前的绑定行定义列表。
 * @param deps 编辑器工具依赖
 * @param node 目标画布节点
 */
function rowsOf(
  deps: EditorToolDeps,
  node: DashboardNodePayload,
): BindingRowInput[] {
  return manifestBindingRows({
    manifest: deps.getManifest(node.moduleType),
    config: node.configJson,
    bindings: node.bindings,
  })
}

/**
 * 读取指定节点的绑定状态报告。
 * @param deps 编辑器工具依赖
 * @param call 工具调用请求
 */
function readBindings(
  deps: EditorToolDeps,
  call: AssistantToolCall,
): BindingReport {
  const node = nodeOf(deps, call, 'node_id')
  return manifestBindingReport({
    nodeId: node.id,
    moduleType: node.moduleType,
    nodeLabel: nodeLabelOf(node, deps.getManifest),
    manifest: deps.getManifest(node.moduleType),
    config: node.configJson,
    bindings: node.bindings,
    query: bindingReportQuery(call.arguments),
  })
}

/**
 * 读取指定节点或整屏的实时数值报告。
 * @param deps 编辑器工具依赖
 * @param call 工具调用请求
 */
function readValues(
  deps: EditorToolDeps,
  call: AssistantToolCall,
): ToolValueReport {
  const given = optionalReadNodeId(call.arguments)
  const isWhole = given === null
  const nodes = isWhole
    ? deps.editor.nodes.value
    : [nodeOf(deps, call, 'node_id')]
  const rows: ValueRow[] = []
  for (const node of nodes) {
    const prefix = isWhole
      ? `${nodeLabelOf(node, deps.getManifest)}${NAME_SEPARATOR}`
      : ''
    const paired = pairRows(
      rowsOf(deps, node),
      node.bindings,
      deps.getManifest(node.moduleType)?.bindings ?? [],
    )
    for (const one of paired) {
      rows.push({
        ...one,
        nodeId: node.id,
        row: { ...one.row, label: `${prefix}${one.row.label}` },
      })
    }
  }
  return toolValueReport(call.arguments, {
    rows,
    read: deps.readSample,
    ...(deps.readSeries === undefined
      ? {}
      : {
          readSeries: (binding, nodeId) =>
            nodeId === undefined
              ? undefined
              : deps.readSeries?.(nodeId, binding),
        }),
  })
}

/**
 * 将源节点的数据绑定规划并复制到目标节点。
 * @param deps 编辑器工具依赖
 * @param call 工具调用请求
 */
function copyBindings(deps: EditorToolDeps, call: AssistantToolCall): CopyPlan {
  const from = nodeOf(deps, call, 'from_node_id')
  const to = nodeOf(deps, call, 'to_node_id')
  if (from.id === to.id) throw new Error('源与目标是同一个节点，没什么可抄的')
  const isDryRun = call.arguments.dry_run === true
  const fromRows = rowsOf(deps, from)
  const toRows = rowsOf(deps, to)
  const match = copyMatchOf(call.arguments.match)
  const plan = planCopyBindings({
    from: { rows: fromRows, bindings: from.bindings },
    to: { rows: toRows, bindings: to.bindings },
    match,
    isDryRun,
  })
  if (!isDryRun && plan.copied.length > 0) {
    const keyMap = copyFieldKeyMap(fromRows, toRows, match, plan.copied)
    applyCopy(deps, from, to, plan.copied, keyMap)
  }
  return plan
}

/**
 * 将规划好的绑定复制结果一次性应用到目标节点。
 * @param deps 编辑器工具依赖
 * @param from 源画布节点
 * @param to 目标画布节点
 * @param copied 待复制的绑定映射列表
 * @param keyMap 源与目标字段键映射表
 */
function applyCopy(
  deps: EditorToolDeps,
  from: DashboardNodePayload,
  to: DashboardNodePayload,
  copied: readonly CopiedBinding[],
  keyMap: ReadonlyMap<string, string>,
): void {
  const source = new Map(from.bindings.map((one) => [one.fieldKey, one]))
  deps.editor.select(to.id)
  deps.editor.flush()
  deps.editor.apply((nodes) => {
    let next = [...nodes]
    for (const one of copied) {
      const found = source.get(one.from_field_key)
      if (found === undefined) continue
      next = upsertBinding(
        next,
        to.id,
        cloneCopiedBinding(to.id, one.to_field_key, found, keyMap),
      )
    }
    return next
  })
}

/**
 * 根据参数名指定的节点 ID 查找画布节点。
 * @param deps 编辑器工具依赖
 * @param call 工具调用请求
 * @param name 承载节点 ID 的参数名
 */
function nodeOf(
  deps: EditorToolDeps,
  call: AssistantToolCall,
  name: string,
): DashboardNodePayload {
  const nodeId = textArg(call, name)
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
