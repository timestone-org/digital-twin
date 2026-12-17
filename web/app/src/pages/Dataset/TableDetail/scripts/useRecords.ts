/**
 * @fileoverview 数据分区的那份状态：一页数据行 + 「下游过期」这条事实。
 *
 * ⚠ 翻页走**游标**不是页码：`dataset_records` 是持续写入的时序集合，页码分页
 * 会静默重复与漏行（docs/DATASET_DESIGN.md §6.1）。因此没有总数，界面只说得出
 * 「第几页」。
 * ⚠ 竞态防护由 `useCursorPages` 里的 `useRacedFetch` 一手包办：翻页与写完之后
 * 的重取会互相追尾，慢的那次后返回就会把屏幕刷成上一页，而且不报任何错。
 */

import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useCursorPages } from '@/composables/useCursorPages'
import {
  pageRange,
  toRecordRows,
  type RecordRange,
  type RecordRow,
} from './recordView'

// 一页多少行。数据表通常很宽，一屏放不下太多行；后端上限 200
export const RECORD_PAGE_SIZE = 50

export interface RecordsView {
  rows: ComputedRef<RecordRow[]>
  loading: Ref<boolean>
  isFetching: Ref<boolean>
  error: Ref<string | null>
  /** 1 起的页序。游标分页给不出总数，所以只说得出这个。 */
  page: ComputedRef<number>
  size: Ref<number>
  hasNext: Ref<boolean>
  /**
   * 有没有行的跨行公式结果已经过期。
   * ⚠ 这条只由**写回执**说了算，前端推断不出来：判据在后端（整表聚合要看
   * 「除了这一行还有没有别的行」，其余情况看「这一刻之后还有没有行」，§5.10）。
   */
  isStale: Ref<boolean>
  /** 当前这一页的最早与最晚数据时间。批量撤销的默认范围取它。 */
  range: ComputedRef<RecordRange>
  /** 已生效的时间筛选下界（UTC RFC3339 或空串）。 */
  since: Ref<string>
  /** 已生效的时间筛选上界（UTC RFC3339 或空串）。 */
  until: Ref<string>
  /** 回到第一页并清空游标栈。换台账走这条。 */
  reload: () => Promise<void>
  /** 按时间范围重新加载第一页。 */
  applyRange: (since: string, until: string) => Promise<void>
  /** 清空时间范围并重新加载第一页。 */
  clearRange: () => Promise<void>
  /** 原地重取当前页。写完走这条，别把人甩回第一页。 */
  refresh: () => Promise<void>
  refreshInBackground: () => Promise<void>
  cancel: () => void
  goToPage: (page: number) => Promise<void>
  setSize: (size: number) => Promise<void>
}

/**
 * 装上数据分区的状态。
 * @param tableId 取台账 id；它跟着路由参数走，故是个函数不是常量
 */
export function useRecords(tableId: () => string): RecordsView {
  const isStale = ref(false)
  const size = ref(RECORD_PAGE_SIZE)
  const since = ref('')
  const until = ref('')
  const pages = useCursorPages(
    (after, signal) =>
      dataset.listDatasetRecords(
        tableId(),
        {
          limit: size.value,
          ...(after === null ? {} : { after }),
          ...(since.value === '' ? {} : { since: since.value }),
          ...(until.value === '' ? {} : { until: until.value }),
        },
        signal,
      ),
    describeError,
  )
  const rows = computed(() => toRecordRows(pages.items.value))
  onScopeDispose(pages.cancel)

  return {
    rows,
    loading: pages.loading,
    isFetching: pages.isFetching,
    error: pages.problem,
    page: pages.pageNumber,
    size,
    hasNext: pages.hasNext,
    isStale,
    since,
    until,
    range: computed(() => pageRange(rows.value)),
    // ⚠ 换台账要连「下游过期」与时间筛选一起放掉：避免把另一张表的状态带过来
    reload: async () => {
      isStale.value = false
      since.value = ''
      until.value = ''
      await pages.reload()
    },
    applyRange: async (nextSince, nextUntil) => {
      since.value = nextSince
      until.value = nextUntil
      await pages.reload()
    },
    clearRange: async () => {
      if (since.value === '' && until.value === '') return
      since.value = ''
      until.value = ''
      await pages.reload()
    },
    refresh: () => pages.refresh(),
    refreshInBackground: () => pages.refresh({ background: true }),
    cancel: pages.cancel,
    goToPage: pages.goToPage,
    setSize: async (next) => {
      if (next === size.value) return
      size.value = next
      await pages.reload()
    },
  }
}
