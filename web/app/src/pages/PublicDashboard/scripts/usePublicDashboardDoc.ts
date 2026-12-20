/**
 * @fileoverview 公开大屏文档加载状态管理，支持按令牌匿名获取、竞态防护与发布状态复核。
 */

import type { PublicDashboardPayload } from '@dt/contracts'
import { ref, shallowRef, type Ref } from 'vue'

import { BizError } from '@/api/client'
import {
  DASHBOARD_NOT_PUBLISHED_CODE,
  getPublicDashboard,
} from '@/api/dashboardShare'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

/** 附加公开令牌后的大屏发布文档。 */
type PublishedDocument = PublicDashboardPayload & { publicToken: string }

/** 公开大屏文档加载状态与操作接口。 */
export interface PublicDashboardDoc {
  dashboard: Ref<PublishedDocument | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 按公开令牌加载文档。 */
  load: (publicToken: string) => Promise<void>
  /** 复核公开大屏是否仍处于发布状态。 */
  recheck: (publicToken: string) => Promise<boolean>
  /** 取消在途文档请求。 */
  dispose: () => void
}

/**
 * 判断异常是否表示公开大屏未发布或已撤回。
 * @param caught 捕获到的异常对象
 */
function isUnpublished(caught: unknown): boolean {
  return (
    caught instanceof BizError &&
    caught.status === 404 &&
    caught.code === DASHBOARD_NOT_PUBLISHED_CODE
  )
}

/** 创建公开大屏文档加载状态与控制方法。 */
export function usePublicDashboardDoc(): PublicDashboardDoc {
  const dashboard = shallowRef<PublishedDocument | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const raced = useRacedFetch()
  let isChecking = false

  /**
   * 按公开令牌加载大屏文档。
   * @param publicToken 公开令牌
   */
  async function load(publicToken: string): Promise<void> {
    if (publicToken === '') return
    isChecking = false
    loading.value = true
    error.value = null
    await raced.run((signal) => getPublicDashboard(publicToken, signal), {
      ok: (payload) => {
        dashboard.value = { ...payload, publicToken }
      },
      fail: (caught) => {
        error.value = describeError(caught)
        dashboard.value = null
      },
      settled: () => {
        loading.value = false
      },
    })
  }

  /**
   * 复核公开大屏发布状态并在确认撤回时清空当前文档。
   * @param publicToken 公开令牌
   */
  async function recheck(publicToken: string): Promise<boolean> {
    if (publicToken === '' || loading.value || isChecking) return false
    isChecking = true
    let isWithdrawn = false
    await raced.run((signal) => getPublicDashboard(publicToken, signal), {
      ok: (payload) => {
        if (dashboard.value !== null) return
        dashboard.value = { ...payload, publicToken }
        error.value = null
      },
      fail: (caught) => {
        if (!isUnpublished(caught)) return
        dashboard.value = null
        error.value = describeError(caught)
        isWithdrawn = true
      },
      settled: () => {
        isChecking = false
      },
    })
    return isWithdrawn
  }

  return { dashboard, loading, error, load, recheck, dispose: raced.cancel }
}
