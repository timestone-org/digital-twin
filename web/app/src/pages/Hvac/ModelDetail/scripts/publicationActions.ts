/** @fileoverview 点位绑定页签的读取、保存、解绑与单次下发。 */

import type { AcModelPublication, OpcuaInstance } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import {
  draftOf,
  emptyDraft,
  toPublicationInput,
} from '@/features/hvac/publication'
import type { PublicationDerived, PublicationState } from './publicationState'

const INSTANCE_LIMIT = 100 // 单次拉取实例数量上限
const PUBLICATION_NOT_FOUND = 41625 // 发布配置不存在业务错误码

/** 点位绑定异步操作的作用域守卫。 */
interface ActionScope {
  modelId: () => string
  currentGeneration: () => number
}

/**
 * 创建点位绑定页签的读写与下发操作集合。
 * @param state 点位绑定页签状态
 * @param derived 点位绑定派生状态
 * @param modelId 当前模型标识访问器
 */
export function createPublicationActions(
  state: PublicationState,
  derived: PublicationDerived,
  modelId: () => string,
) {
  const publication = useRacedFetch()
  let generation = 0
  const scope: ActionScope = {
    modelId,
    currentGeneration: () => generation,
  }

  /** 重置点位绑定页签状态并取消进行中的读取。 */
  function reset(): void {
    generation += 1
    publication.cancel()
    state.loadedFor.value = null
    state.saved.value = null
    state.draft.value = emptyDraft()
    state.nodeLabels.value = new Map()
    state.publishResult.value = null
    state.error.value = null
    state.readError.value = null
    state.isLoading.value = false
    state.isSaving.value = false
    state.isPublishing.value = false
  }

  return {
    load: () => load(state, derived, scope, publication),
    save: () => save(state, derived, scope),
    unbind: () => unbind(state, scope),
    publishNow: () => publishNow(state, scope),
    reset,
    dispose: () => {
      generation += 1
      publication.cancel()
    },
  }
}

/**
 * 判断异步操作结果是否仍归属当前模型与当前操作周期。
 * @param state 点位绑定页签状态
 * @param scope 操作作用域守卫
 * @param targetId 目标模型标识
 * @param gen 发起操作时的代次标识
 */
function isActionCurrent(
  state: PublicationState,
  scope: ActionScope,
  targetId: string,
  gen: number,
): boolean {
  return (
    scope.currentGeneration() === gen &&
    scope.modelId() === targetId &&
    state.loadedFor.value === targetId
  )
}

/**
 * 判断当前是否处于保存或下发过程中。
 * @param state 点位绑定页签状态
 */
function isBusy(state: PublicationState): boolean {
  return state.isSaving.value || state.isPublishing.value
}

/**
 * 加载可用服务实例及当前模型的已保存点位绑定配置。
 * @param state 点位绑定页签状态
 * @param derived 点位绑定派生状态
 * @param scope 操作作用域守卫
 * @param publication 读取请求控制器
 */
async function load(
  state: PublicationState,
  derived: PublicationDerived,
  scope: ActionScope,
  publication: RacedFetch,
): Promise<void> {
  const targetId = scope.modelId()
  if (state.loadedFor.value === targetId && derived.isDirty.value) return
  const gen = scope.currentGeneration()
  state.loadedFor.value = null
  state.isLoading.value = true
  state.error.value = null
  state.readError.value = null
  await publication.run(
    async (signal) => {
      const [instances, saved] = await Promise.all([
        listInstances(),
        readPublication(targetId, signal),
      ])
      return { instances, saved }
    },
    {
      ok: ({ instances, saved }) => {
        if (scope.currentGeneration() !== gen || scope.modelId() !== targetId)
          return
        state.instances.value = instances
        state.saved.value = saved
        state.draft.value =
          saved === null
            ? emptyDraft()
            : draftOf(saved, derived.servingKeys.value)
        state.loadedFor.value = targetId
      },
      fail: (caught) => {
        if (scope.currentGeneration() !== gen || scope.modelId() !== targetId)
          return
        state.readError.value = describeError(caught)
      },
      settled: () => {
        if (scope.currentGeneration() === gen) state.isLoading.value = false
      },
    },
  )
}

/**
 * 保存当前编辑的点位绑定配置。
 * @param state 点位绑定页签状态
 * @param derived 点位绑定派生状态
 * @param scope 操作作用域守卫
 */
async function save(
  state: PublicationState,
  derived: PublicationDerived,
  scope: ActionScope,
): Promise<boolean> {
  const targetId = scope.modelId()
  if (state.loadedFor.value !== targetId || isBusy(state)) return false
  const gen = scope.currentGeneration()
  state.isSaving.value = true
  state.error.value = null
  try {
    const saved = await hvac.putModelPublication(
      targetId,
      toPublicationInput(
        state.draft.value,
        derived.servingKeys.value,
        state.saved.value,
      ),
    )
    if (!isActionCurrent(state, scope, targetId, gen)) return false
    state.saved.value = saved
    state.draft.value = draftOf(saved, derived.servingKeys.value)
    return true
  } catch (caught) {
    if (isActionCurrent(state, scope, targetId, gen)) {
      state.error.value = describeError(caught)
    }
    return false
  } finally {
    if (scope.currentGeneration() === gen) state.isSaving.value = false
  }
}

/**
 * 解除当前模型的全部点位绑定配置。
 * @param state 点位绑定页签状态
 * @param scope 操作作用域守卫
 */
async function unbind(
  state: PublicationState,
  scope: ActionScope,
): Promise<boolean> {
  const targetId = scope.modelId()
  if (state.loadedFor.value !== targetId || isBusy(state)) return false
  const gen = scope.currentGeneration()
  state.isSaving.value = true
  state.error.value = null
  try {
    await hvac.deleteModelPublication(targetId)
    if (!isActionCurrent(state, scope, targetId, gen)) return false
    state.saved.value = null
    state.draft.value = emptyDraft()
    state.publishResult.value = null
    return true
  } catch (caught) {
    if (isActionCurrent(state, scope, targetId, gen)) {
      state.error.value = describeError(caught)
    }
    return false
  } finally {
    if (scope.currentGeneration() === gen) state.isSaving.value = false
  }
}

/**
 * 立即执行一次模型结果下发并刷新绑定状态。
 * @param state 点位绑定页签状态
 * @param scope 操作作用域守卫
 */
async function publishNow(
  state: PublicationState,
  scope: ActionScope,
): Promise<boolean> {
  const targetId = scope.modelId()
  if (state.loadedFor.value !== targetId || isBusy(state)) return false
  const gen = scope.currentGeneration()
  state.isPublishing.value = true
  state.error.value = null
  try {
    const result = await hvac.publishModelNow(targetId)
    if (!isActionCurrent(state, scope, targetId, gen)) return false
    state.publishResult.value = result
    await refreshSaved(state, scope, targetId, gen)
    return isActionCurrent(state, scope, targetId, gen)
  } catch (caught) {
    if (isActionCurrent(state, scope, targetId, gen)) {
      state.error.value = describeError(caught)
    }
    return false
  } finally {
    if (scope.currentGeneration() === gen) state.isPublishing.value = false
  }
}

/**
 * 刷新当前模型的已保存发布配置，失败时保留现有配置。
 * @param state 点位绑定页签状态
 * @param scope 操作作用域守卫
 * @param targetId 目标模型标识
 * @param gen 发起操作时的代次标识
 */
async function refreshSaved(
  state: PublicationState,
  scope: ActionScope,
  targetId: string,
  gen: number,
): Promise<void> {
  try {
    const latest = await readPublication(targetId)
    if (isActionCurrent(state, scope, targetId, gen)) {
      state.saved.value = latest
    }
    // eslint-disable-next-line no-empty
  } catch {}
}

/** 查询可选的 OPC UA 服务实例列表。 */
async function listInstances(): Promise<readonly OpcuaInstance[]> {
  const page = await opcua.listInstances({ page: 1, size: INSTANCE_LIMIT })
  return page.items
}

/**
 * 读取指定模型的点位绑定配置，未配置时返回空值。
 * @param modelId 模型标识
 * @param signal 请求取消信号
 */
async function readPublication(
  modelId: string,
  signal?: AbortSignal,
): Promise<AcModelPublication | null> {
  try {
    return await hvac.getModelPublication(modelId, signal)
  } catch (caught) {
    if (
      caught instanceof BizError &&
      caught.status === 404 &&
      caught.code === PUBLICATION_NOT_FOUND
    )
      return null
    throw caught
  }
}
