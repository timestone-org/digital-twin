/** @fileoverview 批量创建部件弹窗的状态与节点候选列表。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type { TwinConfig } from '@dt/twin-config'

import { bulkPartCandidates, type BulkPartCandidate } from './bulkParts'

/** 批量建部件弹窗的响应式状态与操作。 */
export interface BulkParts {
  open: Ref<boolean>
  /** 模型节点及其当前归属信息。 */
  candidates: ComputedRef<readonly BulkPartCandidate[]>
  /** 打开空白批量建部件弹窗。 */
  openBlank: () => void
}

/**
 * 创建批量建部件状态与候选列表。
 * @param config 获取当前孪生配置
 * @param modelNodes 获取模型全部节点名列表
 */
export function useBulkParts(
  config: () => TwinConfig | null,
  modelNodes: () => readonly string[],
): BulkParts {
  const open = ref(false)

  return {
    open,
    candidates: computed(() => {
      const current = config()
      return current === null ? [] : bulkPartCandidates(current, modelNodes())
    }),

    openBlank: () => {
      open.value = true
    },
  }
}
