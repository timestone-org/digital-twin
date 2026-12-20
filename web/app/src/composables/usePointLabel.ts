/** @fileoverview 将点位身份解析为点位名称与数据源名称，未查到时返回空值。 */
import {
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  watch,
  type ShallowRef,
} from 'vue'

import { getSource, listPoints } from '@/api/collect'
import { useRacedFetch } from '@/composables/useRacedFetch'

const LOOKUP_PAGE_SIZE = 200 // 点位查询单页条数
const SEPARATOR = ':' // 数据源与点位编码分隔符

/** 点位显示标签。 */
export interface PointLabel {
  name: string
  /** 数据源名称，读不到时为空串。 */
  source: string
}

/**
 * 查询点位名称及其所属数据源名称。
 * @param nodeKey 点位身份标识
 * @param signal 请求中止信号
 */
async function lookup(
  nodeKey: string,
  signal: AbortSignal,
): Promise<PointLabel | null> {
  const at = nodeKey.indexOf(SEPARATOR)
  if (at <= 0) return null
  const sourceId = nodeKey.slice(0, at)
  const code = nodeKey.slice(at + 1)
  const [points, source] = await Promise.all([
    listPoints({ sourceId, q: code, page: 1, size: LOOKUP_PAGE_SIZE }, signal),
    getSource(sourceId, signal).catch(() => null),
  ])
  const point = points.items.find((one) => one.node_key === nodeKey)
  return point === undefined
    ? null
    : { name: point.name, source: source?.name ?? '' }
}

/**
 * 响应式解析当前点位的显示名称与数据源名称。
 * @param nodeKey 读取当前点位身份的取值函数
 */
export function usePointLabel(
  nodeKey: () => string,
): ShallowRef<PointLabel | null> {
  const label = shallowRef<PointLabel | null>(null)
  const raced = useRacedFetch()
  if (getCurrentScope() !== undefined) onScopeDispose(raced.cancel)

  watch(
    nodeKey,
    (key) => {
      label.value = null
      if (key === '') {
        raced.cancel()
        return
      }
      void raced.run((signal) => lookup(key, signal), {
        ok: (found) => (label.value = found),
        fail: () => (label.value = null),
        settled: () => undefined,
      })
    },
    { immediate: true },
  )
  return label
}
