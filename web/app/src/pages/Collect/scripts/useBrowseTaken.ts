/** @fileoverview 管理当前数据源已建点位索引的读取与切换取消。 */
import { onBeforeUnmount, ref } from 'vue'

import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import { listAllPoints } from './listAllPoints'

/** 数据源已有点位的寻址串与编码集合。 */
interface TakenPoints {
  addresses: Set<string>
  codes: Set<string>
}

/**
 * 读取当前源的已有点位索引。
 * @param sourceId 获取当前数据源 ID
 */
export function useBrowseTaken(sourceId: () => string) {
  const addresses = ref(new Set<string>())
  const codes = ref(new Set<string>())
  const error = ref<string | null>(null)
  const request = useRacedFetch()

  /** 重新加载当前数据源的已建点位索引。 */
  async function load(): Promise<void> {
    const currentSource = sourceId()
    addresses.value = new Set()
    codes.value = new Set()
    error.value = null
    await request.run((signal) => scanExisting(currentSource, signal), {
      ok: (points) => {
        addresses.value = points.addresses
        codes.value = points.codes
      },
      fail: (caught) => {
        addresses.value = new Set()
        codes.value = new Set()
        error.value = describeError(caught)
      },
      settled: () => {},
    })
  }

  onBeforeUnmount(() => request.cancel())
  return { addresses, codes, error, load }
}

/**
 * 读取数据源下全部已建点位的寻址串与编码。
 * @param sourceId 数据源 ID
 * @param signal 取消信号
 */
async function scanExisting(
  sourceId: string,
  signal: AbortSignal,
): Promise<TakenPoints> {
  const points = await listAllPoints(sourceId, signal)
  return {
    addresses: new Set(points.map((point) => point.address)),
    codes: new Set(points.map((point) => point.code)),
  }
}
