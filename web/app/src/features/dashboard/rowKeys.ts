/** @fileoverview 为无持久 ID 的列表行维护本地稳定键。 */
import { ref, watch, type Ref } from 'vue'

import { newClientUuid } from '@/api/idempotency'

/** 本地稳定行键集合及增删交换操作。 */
export interface RowKeys {
  /** 与行等长的一串本地 uid，`v-for` 的 key 取它。 */
  keys: Ref<string[]>
  /** 这把 uid 现在是第几行；找不到给 -1。 */
  indexOf: (key: string) => number
  /** 删掉第 index 行那把 uid。 */
  removeAt: (index: number) => void
  /** 交换第 a、b 行的 uid，配合行数据换位使用；任一越界不动。 */
  swapAt: (a: number, b: number) => void
}

/**
 * 造一列跟着行数增减的本地 key。须在 setup 内调用。
 * @param count 当前有几行
 */
export function useRowKeys(count: () => number): RowKeys {
  const keys = ref<string[]>([])

  watch(
    count,
    (next) => {
      while (keys.value.length < next) keys.value.push(newClientUuid())
      if (keys.value.length > next) keys.value.splice(next)
    },
    { immediate: true },
  )

  return {
    keys,
    indexOf: (key) => keys.value.indexOf(key),
    removeAt: (index) => keys.value.splice(index, 1),
    swapAt: (a, b) => {
      const left = keys.value[a]
      const right = keys.value[b]
      if (left === undefined || right === undefined) return
      keys.value[a] = right
      keys.value[b] = left
    },
  }
}
