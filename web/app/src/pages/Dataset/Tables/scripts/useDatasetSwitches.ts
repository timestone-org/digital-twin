/**
 * @fileoverview 读取并管理台账采集与保留期清理运行开关状态。
 */

import { onUnmounted, ref, type Ref } from 'vue'

import { listRuntimeParams } from '@/api/runtimeParams'
import { useRacedFetch } from '@/composables/useRacedFetch'

const COLLECT_KEY = 'dataset_enabled' // 采集总开关参数键名
const RETENTION_KEY = 'dataset_retention_enabled' // 保留期清理总开关参数键名

/** 台账运行开关状态与加载接口。 */
export interface DatasetSwitches {
  /** 采集总开关有效状态。 */
  collectEnabled: Ref<boolean | null>
  /** 保留期清理总开关有效状态。 */
  retentionEnabled: Ref<boolean | null>
  isLoading: Ref<boolean>
  error: Ref<string>
  load: () => Promise<void>
}

/** 管理台账采集与保留期清理开关的读取状态。 */
export function useDatasetSwitches(): DatasetSwitches {
  const collectEnabled = ref<boolean | null>(null)
  const retentionEnabled = ref<boolean | null>(null)
  const isLoading = ref(false)
  const error = ref('')
  const raced = useRacedFetch()

  onUnmounted(() => {
    raced.cancel()
  })

  /** 加载台账运行开关有效值。 */
  async function load(): Promise<void> {
    collectEnabled.value = null
    retentionEnabled.value = null
    isLoading.value = true
    error.value = ''
    await raced.run((signal) => listRuntimeParams('dataset', signal), {
      ok: (rows) => {
        /**
         * 从运行参数列表中提取布尔开关值。
         * @param key 参数键名
         */
        const pick = (key: string): boolean | null => {
          const value = rows.find((one) => one.key === key)?.value
          return typeof value === 'boolean' ? value : null
        }
        collectEnabled.value = pick(COLLECT_KEY)
        retentionEnabled.value = pick(RETENTION_KEY)
        if (collectEnabled.value === null || retentionEnabled.value === null)
          error.value = '运行参数缺少开关或开关值无效，请重试'
      },
      fail: (cause) => {
        error.value =
          cause instanceof Error && cause.message !== ''
            ? cause.message
            : '读取失败，请重试'
      },
      settled: () => {
        isLoading.value = false
      },
    })
  }

  return { collectEnabled, retentionEnabled, isLoading, error, load }
}
