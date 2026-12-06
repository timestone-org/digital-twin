/** @fileoverview 按当前显示的目录项 ID 补齐名称。 */
import { onScopeDispose, shallowRef, watch } from 'vue'
import { useRacedFetch } from './useRacedFetch'

const BATCH_SIZE = 8
type ReadLabel = (id: string, signal: AbortSignal) => Promise<string>

/** 单个已删除或无权读取的项目留给调用处显示已有标识。 */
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
