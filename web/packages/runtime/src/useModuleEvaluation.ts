/** @fileoverview 单格模块求值逻辑，汇总绑定值、运行状态、元信息与状态浮层决策。 */
import type {
  BindingView,
  ModuleConnectionState,
  ModuleManifest,
  ModuleMeta,
  ModuleStatus,
} from '@dt/contracts'
import { computed, type ComputedRef } from 'vue'

import {
  computeModuleStatus,
  countUnboundRequired,
  resolveOverlayStatus,
  type ModuleStatusInput,
} from './moduleStatus'
import {
  computeModuleValues,
  type BindingValueReader,
  type ModuleValues,
} from './moduleValues'

/** 模块求值输入参数。 */
export interface ModuleEvaluationInput {
  /** 返回模块清单。 */
  manifest: () => ModuleManifest | undefined
  /** 返回节点绑定列表。 */
  bindings: () => readonly BindingView[]
  /** 返回节点标识。 */
  nodeId: () => string | undefined
  /** 返回绑定值读取器。 */
  read: () => BindingValueReader
  /** 返回当前节点是否处于渲染错误态。 */
  hasRenderError: () => boolean
  /** 返回节点是否作为联动源参与交互。 */
  interactive: () => boolean | undefined
  /** 返回当前联动激活值。 */
  activeValue: () => string
  /** 返回是否保持当前激活值。 */
  holdActiveValue: () => boolean
  /** 返回实时通道连接状态。 */
  connectionState: () => ModuleConnectionState | undefined
}

/** 模块求值输出结果。 */
export interface ModuleEvaluation {
  /** 响应式绑定求值结果。 */
  evaluated: ComputedRef<ModuleValues>
  /** 响应式模块元信息。 */
  meta: ComputedRef<ModuleMeta>
  /** 是否展示状态浮层。 */
  showStatusOverlay: ComputedRef<boolean>
  /** 应展示的状态浮层档位；`null` 表示不展示。 */
  overlayStatus: ComputedRef<ModuleStatus | null>
}

/**
 * 组装模块状态计算所需的输入对象。
 * @param input 求值输入参数
 * @param values 当前绑定求值结果
 * @param connection 当前连接状态
 */
function statusInputOf(
  input: ModuleEvaluationInput,
  values: ModuleValues,
  connection: ModuleConnectionState | undefined,
): ModuleStatusInput {
  return {
    hasRenderError: input.hasRenderError(),
    unboundRequiredCount: countUnboundRequired(
      input.manifest()?.bindings ?? [],
      input.bindings(),
    ),
    tally: values.tally,
    hasStaleData: Object.values(values.slots).some(
      (slot) => slot.isStale === true,
    ),
    ...(connection === undefined ? {} : { connectionState: connection }),
  }
}

/**
 * 提取首条绑定槽错误原因文案。
 * @param errors 槽错误原因映射
 */
function firstReason(errors: Readonly<Record<string, string>>): string {
  const [first] = Object.entries(errors)
  return first === undefined ? '' : `${first[0]}：${first[1]}`
}

/**
 * 创建单格模块的响应式求值与状态计算。
 * @param input 模块求值输入参数
 */
export function useModuleEvaluation(
  input: ModuleEvaluationInput,
): ModuleEvaluation {
  const evaluated = computed(() =>
    computeModuleValues({
      specs: input.manifest()?.bindings ?? [],
      bindings: input.bindings(),
      read: input.read(),
    }),
  )

  const connectionState = computed(() => input.connectionState())

  const statusInput = computed(() =>
    statusInputOf(input, evaluated.value, connectionState.value),
  )

  const status = computed(() => computeModuleStatus(statusInput.value))

  const ownsStatus = computed(
    () => input.manifest()?.ownsStatusDisplay === true,
  )

  const overlayStatus = computed(() =>
    resolveOverlayStatus(ownsStatus.value, status.value, statusInput.value),
  )

  const meta = computed<ModuleMeta>(() => {
    const value: ModuleMeta = { status: status.value }
    const nodeId = input.nodeId()
    if (nodeId !== undefined) value.nodeId = nodeId
    if (ownsStatus.value) value.slots = evaluated.value.slots
    if (evaluated.value.valueTimeMs !== null) {
      value.valueTimeMs = evaluated.value.valueTimeMs
    }
    const reason = firstReason(evaluated.value.errors)
    if (reason !== '') value.errorMessage = reason
    const interactive = input.interactive()
    if (interactive !== undefined) value.interactive = interactive
    const activeValue = input.activeValue()
    if (activeValue !== '') {
      value.activeValue = activeValue
      if (input.holdActiveValue()) value.holdActiveValue = true
    }
    if (connectionState.value !== undefined) {
      value.connectionState = connectionState.value
    }
    return value
  })

  return {
    evaluated,
    meta,
    showStatusOverlay: computed(() => overlayStatus.value !== null),
    overlayStatus,
  }
}
