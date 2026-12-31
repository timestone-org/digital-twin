/**
 * @fileoverview 数据分区状态管理，提供分页数据行、时间范围筛选与下游过期标记。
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

export const RECORD_PAGE_SIZE = 50 // 默认每页记录条数

/** 数据分区视图状态与操作接口。 */
export interface RecordsView {
  rows: ComputedRef<RecordRow[]>
  loading: Ref<boolean>
  isFetching: Ref<boolean>
  error: Ref<string | null>
  /** 当前页序，从 1 开始。 */
  page: ComputedRef<number>
  size: Ref<number>
  hasNext: Ref<boolean>
  /** 是否存在跨行公式结果已过期的行。 */
  isStale: Ref<boolean>
  /** 当前页数据时间范围。 */
  range: ComputedRef<RecordRange>
  /** 已生效的时间筛选下界。 */
  since: Ref<string>
  /** 已生效的时间筛选上界。 */
  until: Ref<string>
  /** 重置筛选并重新加载第一页。 */
  reload: () => Promise<void>
  /** 按指定时间范围重新加载第一页。 */
  applyRange: (since: string, until: string) => Promise<void>
  /** 清空时间范围并重新加载第一页。 */
  clearRange: () => Promise<void>
  /** 重新获取当前页数据。 */
  refresh: () => Promise<void>
  refreshInBackground: () => Promise<void>
  cancel: () => void
  goToPage: (page: number) => Promise<void>
  setSize: (size: number) => Promise<void>
}

/**
 * 管理台账数据分区的分页记录、时间筛选与过期状态。
 * @param tableId 获取当前台账 ID 的函数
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
