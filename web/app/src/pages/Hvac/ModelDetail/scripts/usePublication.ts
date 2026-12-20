/** @fileoverview 点位绑定页签控制器，汇总状态、派生指标与交互操作。 */

import { onScopeDispose } from 'vue'
import type { AcModel } from '@dt/contracts'

import { emptyDraft } from '@/features/hvac/publication'
import { createPublicationActions } from './publicationActions'
import { createPublicationState, derive } from './publicationState'

/** 可绑定的模型级发布节点字段名。 */
type ModelNode = 'recommendationNodeId' | 'shutdownLossNodeId'

/**
 * 组合点位绑定页签的全部状态与操作方法。
 * @param modelId 当前模型标识访问器
 * @param model 当前模型访问器
 */
export function usePublication(
  modelId: () => string,
  model: () => AcModel | null,
) {
  const state = createPublicationState()
  const derived = derive(state, model, modelId)
  const { dispose, ...actions } = createPublicationActions(
    state,
    derived,
    modelId,
  )
  onScopeDispose(dispose)

  /**
   * 切换目标服务实例并重置已选节点草稿。
   * @param instanceId 目标服务实例标识
   */
  function selectInstance(instanceId: string): void {
    if (state.draft.value.instanceId === instanceId) return
    state.nodeLabels.value = new Map()
    state.draft.value = {
      ...emptyDraft(),
      instanceId,
      isEnabled: state.draft.value.isEnabled,
    }
  }

  /**
   * 更新模型级发布节点标识。
   * @param key 节点字段名
   * @param nodeId 节点标识
   */
  function selectModelNode(key: ModelNode, nodeId: string): void {
    state.draft.value = { ...state.draft.value, [key]: nodeId }
  }

  /**
   * 更新指定服务组合的发布节点标识。
   * @param setKey 服务组合键名
   * @param nodeId 节点标识
   */
  function selectSetNode(setKey: string, nodeId: string): void {
    state.draft.value = {
      ...state.draft.value,
      setNodes: { ...state.draft.value.setNodes, [setKey]: nodeId },
    }
  }

  /**
   * 设置是否启用自动发布。
   * @param isEnabled 是否启用
   */
  function setEnabled(isEnabled: boolean): void {
    state.draft.value = { ...state.draft.value, isEnabled }
  }

  return {
    ...state,
    ...derived,
    ...actions,
    selectInstance,
    selectModelNode,
    selectSetNode,
    setEnabled,
  }
}

/** 点位绑定页签控制器类型。 */
export type PublicationController = ReturnType<typeof usePublication>
