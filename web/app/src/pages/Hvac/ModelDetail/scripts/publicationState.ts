/** @fileoverview 点位绑定页签的响应式状态定义与只读派生计算。 */

import { computed, ref, shallowRef, type ComputedRef } from 'vue'
import type {
  AcModel,
  AcModelPublication,
  ModelPublishResult,
  OpcuaInstance,
} from '@dt/contracts'

import { formatSet } from '@/features/hvac/modelView'
import {
  emptyDraft,
  isDraftDirty,
  isDraftFullyBound,
  type PublicationDraft,
} from '@/features/hvac/publication'

/** 创建点位绑定页签的响应式状态集合。 */
export function createPublicationState() {
  return {
    draft: ref<PublicationDraft>(emptyDraft()),
    saved: shallowRef<AcModelPublication | null>(null),
    instances: shallowRef<readonly OpcuaInstance[]>([]),
    nodeLabels: shallowRef(new Map<string, string>()),
    isLoading: ref(false),
    isSaving: ref(false),
    isPublishing: ref(false),
    error: ref<string | null>(null),
    readError: ref<string | null>(null),
    publishResult: shallowRef<ModelPublishResult | null>(null),
    loadedFor: ref<string | null>(null),
  }
}

/** 点位绑定页签状态对象类型。 */
export type PublicationState = ReturnType<typeof createPublicationState>

/** 点位绑定页签只读派生状态。 */
export interface PublicationDerived {
  servingKeys: ComputedRef<readonly string[]>
  isDirty: ComputedRef<boolean>
  isFullyBound: ComputedRef<boolean>
  isPublicationConfirmed: ComputedRef<boolean>
  hasArtifact: ComputedRef<boolean>
}

/**
 * 计算点位绑定页签的只读派生状态。
 * @param state 点位绑定页签状态
 * @param model 当前模型访问器
 * @param modelId 当前模型标识访问器
 */
export function derive(
  state: PublicationState,
  model: () => AcModel | null,
  modelId: () => string,
): PublicationDerived {
  const servingKeys = computed(() =>
    (model()?.serving_sets ?? []).map(formatSet),
  )
  return {
    servingKeys,
    isPublicationConfirmed: computed(() => state.loadedFor.value === modelId()),
    isDirty: computed(() =>
      isDraftDirty(state.draft.value, state.saved.value, servingKeys.value),
    ),
    isFullyBound: computed(() =>
      isDraftFullyBound(state.draft.value, servingKeys.value),
    ),
    hasArtifact: computed(() => (model()?.trained_at ?? null) !== null),
  }
}
