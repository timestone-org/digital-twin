/**
 * @fileoverview 工作台的两条取数路径：项目列表与当前项目的大屏列表。
 * 状态由 `useWorkbench` 持有，这里只负责把它填上。
 */
import type { ComputedRef, Ref } from 'vue'

import type { AuthUser } from '@dt/contracts'
import { takeProjects } from '@/features/dashboard/projectPrefetch'
import { listDashboards } from '@/api/dashboard'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'

export const DASHBOARD_PAGE_SIZE = 60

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
 * 拉项目列表，并把选中态校正到一个真实存在的项目上。
 * ⚠ 没有 `dashboard:view` 就一个请求都不发：工作台是路由守卫的兜底目的地，
 * 自身不挂 `meta.permissions`，两个 403 只会把落地页糊成一片错误态。
 * @param state 工作台状态
 * @param user 当前会话的用户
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
 * 拉当前项目下的大屏。
 * ⚠ 必须走竞态防护：切项目会连着发好几次，慢的那次后返回会盖掉快的那次，
 * 界面上显示的是上一个项目的屏，且没有任何报错。
 * @param state 工作台状态
 * @param raced 序号法竞态闸
 * @param query 当前页码与跨页搜索词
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

/** 处理首屏返回前输入的搜索词，以及删除末页最后一条后的页码回退。 */
export function createPageLoader(
  state: WorkbenchState,
  raced: RacedFetch,
  params: {
    page: Ref<number>
    search: Ref<string>
    serverSearch: Ref<boolean>
  },
) {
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
