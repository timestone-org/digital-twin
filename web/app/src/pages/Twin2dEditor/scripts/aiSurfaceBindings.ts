/** @fileoverview 2D 孪生编辑器的绑定工具处理器，负责读取绑定规格、复制绑定、读取实时值与保存文档。 */
import type { AssistantToolCall, BindingPayload } from '@dt/contracts'
import {
  TWIN_2D_VIEW_BINDINGS,
  twin2dBindingRows,
  twin2dRowsOfEntity,
  type Twin2dBindingRow,
  type Twin2dConfig,
} from '@dt/twin2d'

import {
  rowsBindingReport,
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
} from '@/features/ai/valueReport'
import { expandSubSlotRows } from '@/features/dashboard/bindingSlots'
import {
  bindingReportQuery,
  optionalReadNodeId,
} from '@/features/ai/bindingReportQuery'

import type { Twin2dSurfaceDeps } from './aiSurfaceTypes'

// 当前工作面支持的绑定工具名称列表
export const TWIN_2D_BINDING_TOOLS = [
  'dashboard.read_bindings',
  'dashboard.copy_bindings',
  'dashboard.read_values',
  'dashboard.save',
] as const

// 绑定槽位键到展示名称的映射
const SLOT_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  TWIN_2D_VIEW_BINDINGS.map((spec) => [spec.key, spec.label]),
)

/**
 * 执行 2D 孪生绑定相关工具，非本组工具时返回 null。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
export function runTwin2dBindingTool(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): unknown {
  if (call.name === 'dashboard.read_bindings') {
    return readBindings(deps, call)
  }
  if (call.name === 'dashboard.copy_bindings') return copyBindings(deps, call)
  if (call.name === 'dashboard.read_values') return readValues(deps, call)
  if (call.name === 'dashboard.save') {
    return runSaveTool({ save: deps.save, version: deps.savedVersion })
  }
  return null
}

/**
 * 校验工具调用指定的节点标识是否属于当前编辑的图。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
export function twin2dSameNodeOrThrow(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): void {
  const given = call.arguments.node_id
  if (typeof given === 'string' && given !== deps.nodeId()) {
    throw new Error(`这一页只编 ${deps.nodeId()} 这一张图，动不了 ${given}`)
  }
}

/**
 * 获取当前已加载的 2D 孪生配置，未就绪时抛出错误。
 * @param deps 工作面依赖句柄
 */
export function twin2dConfigOf(deps: Twin2dSurfaceDeps): Twin2dConfig {
  const config = deps.config()
  if (config === null) throw new Error('2D 孪生配置还没读出来')
  return config
}

/**
 * 读取当前 2D 孪生图的绑定规格与状态报告。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function readBindings(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): BindingReport {
  twin2dSameNodeOrThrow(deps, call)
  return rowsBindingReport({
    nodeId: deps.nodeId(),
    moduleType: deps.moduleType(),
    nodeLabel: deps.nodeLabel(),
    rows: expandSubSlotRows(
      twin2dBindingRows(twin2dConfigOf(deps)),
      TWIN_2D_VIEW_BINDINGS,
    ),
    bindings: deps.bindings(),
    slotLabels: SLOT_LABELS,
    query: bindingReportQuery(call.arguments),
  })
}

/**
 * 读取绑定槽位当前的实时数值报告。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function readValues(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): ToolValueReport {
  twin2dSameNodeOrThrow(deps, {
    ...call,
    arguments: {
      ...call.arguments,
      node_id: optionalReadNodeId(call.arguments),
    },
  })
  const rows = expandSubSlotRows(
    twin2dBindingRows(twin2dConfigOf(deps)),
    TWIN_2D_VIEW_BINDINGS,
  )
  return toolValueReport(call.arguments, {
    rows: pairRows(rows, deps.bindings(), TWIN_2D_VIEW_BINDINGS),
    read: deps.read,
  })
}

/**
 * 提取绑定行用于跨实体对齐的局部键名。
 * @param row 绑定行信息
 */
function alignLabelOf(row: Twin2dBindingRow): string {
  return row.entitySlot === '' ? row.slotKey : row.entitySlot
}

/**
 * 获取指定实体对应的绑定行并替换为用于对齐的标签。
 * @param config 当前 2D 孪生配置
 * @param entityId 实体标识
 */
function alignRowsOf(
  config: Twin2dConfig,
  entityId: string,
): BindingRowInput[] {
  return expandSubSlotRows(
    twin2dRowsOfEntity(config, entityId),
    TWIN_2D_VIEW_BINDINGS,
  ).map((row) => ({
    ...row,
    label: alignLabelOf(row),
  }))
}

/**
 * 将源实体的绑定配置复制到目标实体。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function copyBindings(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): CopyPlan {
  const fromId = textArg(call, 'from_entity_id')
  const toId = textArg(call, 'to_entity_id')
  if (fromId === toId) throw new Error('源与目标是同一个实体，没什么可抄的')
  const config = twin2dConfigOf(deps)
  const bindings = deps.bindings()
  const fromRows = rowsOrThrow(config, fromId)
  const toRows = rowsOrThrow(config, toId)
  const match = copyMatchOf(call.arguments.match)
  const isDryRun = call.arguments.dry_run === true
  const plan = planCopyBindings({
    from: { rows: fromRows, bindings },
    to: { rows: toRows, bindings },
    match,
    isDryRun,
  })
  if (!isDryRun) {
    const keyMap = copyFieldKeyMap(fromRows, toRows, match, plan.copied)
    applyCopy(deps, bindings, plan.copied, keyMap)
  }
  return plan
}

/**
 * 获取指定实体的可绑定行列表，不存在时抛出错误。
 * @param config 当前 2D 孪生配置
 * @param entityId 实体标识
 */
function rowsOrThrow(
  config: Twin2dConfig,
  entityId: string,
): BindingRowInput[] {
  const found = alignRowsOf(config, entityId)
  if (found.length === 0) {
    throw new Error(`这张图里 ${entityId} 没有可绑的行，先读一次绑定`)
  }
  return found
}

/**
 * 将复制计划生成的绑定批量写入工作面。
 * @param deps 工作面依赖句柄
 * @param bindings 复制前的绑定列表
 * @param copied 待复制的绑定项列表
 * @param keyMap 源键到目标键的映射
 */
function applyCopy(
  deps: Twin2dSurfaceDeps,
  bindings: readonly BindingPayload[],
  copied: readonly CopiedBinding[],
  keyMap: ReadonlyMap<string, string>,
): void {
  const source = new Map(bindings.map((one) => [one.fieldKey, one]))
  const written: BindingPayload[] = []
  for (const one of copied) {
    const found = source.get(one.from_field_key)
    if (found === undefined) continue
    written.push(
      cloneCopiedBinding(deps.nodeId(), one.to_field_key, found, keyMap),
    )
  }
  if (written.length > 0) deps.writeMany(written)
}

/**
 * 读取必填的非空文本参数。
 * @param call 工具调用描述
 * @param name 参数名称
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}
