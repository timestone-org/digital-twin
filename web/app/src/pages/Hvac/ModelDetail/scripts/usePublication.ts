/**
 * @fileoverview 点位绑定页签的组装：状态 + 派生量 + 动作 + 几个选择动作。
 *
 * 状态在 `publicationState.ts`，动作在 `publicationActions.ts`。
 */
import { onScopeDispose, watch } from 'vue'
import type { AcModel } from '@dt/contracts'

import { emptyDraft } from '@/features/hvac/publication'
import { createPublicationActions } from './publicationActions'
import { createPublicationState, derive } from './publicationState'

type ModelNode = 'recommendationNodeId' | 'shutdownLossNodeId'

/**
 * 点位绑定页签的全部状态与动作。
 * @param modelId 当前模型 id
 * @param model 当前模型；服务组合从它来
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

  // 换实例就换节点清单
  watch(
    () => state.draft.value.instanceId,
    (instanceId) => {
      void actions.loadNodes(instanceId)
    },
  )

  /** 选实例。⚠ 换实例必须清掉已选的点位：那些 node_id 属于旧实例。 */
  function selectInstance(instanceId: string): void {
    if (state.draft.value.instanceId === instanceId) return
    state.draft.value = {
      ...emptyDraft(),
      instanceId,
      isEnabled: state.draft.value.isEnabled,
    }
  }

  function selectModelNode(key: ModelNode, nodeId: string): void {
    state.draft.value = { ...state.draft.value, [key]: nodeId }
  }

  function selectSetNode(setKey: string, nodeId: string): void {
    state.draft.value = {
      ...state.draft.value,
      setNodes: { ...state.draft.value.setNodes, [setKey]: nodeId },
    }
  }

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

export type PublicationController = ReturnType<typeof usePublication>
