/** @fileoverview 工作台项目列表与大屏列表的数据加载操作。 */
import type { ComputedRef, Ref } from 'vue'

import type { AuthUser } from '@dt/contracts'
import { takeProjects } from '@/features/dashboard/projectPrefetch'
import { listDashboards } from '@/api/dashboard'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'

export const DASHBOARD_PAGE_SIZE = 60 // 工作台大屏列表单页数量

/** 工作台共享的数据与加载状态。 */
export interface WorkbenchState {
  canView: ComputedRef<boolean>
  projects: Ref<ProjectSummary[]>
  dashboards: Ref<DashboardSummary[]>
  dashboardTotal: Ref<number>
  selectedProjectId: Ref<string | null>
  isLoading: Ref<boolean>
  error: Ref<string | null>
}

/**
 * 加载项目列表并校正当前选中项目。
 * @param state 工作台状态
 * @param user 当前登录用户
 */
export async function loadProjects(
  state: WorkbenchState,
  user: AuthUser | null = null,
): Promise<void> {
  if (!state.canView.value) {
    state.projects.value = []
    return
  }
  try {
    const page = await takeProjects(user)
    state.projects.value = page.items
    state.error.value = null
    const selected = state.selectedProjectId.value
    if (!page.items.some((item) => item.id === selected)) {
      state.selectedProjectId.value = page.items[0]?.id ?? null
    }
  } catch (caught) {
    state.projects.value = []
    state.error.value = describeError(caught)
  }
}

/**
 * 加载当前选中项目下的大屏列表。
 * @param state 工作台状态
 * @param raced 查询调度控制对象
 * @param query 分页与搜索参数
 */
export async function loadDashboards(
  state: WorkbenchState,
  raced: RacedFetch,
  query: { page: number; q?: string | undefined } = { page: 1 },
): Promise<boolean> {
  let applied = false
  const projectId = state.selectedProjectId.value
  if (!state.canView.value || projectId === null) {
    raced.cancel()
    state.dashboards.value = []
    state.dashboardTotal.value = 0
    state.isLoading.value = false
    return false
  }
  state.isLoading.value = true
  await raced.run(
    (signal) =>
      listDashboards({
        projectId,
        size: DASHBOARD_PAGE_SIZE,
        signal,
        ...query,
      }),
    {
      ok: (page) => {
        applied = true
        state.dashboards.value = page.items
        state.dashboardTotal.value = page.total
        state.error.value = null
      },
      fail: (caught) => {
        state.dashboards.value = []
        state.dashboardTotal.value = 0
        state.error.value = describeError(caught)
      },
      settled: () => {
        state.isLoading.value = false
      },
    },
  )
  return applied
}

/**
 * 创建大屏列表的分页与检索加载函数。
 * @param state 工作台状态
 * @param raced 查询调度控制对象
 * @param params 分页与检索状态
 */
export function createPageLoader(
  state: WorkbenchState,
  raced: RacedFetch,
  params: {
    page: Ref<number>
    search: Ref<string>
    serverSearch: Ref<boolean>
  },
) {
  /** 按当前分页与检索条件重新加载大屏列表。 */
  async function reloadDashboards(): Promise<void> {
    const { page, search, serverSearch } = params
    const q = serverSearch.value ? search.value.trim() : ''
    const applied = await loadDashboards(state, raced, {
      page: page.value,
      q: q || undefined,
    })
    if (!applied) return
    if (!q) {
      serverSearch.value = state.dashboardTotal.value > DASHBOARD_PAGE_SIZE
      if (serverSearch.value && search.value.trim()) {
        await reloadDashboards()
        return
      }
    }
    if (page.value > 1 && state.dashboards.value.length === 0) {
      page.value = 1
      await reloadDashboards()
    }
  }
  return reloadDashboards
}
