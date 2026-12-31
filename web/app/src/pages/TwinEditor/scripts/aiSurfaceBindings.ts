/** @fileoverview 孪生工作面的绑定工具分发，提供绑定清单查询、绑定复制、实时读数读取与保存能力。 */
import type { AssistantToolCall, BindingPayload } from '@dt/contracts'
import {
  TWIN_VIEW_BINDINGS,
  twinBindingRows,
  type TwinBindingRow,
  type TwinConfig,
} from '@dt/twin-config'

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

import type { TwinSurfaceDeps } from './aiSurfaceTypes'

// 孪生工作面支持的绑定工具名称列表
export const TWIN_BINDING_TOOLS = [
  'dashboard.read_bindings',
  'dashboard.copy_bindings',
  'dashboard.read_values',
  'dashboard.save',
] as const

// 数组绑定槽键到中文名称的映射
const SLOT_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  TWIN_VIEW_BINDINGS.map((spec) => [spec.key, spec.label]),
)

const SUB_MARK = '::' // 同一实体内子行标识分隔符

/**
 * 执行绑定相关工具，不匹配时返回 null。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
export function runTwinBindingTool(
  deps: TwinSurfaceDeps,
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
 * 校验工具参数中的节点标识是否属于当前编辑的孪生节点。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
export function sameNodeOrThrow(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): void {
  const given = call.arguments.node_id
  if (typeof given === 'string' && given !== deps.nodeId()) {
    throw new Error(`这一页只编 ${deps.nodeId()} 这一段孪生，动不了 ${given}`)
  }
}

/**
 * 获取当前已加载的孪生配置，未就绪时抛错。
 * @param deps 工作面依赖句柄
 */
function configOf(deps: TwinSurfaceDeps): TwinConfig {
  const config = deps.config()
  if (config === null) throw new Error('孪生配置还没读出来')
  return config
}

/**
 * 展开配置中的可绑定行及其子槽位行。
 * @param config 归一化后的孪生配置
 */
function expandedTwinRows(config: TwinConfig): TwinBindingRow[] {
  return expandSubSlotRows(twinBindingRows(config), TWIN_VIEW_BINDINGS)
}

/**
 * 查询当前孪生节点的绑定清单与可绑行信息。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function readBindings(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): BindingReport {
  sameNodeOrThrow(deps, call)
  return rowsBindingReport({
    nodeId: deps.nodeId(),
    moduleType: deps.moduleType(),
    nodeLabel: deps.nodeLabel(),
    rows: expandedTwinRows(configOf(deps)),
    bindings: deps.bindings(),
    slotLabels: SLOT_LABELS,
    query: bindingReportQuery(call.arguments),
  })
}

/**
 * 读取当前孪生节点的实时点位读数报告。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function readValues(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): ToolValueReport {
  sameNodeOrThrow(deps, {
    ...call,
    arguments: {
      ...call.arguments,
      node_id: optionalReadNodeId(call.arguments),
    },
  })
  const rows = expandedTwinRows(configOf(deps))
  return toolValueReport(call.arguments, {
    rows: pairRows(rows, deps.bindings(), TWIN_VIEW_BINDINGS),
    read: deps.read,
  })
}

/**
 * 提取用于跨实体绑定对齐的槽位键或子字段名。
 * @param row 绑定行信息
 */
function alignLabelOf(row: TwinBindingRow): string {
  const marker = row.entityId.indexOf(SUB_MARK)
  return marker < 0 ? row.slotKey : row.entityId.slice(marker + SUB_MARK.length)
}

/**
 * 筛选指定实体的绑定行并将标签转换为对齐键。
 * @param rows 展开后的绑定行列表
 * @param entityId 实体标识
 */
function alignRowsOf(
  rows: readonly TwinBindingRow[],
  entityId: string,
): BindingRowInput[] {
  const prefix = `${entityId}${SUB_MARK}`
  return rows
    .filter(
      (row) => row.entityId === entityId || row.entityId.startsWith(prefix),
    )
    .map((row) => ({ ...row, label: alignLabelOf(row) }))
}

/**
 * 将源实体的绑定配置复制到目标实体，支持试运行预览。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function copyBindings(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): CopyPlan {
  const fromId = textArg(call, 'from_entity_id')
  const toId = textArg(call, 'to_entity_id')
  if (fromId === toId) throw new Error('源与目标是同一个实体，没什么可抄的')
  const rows = expandedTwinRows(configOf(deps))
  const bindings = deps.bindings()
  const fromRows = rowsOrThrow(rows, fromId)
  const toRows = rowsOrThrow(rows, toId)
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
 * 查找指定实体的对齐绑定行，不存在时抛错。
 * @param rows 展开后的绑定行列表
 * @param entityId 实体标识
 */
function rowsOrThrow(
  rows: readonly TwinBindingRow[],
  entityId: string,
): BindingRowInput[] {
  const found = alignRowsOf(rows, entityId)
  if (found.length === 0) {
    throw new Error(`这段孪生里 ${entityId} 没有可绑的行，先读一次绑定`)
  }
  return found
}

/**
 * 将复制计划生成的绑定批量写入目标实体。
 * @param deps 工作面依赖句柄
 * @param bindings 操作前的绑定列表
 * @param copied 待写入的复制项列表
 * @param keyMap 源字段键到目标字段键的映射
 */
function applyCopy(
  deps: TwinSurfaceDeps,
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
 * 读取必填的非空文本参数，缺失或无效时抛错。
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
