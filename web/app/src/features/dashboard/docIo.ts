/** @fileoverview 大屏文档的加载与保存 IO 工厂，包含防竞态加载、整树布局保存与元数据保存。 */
import type { Ref } from 'vue'
import type { DashboardPayload } from '@dt/contracts'
import { useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import {
  DASHBOARD_VERSION_CONFLICT_CODE,
  getDashboard,
  replaceLayout,
  updateDashboard,
  type DashboardPatchInput,
  type ReplaceLayoutInput,
} from '@/api/dashboard'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  MissingPointDependency,
  recoverMissingPointBindings,
} from './missingPointBindings'

// 版本冲突提示文案
export const VERSION_CONFLICT_MESSAGE =
  '大屏已由其他会话更新。请重新加载最新版本后再编辑，避免覆盖已有修改。'

/** 大屏文档读写所需的响应式状态与生命周期标记。 */
export interface DocState {
  dashboard: Ref<DashboardPayload | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string | null>
  conflict: Ref<string | null>
  /** 当前加载世代号，用于识别过期回执。 */
  loadGeneration?: number
  isDisposed?: boolean
}

/**
 * 卸载文档状态并取消未完成的加载请求。
 * @param state 文档状态对象
 * @param cancel 取消当前加载的回调
 */
export function disposeDoc(state: DocState, cancel: () => void): void {
  state.loadGeneration = (state.loadGeneration ?? 0) + 1
  state.isDisposed = true
  state.saving.value = false
  state.loading.value = false
  cancel()
}

/** 大屏文档加载选项。 */
export interface DashboardLoadOptions {
  /** 加载失败时是否保留当前已加载文档。 */
  retainCurrentOnError?: boolean
}

/**
 * 判断捕获的错误是否为大屏版本冲突。
 * @param caught 捕获的异常值
 */
function isVersionConflict(caught: unknown): boolean {
  return (
    caught instanceof BizError &&
    caught.code === DASHBOARD_VERSION_CONFLICT_CODE
  )
}

/**
 * 创建防竞态的大屏文档加载器。
 * @param state 文档状态对象
 */
export function createLoader(state: DocState): {
  load: (
    dashboardId: string,
    options?: DashboardLoadOptions,
  ) => Promise<DashboardPayload | null>
  dispose: () => void
} {
  const raced = useRacedFetch()

  /**
   * 加载指定大屏文档并更新状态。
   * @param dashboardId 目标大屏标识
   * @param options 加载控制选项
   */
  async function load(
    dashboardId: string,
    options: DashboardLoadOptions = {},
  ): Promise<DashboardPayload | null> {
    state.loadGeneration = (state.loadGeneration ?? 0) + 1
    state.isDisposed = false
    state.saving.value = false
    state.loading.value = true
    state.error.value = null
    state.conflict.value = null
    let settled: DashboardPayload | null = null
    await raced.run((signal) => getDashboard(dashboardId, signal), {
      ok: (loaded) => {
        state.dashboard.value = loaded
        settled = loaded
      },
      fail: (caught) => {
        state.error.value = describeError(caught)
        if (options.retainCurrentOnError !== true) state.dashboard.value = null
      },
      settled: () => (state.loading.value = false),
    })
    return settled
  }

  return { load, dispose: () => disposeDoc(state, raced.cancel) }
}

/**
 * 包装保存操作并统一管理保存态、版本冲突与错误反馈。
 * @param state 文档状态对象
 * @param action 实际执行的保存异步操作
 */
async function guarded(
  state: DocState,
  action: (stillCurrent: () => boolean) => Promise<DashboardPayload>,
): Promise<DashboardPayload | null> {
  if (state.isDisposed === true) return null
  const generation = state.loadGeneration ?? 0
  const current = state.dashboard.value
  /** 判断保存回执是否仍归属当前文档世代。 */
  const isCurrent = () =>
    generation === (state.loadGeneration ?? 0) &&
    state.isDisposed !== true &&
    state.dashboard.value?.id === current?.id
  state.saving.value = true
  state.error.value = null
  try {
    const saved = await action(
      () => isCurrent() && state.dashboard.value === current,
    )
    if (isCurrent() && state.dashboard.value === current) {
      state.dashboard.value = saved
      state.conflict.value = null
    }
    return saved
  } catch (caught) {
    if (!isCurrent()) return null
    if (caught instanceof MissingPointDependency) {
      state.error.value = caught.message
    } else if (isVersionConflict(caught)) {
      state.conflict.value = VERSION_CONFLICT_MESSAGE
    } else {
      state.error.value = describeError(caught)
    }
    return null
  } finally {
    if (isCurrent()) state.saving.value = false
  }
}

/**
 * 创建大屏整树布局保存器，支持失效点位绑定自动恢复重试。
 * @param state 文档状态对象
 */
export function createSaver(
  state: DocState,
): (input: ReplaceLayoutInput) => Promise<DashboardPayload | null> {
  return async (input) => {
    const current = state.dashboard.value
    if (current === null) return null
    return guarded(state, async (stillCurrent) => {
      try {
        return await replaceLayout(current.id, input)
      } catch (error) {
        const recovery = recoverMissingPointBindings(input, current, error)
        if (recovery === null || !stillCurrent()) throw error
        const saved = await replaceLayout(current.id, recovery.input)
        if (stillCurrent()) {
          useToast().warning(
            `已解除 ${recovery.removedCount} 条失效点位绑定，相关字段设为不绑定`,
          )
        }
        return saved
      }
    })
  }
}

/**
 * 创建大屏元数据保存器。
 * @param state 文档状态对象
 */
export function createMetaSaver(
  state: DocState,
): (patch: DashboardPatchInput) => Promise<DashboardPayload | null> {
  return async (patch) => {
    const current = state.dashboard.value
    if (current === null) return null
    return guarded(state, () =>
      updateDashboard(current.id, {
        ...patch,
        expectedVersion: current.rowVersion,
      }),
    )
  }
}
