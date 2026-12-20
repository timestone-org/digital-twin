/** @fileoverview 按当前目录项 ID 列表补齐并维护显示名称映射。 */
import { onScopeDispose, shallowRef, watch } from 'vue'
import { useRacedFetch } from './useRacedFetch'

const BATCH_SIZE = 8 // 单批并发读取的目录项数量

/** 按目录项标识读取显示名称的函数签名。 */
type ReadLabel = (id: string, signal: AbortSignal) => Promise<string>

/**
 * 分批读取指定目录项的显示名称并忽略单条失败结果。
 * @param ids 待查询的目录项标识列表
 * @param read 单条名称读取函数
 * @param signal 请求中止信号
 */
async function fetchLabels(
  ids: string[],
  read: ReadLabel,
  signal: AbortSignal,
) {
  const found = new Map<string, string>()
  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    signal.throwIfAborted()
    const batch = await Promise.allSettled(
      ids.slice(start, start + BATCH_SIZE).map(async (id) => {
        const label = await read(id, signal)
        return [id, label] as const
      }),
    )
    for (const result of batch) {
      if (result.status === 'fulfilled') found.set(...result.value)
    }
  }
  return found
}

/**
 * 监听目录项标识列表并返回已补齐的名称映射。
 * @param ids 当前目录项标识列表读取函数
 * @param read 单条名称读取函数
 */
export function useDirectoryLabels(
  ids: () => readonly string[],
  read: ReadLabel,
) {
  const labels = shallowRef(new Map<string, string>())
  const request = useRacedFetch()
  onScopeDispose(request.cancel)
  watch(
    ids,
    (values) => {
      request.cancel()
      const needed = new Set(values.filter(Boolean))
      const kept = new Map([...labels.value].filter(([id]) => needed.has(id)))
      labels.value = kept
      const missing = [...needed].filter((id) => !kept.has(id))
      if (!missing.length) return
      void request.run((signal) => fetchLabels(missing, read, signal), {
        ok: (found) => {
          labels.value = new Map([...kept, ...found])
        },
        fail: () => undefined,
        settled: () => undefined,
      })
    },
    { immediate: true },
  )
  return labels
}
