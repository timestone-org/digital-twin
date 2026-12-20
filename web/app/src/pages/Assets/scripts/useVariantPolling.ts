/** @fileoverview 在详情打开且存在待处理压缩档时定期刷新对应素材状态。 */
import { onScopeDispose, watch, type Ref } from 'vue'

import { getAsset, type Asset } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'

const POLL_INTERVAL_MS = 5_000 // 待处理压缩档轮询间隔毫秒数

/**
 * 判断素材是否仍存在待处理的压缩档。
 * @param asset 待检查的素材
 */
function hasPending(asset: Asset | null): asset is Asset {
  return asset?.variants.some((item) => item.status === 'pending') === true
}

/**
 * 在详情素材存在待处理压缩档时定期刷新并同步列表数据。
 * @param detail 当前查看详情的素材
 * @param rows 当前列表中的素材集合
 */
export function useVariantPolling(
  detail: Ref<Asset | null>,
  rows: Ref<readonly Asset[]>,
): void {
  const raced = useRacedFetch()
  let timer: ReturnType<typeof setTimeout> | null = null

  /** 停止当前轮询定时器并取消在途请求。 */
  function stop(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
    raced.cancel()
  }

  /**
   * 用最新素材数据更新详情与列表中的对应条目。
   * @param fresh 最新读取的素材对象
   */
  function accept(fresh: Asset): void {
    rows.value = rows.value.map((item) => (item.id === fresh.id ? fresh : item))
    if (detail.value?.id === fresh.id) detail.value = fresh
  }

  /**
   * 调度指定素材的下一次状态轮询。
   * @param assetId 待轮询的素材 ID
   */
  function schedule(assetId: string): void {
    timer = setTimeout(() => {
      timer = null
      void raced.run((signal) => getAsset(assetId, signal), {
        ok: accept,
        fail: () => undefined,
        settled: () => {
          if (timer === null && hasPending(detail.value)) {
            schedule(detail.value.id)
          }
        },
      })
    }, POLL_INTERVAL_MS)
  }

  watch(
    () => (hasPending(detail.value) ? detail.value.id : null),
    (assetId) => {
      stop()
      if (assetId !== null) schedule(assetId)
    },
    { immediate: true },
  )

  onScopeDispose(stop)
}
