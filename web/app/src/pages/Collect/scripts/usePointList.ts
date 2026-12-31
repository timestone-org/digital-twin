/** @fileoverview 管理数据源点位的关键词与状态筛选、分页及空态提示。 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import type {
  CollectPoint,
  CollectPointStatus,
  CollectReadableProtocol,
  DtDataViewEmpty,
} from '@dt/contracts'
import { COLLECT_POINT_STATUSES } from '@dt/contracts'

import * as collect from '@/api/collect'
import { useAsyncList, type AsyncList } from '@/composables/useAsyncList'
import { listEmptyState } from '@/utils/listEmpty'

// 各协议空点位列表的引导提示
const EMPTY_HINTS: Record<CollectReadableProtocol, string> = {
  opcua: '打开地址浏览，勾选变量节点并导入，或用 CSV 批量导入。',
  modbus_tcp: '新增寄存器点位并配置寻址串，或用 CSV 批量导入。',
  s7: '从 DB 块批量生成点位，或新增点位配置 DB/M/I/Q/V 寻址串。',
  http: '从 JSON 样例生成点位，或新增点位并配置 JSON Pointer。',
}

/** 点位列表对外暴露的状态与操作接口。 */
export interface PointList {
  keyword: Ref<string>
  status: Ref<CollectPointStatus>
  setStatus: (value: string) => void
  list: AsyncList<CollectPoint>
  emptyState: ComputedRef<DtDataViewEmpty>
}

/**
 * 管理点位查询、状态筛选与空态提示。
 * @param sourceId 获取当前数据源 ID
 * @param protocol 获取当前数据源协议
 */
export function usePointList(
  sourceId: () => string,
  protocol: () => CollectReadableProtocol,
): PointList {
  const keyword = ref('')
  const status = ref<CollectPointStatus>('all')
  const list = useAsyncList<CollectPoint>((query, signal) =>
    collect.listPoints(
      {
        sourceId: sourceId(),
        q: keyword.value || undefined,
        status: status.value,
        ...query,
      },
      signal,
    ),
  )

  const emptyState = computed(() =>
    listEmptyState({
      isFiltered: keyword.value.trim() !== '' || status.value !== 'all',
      subject: '点位',
      keyword: keyword.value,
      blank: { title: '尚未导入点位', hint: EMPTY_HINTS[protocol()] },
    }),
  )

  watch(
    [sourceId, status],
    ([id], previous) => {
      if (id !== previous[0]) {
        keyword.value = ''
        if (status.value !== 'all') {
          status.value = 'all'
          return
        }
      }
      void list.reloadFromFirstPage()
    },
    { immediate: true },
  )

  /**
   * 更新点位状态筛选条件。
   * @param value 目标状态值
   */
  function setStatus(value: string): void {
    const next = COLLECT_POINT_STATUSES.find((item) => item === value)
    if (next !== undefined) status.value = next
  }

  return { keyword, status, setStatus, list, emptyState }
}
