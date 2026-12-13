/**
 * @fileoverview 工作台的状态：项目列表、当前项目的大屏列表、搜索过滤与选中态。
 * 取数本身在 `../workbenchLoad`。
 */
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
 * 按名字过滤，空关键词原样返回。
 * @param items 当前项目下的大屏
 * @param keyword 搜索框里的原始输入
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
  const reloadProjects = (): Promise<void> => loadProjects(state, auth.user)
  watch(state.selectedProjectId, writeLastProject)
  async function load(): Promise<void> {
    state.isLoading.value = true
    await reloadProjects()
    // 项目都没拉到就别拉大屏：它成功时会清掉错误，把失败伪装成「还没有任何项目」
    if (state.error.value === null) await controls.reloadDashboards()
    else state.isLoading.value = false
  }

  const visibleDashboards = computed(() =>
    serverSearch.value
      ? state.dashboards.value
      : filterByName(state.dashboards.value, controls.search.value),
  )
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

/** 搜索和翻页共用一个竞态控制器，切换项目同步丢弃旧查询。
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

/** 大项目由服务端搜索；小项目直接过滤已完整加载的列表。 */
function useDashboardSearch(
  search: Ref<string>,
  serverSearch: Ref<boolean>,
  state: WorkbenchState,
  cancelPending: () => void,
  goToPage: (page: number) => void,
) {
  let debounce: ReturnType<typeof setTimeout> | undefined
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
