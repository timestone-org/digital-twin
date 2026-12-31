/** @fileoverview 管理模型供应商目录、用途分配与消费方生效状态。 */
import { computed, ref, shallowRef, type Ref } from 'vue'
import type {
  AssistantCapability,
  LlmProvider,
  LlmProviderKind,
  LlmPurpose,
  PointEmbeddingRebuildMode,
  PointEmbeddingStatus,
} from '@dt/contracts'

import { probeCapability } from '@/api/assistant'
import { BizError } from '@/api/client'
import { readCapability, type KnowledgeCapability } from '@/api/knowledge'
import * as llm from '@/api/llmProviders'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

const PAGE_SIZE = 200 // 供应商列表单页拉取上限
const POINT_POLL_MS = 3000 // 向量重建状态检查间隔毫秒数

export const LLM_DISABLED_CODE = 52401 // 模型目录未启用错误码

/** 模型目录状态与操作接口。 */
export interface ModelCatalog {
  providers: Ref<LlmProvider[]>
  /** 当前部署支持的供应商形态清单。 */
  kinds: Ref<LlmProviderKind[]>
  purposes: Ref<LlmPurpose[]>
  assistant: Ref<AssistantCapability | null>
  knowledge: Ref<KnowledgeCapability | null>
  pointEmbedding: Ref<PointEmbeddingStatus | null>
  isRebuildingPoints: Ref<boolean>
  isLoading: Ref<boolean>
  error: Ref<string | null>
  /** 模型目录是否未启用。 */
  isDisabled: Ref<boolean>
  reload: () => Promise<void>
  /** 刷新各消费方的生效状态与点位向量状态。 */
  reloadEffective: () => Promise<void>
  reloadPointEmbedding: () => Promise<void>
  rebuildPoints: (
    mode?: PointEmbeddingRebuildMode,
  ) => Promise<PointEmbeddingStatus>
  assign: (
    purpose: string,
    providerId: string,
    modelName: string,
  ) => Promise<void>
  clear: (purpose: string) => Promise<void>
  remove: (provider: LlmProvider) => Promise<void>
  dispose: () => void
}

/** 模型目录内部共享状态容器。 */
interface State {
  providers: Ref<LlmProvider[]>
  kinds: Ref<LlmProviderKind[]>
  purposes: Ref<LlmPurpose[]>
  assistant: Ref<AssistantCapability | null>
  knowledge: Ref<KnowledgeCapability | null>
  pointEmbedding: Ref<PointEmbeddingStatus | null>
  isRebuildingPoints: Ref<boolean>
  isLoading: Ref<boolean>
  error: Ref<string | null>
  isDisabled: Ref<boolean>
  raced: RacedFetch
  effectiveRace: RacedFetch
  pointRace: RacedFetch
  pointTimer: ReturnType<typeof setTimeout> | null
  isDisposed: boolean
}

/** 模型目录基础数据加载结果。 */
interface Loaded {
  providers: LlmProvider[]
  kinds: LlmProviderKind[]
  purposes: LlmPurpose[]
}

/** 拉取供应商列表、接入形态与用途列表。 @param signal 中止信号 */
async function fetchCatalog(signal: AbortSignal): Promise<Loaded> {
  const [page, kinds, listed] = await Promise.all([
    llm.listProviders({ size: PAGE_SIZE }, signal),
    llm.listKinds(signal),
    llm.listPurposes(signal),
  ])
  return { providers: page.items, kinds, purposes: listed }
}

/** 停止点位向量状态刷新。 @param state 目录状态 */
function stopPointPolling(state: State): void {
  if (state.pointTimer !== null) {
    clearTimeout(state.pointTimer)
    state.pointTimer = null
  }
}

/** 按重建状态同步点位向量刷新计划。 @param state 目录状态 @param next 最新向量状态 */
function syncPointPolling(
  state: State,
  next: PointEmbeddingStatus | null,
): void {
  stopPointPolling(state)
  if (state.isDisposed || next === null || next.status !== 'rebuilding') return
  state.pointTimer = setTimeout(() => {
    state.pointTimer = null
    void reloadPointEmbedding(state)
  }, POINT_POLL_MS)
}

/** 刷新点位向量状态。 @param state 目录状态 */
async function reloadPointEmbedding(state: State): Promise<void> {
  await state.pointRace.run((signal) => llm.readPointEmbeddingStatus(signal), {
    ok: (next) => {
      if (state.isDisposed) return
      state.pointEmbedding.value = next
      syncPointPolling(state, next)
    },
    fail: () => {
      if (state.isDisposed) return
      state.pointEmbedding.value = null
      stopPointPolling(state)
    },
    settled: () => {},
  })
}

/** 刷新各消费方的生效状态。 @param state 目录状态 */
async function reloadEffective(state: State): Promise<void> {
  await Promise.all([
    state.effectiveRace.run(
      (signal) =>
        Promise.allSettled([probeCapability(), readCapability(signal)]),
      {
        ok: ([fromAssistant, fromKnowledge]) => {
          if (state.isDisposed) return
          state.assistant.value =
            fromAssistant.status === 'fulfilled' ? fromAssistant.value : null
          state.knowledge.value =
            fromKnowledge.status === 'fulfilled' ? fromKnowledge.value : null
        },
        fail: () => {},
        settled: () => {},
      },
    ),
    reloadPointEmbedding(state),
  ])
}

/** 触发点位语义向量重建。 @param state 目录状态 @param mode 重建模式 */
async function rebuildPoints(
  state: State,
  mode: PointEmbeddingRebuildMode = 'full',
): Promise<PointEmbeddingStatus> {
  state.isRebuildingPoints.value = true
  stopPointPolling(state)
  state.pointRace.cancel()
  try {
    const next = await llm.rebuildPointEmbeddings({ mode })
    if (!state.isDisposed) {
      state.pointRace.cancel()
      state.pointEmbedding.value = next
      syncPointPolling(state, next)
    }
    return next
  } finally {
    state.isRebuildingPoints.value = false
  }
}

/** 重新加载模型目录与消费方状态。 @param state 目录状态 */
async function reload(state: State): Promise<void> {
  state.isLoading.value = true
  state.error.value = null
  await Promise.all([
    state.raced.run(fetchCatalog, {
      ok: (loaded) => {
        state.providers.value = loaded.providers
        state.kinds.value = loaded.kinds
        state.purposes.value = loaded.purposes
        state.isDisabled.value = false
      },
      fail: (caught) => {
        state.isDisabled.value = isDisabledError(caught)
        state.error.value = state.isDisabled.value
          ? null
          : describeError(caught)
      },
      settled: () => (state.isLoading.value = false),
    }),
    reloadEffective(state),
  ])
}

/** 按当前用途分配同步各供应商的已分配用途列表。 @param state 目录状态 */
function syncAssigned(state: State): void {
  const purposes = state.purposes.value
  state.providers.value = state.providers.value.map((one) => ({
    ...one,
    assigned_purposes: purposes
      .filter((row) => row.provider_id === one.id)
      .map((row) => row.purpose),
  }))
}

/** 分配用途到指定供应商与模型。 @param state 目录状态 @param purpose 用途标识 @param providerId 供应商 ID @param modelName 模型名称 */
async function assign(
  state: State,
  purpose: string,
  providerId: string,
  modelName: string,
): Promise<void> {
  const updated = await llm.assignPurpose(purpose, {
    provider_id: providerId,
    model_name: modelName,
  })
  state.purposes.value = state.purposes.value.map((one) =>
    one.purpose === purpose ? updated : one,
  )
  syncAssigned(state)
}

/** 清除指定用途的绑定配置。 @param state 目录状态 @param purpose 用途标识 */
async function clear(state: State, purpose: string): Promise<void> {
  await llm.clearPurpose(purpose)
  state.purposes.value = state.purposes.value.map((one) =>
    one.purpose === purpose
      ? {
          ...one,
          provider_id: null,
          provider_name: null,
          model_name: null,
          updated_at: null,
        }
      : one,
  )
  syncAssigned(state)
}

/** 删除指定供应商并同步列表。 @param state 目录状态 @param provider 待删除供应商 */
async function remove(state: State, provider: LlmProvider): Promise<void> {
  await llm.deleteProvider(provider.id)
  state.providers.value = state.providers.value.filter(
    (one) => one.id !== provider.id,
  )
}

/** 创建模型目录状态管理器。 */
export function useModelCatalog(): ModelCatalog {
  const state: State = {
    providers: shallowRef<LlmProvider[]>([]),
    kinds: shallowRef<LlmProviderKind[]>([]),
    purposes: shallowRef<LlmPurpose[]>([]),
    assistant: shallowRef<AssistantCapability | null>(null),
    knowledge: shallowRef<KnowledgeCapability | null>(null),
    pointEmbedding: shallowRef<PointEmbeddingStatus | null>(null),
    isRebuildingPoints: ref(false),
    isLoading: ref(false),
    error: ref<string | null>(null),
    isDisabled: ref(false),
    raced: useRacedFetch(),
    effectiveRace: useRacedFetch(),
    pointRace: useRacedFetch(),
    pointTimer: null,
    isDisposed: false,
  }
  return {
    providers: state.providers,
    kinds: state.kinds,
    purposes: state.purposes,
    assistant: state.assistant,
    knowledge: state.knowledge,
    pointEmbedding: state.pointEmbedding,
    isRebuildingPoints: state.isRebuildingPoints,
    isLoading: state.isLoading,
    error: state.error,
    isDisabled: computed(() => state.isDisabled.value),
    reload: () => reload(state),
    reloadEffective: () => reloadEffective(state),
    reloadPointEmbedding: () => reloadPointEmbedding(state),
    rebuildPoints: (mode = 'full') => rebuildPoints(state, mode),
    assign: (purpose, providerId, modelName) =>
      assign(state, purpose, providerId, modelName),
    clear: (purpose) => clear(state, purpose),
    remove: (provider) => remove(state, provider),
    dispose: () => {
      state.isDisposed = true
      state.raced.cancel()
      state.effectiveRace.cancel()
      state.pointRace.cancel()
      stopPointPolling(state)
    },
  }
}

/** 判断异常是否表示模型目录未启用。 @param caught 捕获的异常 */
function isDisabledError(caught: unknown): boolean {
  return caught instanceof BizError && caught.code === LLM_DISABLED_CODE
}
