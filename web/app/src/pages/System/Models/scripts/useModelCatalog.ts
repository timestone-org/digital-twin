/**
 * @fileoverview 模型管理页的状态：供应商清单、用途分配、两个消费方此刻的能力面。
 *
 * ⚠ 四份数据一起拉、各自失败各自说：供应商拉不到不该把用途那一栏也遮成红的，
 * 助手没部署更不该让整页空白——那时供应商与用途照常能配，只是「当前生效」
 * 那一栏写着助手没接。
 * ⚠ 取数走 `useRacedFetch`：连点两下刷新时慢的那一次后返回会盖掉快的那一次。
 */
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

/** 一次拉多少路供应商。后端上限 200，而供应商不会有这么多 */
const PAGE_SIZE = 200
/** 向量重建期间的进度轮询间隔。 */
const POINT_POLL_MS = 3000

/** 后端「目录没开」那一条错误码，见 platform `apps/llm_providers/errors.py`。 */
export const LLM_DISABLED_CODE = 52401

export interface ModelCatalog {
  providers: Ref<LlmProvider[]>
  /** 这套部署接得了哪几种供应商；表单按它摆格子 */
  kinds: Ref<LlmProviderKind[]>
  purposes: Ref<LlmPurpose[]>
  assistant: Ref<AssistantCapability | null>
  knowledge: Ref<KnowledgeCapability | null>
  pointEmbedding: Ref<PointEmbeddingStatus | null>
  isRebuildingPoints: Ref<boolean>
  isLoading: Ref<boolean>
  error: Ref<string | null>
  /** 目录整个没开（后端 503）：给一句指向配置项的话 */
  isDisabled: Ref<boolean>
  reload: () => Promise<void>
  /** 只重拉消费方的能力面与点位向量状态（改完分配之后看有没有跟上） */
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

/** 页面持有的那几格状态，函数之间靠它传，不靠闭包。 */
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
  pointTimer: ReturnType<typeof setTimeout> | null
  isDisposed: boolean
}

interface Loaded {
  providers: LlmProvider[]
  kinds: LlmProviderKind[]
  purposes: LlmPurpose[]
}

async function fetchCatalog(signal: AbortSignal): Promise<Loaded> {
  const [page, kinds, listed] = await Promise.all([
    llm.listProviders({ size: PAGE_SIZE }, signal),
    llm.listKinds(signal),
    llm.listPurposes(signal),
  ])
  return { providers: page.items, kinds, purposes: listed }
}

function stopPointPolling(state: State): void {
  if (state.pointTimer !== null) {
    clearTimeout(state.pointTimer)
    state.pointTimer = null
  }
}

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

async function reloadPointEmbedding(state: State): Promise<void> {
  try {
    const next = await llm.readPointEmbeddingStatus()
    if (state.isDisposed) return
    state.pointEmbedding.value = next
    syncPointPolling(state, next)
  } catch {
    if (state.isDisposed) return
    state.pointEmbedding.value = null
    stopPointPolling(state)
  }
}

async function reloadEffective(state: State): Promise<void> {
  // ⚠ 全部用 allSettled：任何一个没部署都只是那一栏缺席
  const [fromAssistant, fromKnowledge, fromPointEmbedding] =
    await Promise.allSettled([
      probeCapability(),
      readCapability(),
      llm.readPointEmbeddingStatus(),
    ])
  if (state.isDisposed) return
  state.assistant.value =
    fromAssistant.status === 'fulfilled' ? fromAssistant.value : null
  state.knowledge.value =
    fromKnowledge.status === 'fulfilled' ? fromKnowledge.value : null
  const nextPoint =
    fromPointEmbedding.status === 'fulfilled' ? fromPointEmbedding.value : null
  state.pointEmbedding.value = nextPoint
  syncPointPolling(state, nextPoint)
}

async function rebuildPoints(
  state: State,
  mode: PointEmbeddingRebuildMode = 'full',
): Promise<PointEmbeddingStatus> {
  state.isRebuildingPoints.value = true
  try {
    const next = await llm.rebuildPointEmbeddings({ mode })
    if (!state.isDisposed) {
      state.pointEmbedding.value = next
      syncPointPolling(state, next)
    }
    return next
  } finally {
    state.isRebuildingPoints.value = false
  }
}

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

/** 按当前用途分配重算每一路身上的 `assigned_purposes`，删除的拦截与「用途」列都读它。 */
function syncAssigned(state: State): void {
  const purposes = state.purposes.value
  state.providers.value = state.providers.value.map((one) => ({
    ...one,
    assigned_purposes: purposes
      .filter((row) => row.provider_id === one.id)
      .map((row) => row.purpose),
  }))
}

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

async function remove(state: State, provider: LlmProvider): Promise<void> {
  await llm.deleteProvider(provider.id)
  state.providers.value = state.providers.value.filter(
    (one) => one.id !== provider.id,
  )
}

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
      stopPointPolling(state)
    },
  }
}

function isDisabledError(caught: unknown): boolean {
  // ⚠ 按码分支，不按 message：文案会改
  return caught instanceof BizError && caught.code === LLM_DISABLED_CODE
}
