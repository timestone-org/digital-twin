/** @fileoverview 新建大屏时可供选择的复制来源列表。 */
import { ref, type Ref } from 'vue'
import { useToast } from '@dt/ui'

import { listDashboards } from '@/api/dashboard'
import type { DashboardSummary } from '@/api/dashboardWire'
import { useRacedFetch } from '@/composables/useRacedFetch'

const PAGE_SIZE = 200 // 复制来源列表的单页数量上限

/** 复制来源候选列表及其加载操作。 */
export interface CopySources {
  items: Ref<DashboardSummary[]>
  load: () => Promise<void>
}

/** 管理新建大屏时的复制来源候选列表。 */
export function useCopySources(): CopySources {
  const toast = useToast()
  const items = ref<DashboardSummary[]>([])
  const raced = useRacedFetch()

  /** 加载可供复制的大屏列表。 */
  async function load(): Promise<void> {
    await raced.run(() => listDashboards({ size: PAGE_SIZE }), {
      ok: (page) => {
        items.value = page.items
        if (page.total > page.items.length) {
          toast.warning(
            `大屏超过 ${PAGE_SIZE} 张，复制来源只列得下前 ${PAGE_SIZE} 张`,
          )
        }
      },
      fail: () => undefined,
      settled: () => undefined,
    })
  }

  return { items, load }
}
