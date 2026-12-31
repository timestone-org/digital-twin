/** @fileoverview 层级图项目分页列表、搜索与摘要同步。 */
import { listProjects } from '@/api/hierarchy'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { HierarchyProject, HierarchySummary } from '@dt/contracts'
import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

const PAGE_SIZE = 20 // 项目列表每页条数

/**
 * 管理层级图项目分页列表，并在当前项目保存后同步对应摘要。
 * @param savedProject 当前已保存项目的响应式引用
 * @param fail 列表加载失败时的处理回调
 * @param clearError 列表加载成功时清除错误的回调
 */
export function useHierarchyProjectList(
  savedProject: Readonly<Ref<HierarchyProject | null>>,
  fail: (error: unknown) => void,
  clearError: () => void,
) {
  const list = useProjectPage(fail, clearError)
  watch(savedProject, (project) => {
    if (project)
      list.items.value = list.items.value.map((item) =>
        item.id === project.id ? project : item,
      )
  })
  /**
   * 跳转到指定页码并重新加载列表。
   * @param page 目标页码
   */
  async function goToPage(page: number): Promise<void> {
    list.page.value = page
    await list.refresh()
  }
  return {
    ...list,
    goToPage,
    search: () => goToPage(1),
    setQuery: (query: string) => {
      list.query.value = query
    },
  }
}

/**
 * 维护项目分页列表状态并提供刷新请求能力。
 * @param fail 列表加载失败时的处理回调
 * @param clearError 列表加载成功时清除错误的回调
 */
function useProjectPage(
  fail: (error: unknown) => void,
  clearError: () => void,
) {
  const items = shallowRef<HierarchySummary[]>([])
  const page = ref(1)
  const total = ref(0)
  const query = ref('')
  const listLoading = ref(false)
  const request = useRacedFetch()
  let alive = true

  onBeforeUnmount(() => {
    alive = false
    request.cancel()
  })

  /** 按当前筛选条件与页码刷新项目列表。 */
  async function refresh(): Promise<void> {
    if (!alive) return
    listLoading.value = true
    let fallbackPage: number | null = null
    await request.run(
      (signal) =>
        listProjects(
          { page: page.value, size: PAGE_SIZE, q: query.value },
          signal,
        ),
      {
        ok: (result) => {
          if (page.value > 1 && result.items.length === 0 && result.total > 0) {
            const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
            if (lastPage < page.value) {
              fallbackPage = lastPage
              return
            }
          }
          items.value = result.items
          total.value = result.total
          clearError()
        },
        fail,
        settled: () => {
          if (alive && fallbackPage === null) listLoading.value = false
        },
      },
    )
    if (alive && fallbackPage !== null) {
      page.value = fallbackPage
      await refresh()
    }
  }

  return { items, page, total, query, listLoading, refresh }
}
