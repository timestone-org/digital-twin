/**
 * @fileoverview 大屏文档的 IO 工厂：防竞态加载器与两条保存轴（整树替换/元数据）。
 * 状态引用由 `useDashboardDoc` 持有并注入，这里只装配行为。
 * ⚠ 版本冲突（41007）落 `conflict` 交界面走「重新加载」，绝不静默重试或覆盖
 * （ADR-0012）。其余 409（如绑定槽撞键）走普通错误：它们不是「别人改过」，
 * 重新加载既丢掉手上的改动、也修不好这次保存。
 */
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

/** 版本冲突时给用户看的一句话。 */
export const VERSION_CONFLICT_MESSAGE =
  '这张大屏在别处被改过，你手上的版本旧了。请重新加载后再改，避免覆盖别人的改动。'

export interface DocState {
  dashboard: Ref<DashboardPayload | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string | null>
  conflict: Ref<string | null>
  /** 加载/重载时推进；旧保存回执只能返回调用方，不得回填新资源状态。 */
  loadGeneration?: number
  isDisposed?: boolean
}

/** 卸载时作废已发送回执；重新加载可再次建立可用资源。 */
export function disposeDoc(state: DocState, cancel: () => void): void {
  state.loadGeneration = (state.loadGeneration ?? 0) + 1
  state.isDisposed = true
  state.saving.value = false
  state.loading.value = false
  cancel()
}

export interface DashboardLoadOptions {
  /** 重载失败时保留当前文档，让编辑草稿仍可继续保存。 */
  retainCurrentOnError?: boolean
}

/**
 * 这个错误是不是「你的版本旧了」。⚠ 只按码分支，不按 message、也不按状态码：
 * `BizError` 必出自统一信封，code 一定真实；HTTP 409 还住着 41005/41006 这类
 * 撞键冲突，按状态码认会把它们也说成「被别人改过」。
 */
function isVersionConflict(caught: unknown): boolean {
  return (
    caught instanceof BizError &&
    caught.code === DASHBOARD_VERSION_CONFLICT_CODE
  )
}

/** 只有最后一次发起的加载能写状态；乱序返回的那些一律丢弃。 */
export function createLoader(state: DocState): {
  load: (
    dashboardId: string,
    options?: DashboardLoadOptions,
  ) => Promise<DashboardPayload | null>
  dispose: () => void
} {
  const raced = useRacedFetch()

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
    // 只有仍是最后一次的那回合会写它，故它就是本次调用该返回的东西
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

/** 一次保存动作的公共外壳：忙碌态、409 与其余错误的口径都在这里。 */
async function guarded(
  state: DocState,
  action: (stillCurrent: () => boolean) => Promise<DashboardPayload>,
): Promise<DashboardPayload | null> {
  if (state.isDisposed === true) return null
  const generation = state.loadGeneration ?? 0
  const current = state.dashboard.value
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

/** 整树替换。 */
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
        // 第一次校验没有落库，同一行版本下重新提交清理过的绑定。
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

/** 元数据轴保存；成功后当前载荷换成新版本，行版本被推进。 */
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
