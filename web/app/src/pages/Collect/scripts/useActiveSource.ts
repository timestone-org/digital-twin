/** @fileoverview 维护当前选中数据源与页面地址栏查询参数的双向同步。 */
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

export const SOURCE_QUERY_KEY = 'source' // 选中数据源在地址栏中的查询参数名

/** 当前选中数据源的状态与操作接口。 */
export interface ActiveSource {
  /** 当前选中的数据源 ID；未选中时为 null。 */
  activeId: Ref<string | null>
  select: (id: string) => void
  /** 根据最新数据源 ID 列表校验并修正当前选中项。 */
  reconcile: (ids: readonly string[]) => void
}

/**
 * 从地址栏原始查询值中读取有效的数据源 ID。
 * @param raw 地址栏查询参数原始值
 */
function readId(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' ? raw : null
}

/** 建立选中数据源状态与地址栏查询参数的双向同步。 */
export function useActiveSource(): ActiveSource {
  const route = useRoute()
  const router = useRouter()
  const pageRecord = route.matched.at(-1)
  let isAlive = true
  onBeforeUnmount(() => {
    isAlive = false
  })
  const activeId = ref<string | null>(readId(route.query[SOURCE_QUERY_KEY]))

  /** 判断当前路由是否仍停留在挂载页面。 */
  function isCurrentPage(): boolean {
    return pageRecord !== undefined && route.matched.includes(pageRecord)
  }

  /**
   * 将选中的数据源 ID 同步写入地址栏查询参数。
   * @param id 数据源 ID 或 null
   */
  function write(id: string | null): void {
    if (!isCurrentPage()) return
    if (readId(route.query[SOURCE_QUERY_KEY]) === id) return
    const query = { ...route.query }
    if (id === null) delete query[SOURCE_QUERY_KEY]
    else query[SOURCE_QUERY_KEY] = id
    void router.replace({ query })
  }

  /**
   * 更新当前选中的数据源 ID 并同步至地址栏。
   * @param id 数据源 ID 或 null
   */
  function select(id: string | null): void {
    if (!isAlive) return
    activeId.value = id
    write(id)
  }

  /**
   * 若当前选中项不在可用列表中则切换至首项。
   * @param ids 可用的数据源 ID 列表
   */
  function reconcile(ids: readonly string[]): void {
    if (activeId.value !== null && ids.includes(activeId.value)) return
    select(ids[0] ?? null)
  }

  watch(
    () => route.query[SOURCE_QUERY_KEY],
    (raw) => {
      if (isCurrentPage()) activeId.value = readId(raw)
    },
  )

  return { activeId, select, reconcile }
}
