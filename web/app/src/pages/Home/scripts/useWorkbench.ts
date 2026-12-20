/** @fileoverview 工作台状态管理，包含项目列表、大屏列表、筛选分页与选中态。 */
import {
  computed,
  ref,
  watch,
  onScopeDispose,
  type ComputedRef,
  type Ref,
} from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'

import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import { readLastProject, writeLastProject } from './lastProject'
import {
  createPageLoader,
  loadProjects,
  type WorkbenchState,
} from './workbenchLoad'

/** 工作台对外暴露的状态与操作集合。 */
export interface Workbench extends WorkbenchState {
  selectedProject: ComputedRef<ProjectSummary | null>
  search: Ref<string>
  page: Ref<number>
  goToPage: (page: number) => void
  submitSearch: () => void
  visibleDashboards: ComputedRef<DashboardSummary[]>
  load: () => Promise<void>
  reloadProjects: () => Promise<void>
  reloadDashboards: () => Promise<void>
  selectProject: (projectId: string) => void
}

/**
 * 按名称筛选大屏列表。
 * @param items 待筛选的大屏列表
 * @param keyword 搜索关键词
 */
function filterByName(
  items: readonly DashboardSummary[],
  keyword: string,
): DashboardSummary[] {
  const needle = keyword.trim().toLowerCase()
  return needle === ''
    ? [...items]
    : items.filter((item) => item.name.toLowerCase().includes(needle))
}

/** 提供工作台的项目、大屏列表及筛选分页状态与操作。 */
export function useWorkbench(): Workbench {
  const auth = useAuthStore()
  const state: WorkbenchState = {
    canView: computed(() => auth.can([PERMISSION_CODES.dashboardView])),
    projects: ref<ProjectSummary[]>([]),
    dashboards: ref<DashboardSummary[]>([]),
    dashboardTotal: ref(0),
    selectedProjectId: ref(readLastProject()),
    isLoading: ref(false),
    error: ref<string | null>(null),
  }

  const selectedProject = computed(
    () =>
      state.projects.value.find(
        (item) => item.id === state.selectedProjectId.value,
      ) ?? null,
  )

  const { serverSearch, ...controls } = useDashboardNavigation(state)
  /** 重新加载项目列表。 */
  const reloadProjects = (): Promise<void> => loadProjects(state, auth.user)
  watch(state.selectedProjectId, writeLastProject)
  /** 初始化加载工作台的项目与大屏数据。 */
  async function load(): Promise<void> {
    state.isLoading.value = true
    await reloadProjects()
    if (state.error.value === null) await controls.reloadDashboards()
    else state.isLoading.value = false
  }

  const visibleDashboards = computed(() =>
    serverSearch.value
      ? state.dashboards.value
      : filterByName(state.dashboards.value, controls.search.value),
  )
  /**
   * 切换当前选中的项目并加载其大屏列表。
   * @param projectId 目标项目标识
   */
  function selectProject(projectId: string): void {
    if (projectId === state.selectedProjectId.value) return
    state.selectedProjectId.value = projectId
    void controls.reloadDashboards()
  }
  return {
    ...state,
    ...controls,
    selectedProject,
    visibleDashboards,
    load,
    reloadProjects,
    selectProject,
  }
}

/**
 * 管理大屏列表的搜索与分页导航。
 * @param state 工作台当前状态
 */
function useDashboardNavigation(state: WorkbenchState) {
  const search = ref('')
  const raced = useRacedFetch()
  const page = ref(1)
  const serverSearch = ref(false)
  onScopeDispose(raced.cancel)

  const reloadDashboards = createPageLoader(state, raced, {
    page,
    search,
    serverSearch,
  })
  /**
   * 切换大屏列表页码并重新加载。
   * @param next 目标页码
   */
  function goToPage(next: number): void {
    page.value = next
    void reloadDashboards()
  }
  const submitSearch = useDashboardSearch(
    search,
    serverSearch,
    state,
    raced.cancel,
    goToPage,
  )
  watch(
    state.selectedProjectId,
    () => {
      raced.cancel()
      page.value = 1
      serverSearch.value = false
      search.value = ''
    },
    { flush: 'sync' },
  )
  return {
    search,
    page,
    goToPage,
    submitSearch,
    serverSearch,
    reloadDashboards,
  }
}

/**
 * 根据当前检索模式管理大屏搜索与触发逻辑。
 * @param search 搜索关键词状态
 * @param serverSearch 是否启用服务端检索
 * @param state 工作台当前状态
 * @param cancelPending 取消进行中查询的回调
 * @param goToPage 跳转页码的回调
 */
function useDashboardSearch(
  search: Ref<string>,
  serverSearch: Ref<boolean>,
  state: WorkbenchState,
  cancelPending: () => void,
  goToPage: (page: number) => void,
) {
  let debounce: ReturnType<typeof setTimeout> | undefined
  /** 立即执行当前搜索条件查询。 */
  function submitSearch(): void {
    clearTimeout(debounce)
    if (serverSearch.value) goToPage(1)
  }
  watch(
    search,
    (value, _, onCleanup) => {
      onCleanup(() => clearTimeout(debounce))
      if (!serverSearch.value) return
      cancelPending()
      state.isLoading.value = true
      if (!value.trim()) submitSearch()
      else debounce = setTimeout(submitSearch, 250)
    },
    { flush: 'sync' },
  )

  return submitSearch
}
