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

/** 一次拉多少个实例 / 节点。⚠ 超了要说出来，不许静默截断。 */
const INSTANCE_LIMIT = 100

const PUBLICATION_NOT_FOUND = 41625

interface ActionScope {
  modelId: () => string
  currentGeneration: () => number
}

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

function isBusy(state: PublicationState): boolean {
  return state.isSaving.value || state.isPublishing.value
}

async function load(
  state: PublicationState,
  derived: PublicationDerived,
  scope: ActionScope,
  publication: RacedFetch,
): Promise<void> {
  const targetId = scope.modelId()
  // 同一模型已经核实且有草稿时，保留尚未保存的改动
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
 * 下发完重读配置：心跳落在配置行上。
 * ⚠ 重读失败保留手上那份——下发本身已经成功，清成 null 会让一个配好的模型
 * 看起来像没配过，下一次保存就整份盖掉线上的绑定。
 * @param state 页签状态
 * @param scope 当前模型与代次守卫
 * @param targetId 发起下发的模型 id
 * @param gen 发起下发时的代次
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
  } catch {
    // 心跳暂时是旧的，配置本身没变
  }
}

async function listInstances(): Promise<readonly OpcuaInstance[]> {
  const page = await opcua.listInstances({ page: 1, size: INSTANCE_LIMIT })
  return page.items
}

/**
 * 读已保存的配置。⚠ 没配过是 404，**那是正常状态不是错误**——按错误处理会让
 * 一个还没配过的模型顶着一条红色横幅。其余失败照样抛：当成「没配过」的话，
 * 下一次保存会整份盖掉线上那份绑定。
 * @param modelId 模型 id
 * @param signal 中止信号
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
