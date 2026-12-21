/** @fileoverview 订阅大屏实时数据并将绑定求值为孪生视口场景值。 */
import type { BindingPayload } from '@dt/contracts'
import type { TwinSceneValues } from '@dt/twin-config'
import { computeModuleValues, type BindingValueReader } from '@dt/runtime'
import {
  TWIN_VIEW_BINDINGS,
  twinSceneValues,
  type TwinConfig,
} from '@dt/twin-config'
import { computed, type ComputedRef } from 'vue'

import { installDashboardDataSources } from '@/bootstrap/dashboard'
import { usePointSamples } from '@/composables/usePointSamples'
import { useDatasetLatestValues } from '@/composables/useDatasetLatestValues'
import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { boundPointKeysOf } from '@/features/dashboard/editorDoc'
import {
  connectedPointReader,
  createBindingReader,
} from '@/runtime/bindingReader'
import type { ReadPointSample } from '@/runtime/bindingReader'
import { createDatasetSubscribe } from '@/runtime/datasetStream'
import { dashboardTopic } from '@/runtime/pointFrames'
import { createPointSubscribe } from '@/runtime/pointStream'

/** 孪生编辑器的实时场景值与数据读取接口。 */
export interface TwinLiveValues {
  /** 计算完成的场景值；配置未就绪时为 undefined。 */
  scene: ComputedRef<TwinSceneValues | undefined>
  /** 获取绑定求值读取器。 */
  readBinding: () => BindingValueReader
  /** 读取指定点位的当前采样快照。 */
  read: ReadPointSample
}

/**
 * 创建孪生编辑器实时读数与绑定求值状态。
 * @param dashboardId 获取所属大屏 id
 * @param config 获取归一化孪生配置
 * @param bindings 获取当前绑定列表
 */
export function useTwinLiveValues(
  dashboardId: () => string,
  config: () => TwinConfig | null,
  bindings: () => readonly BindingPayload[],
): TwinLiveValues {
  const channel = useRealtimeChannel()
  /** 解析当前大屏对应的实时主题。 */
  const currentTopic = () => {
    const id = dashboardId()
    return id === '' ? null : dashboardTopic(id)
  }
  const subscribe = createPointSubscribe(channel, currentTopic)
  const subscribeDataset = createDatasetSubscribe(channel, currentTopic)
  installDashboardDataSources({
    subscribe,
  })

  /** 获取当前实时通道连接状态。 */
  const currentConnection = () => channel.connectionState?.value
  const samples = usePointSamples(
    () => boundPointKeysOf(bindings()),
    dashboardId,
    subscribe,
    currentConnection,
  )
  const readDataset = useDatasetLatestValues(
    bindings,
    dashboardId,
    true,
    undefined,
    {
      subscribe: subscribeDataset,
      connectionState: currentConnection,
    },
  )

  const readPoint = connectedPointReader(samples.read, currentConnection)
  /** 创建带陈旧状态保护的绑定求值读取器。 */
  const readBinding = (): BindingValueReader => {
    const read = createBindingReader(readPoint, readDataset)
    return guardEditorReading(read)
  }

  const values = computed(
    () =>
      computeModuleValues({
        specs: TWIN_VIEW_BINDINGS,
        bindings: bindings(),
        read: readBinding(),
      }).values,
  )

  const scene = computed(() => {
    const current = config()
    if (current === null) return undefined
    const stitched = twinSceneValues(current, values.value)
    return stitched
  })

  return { scene, readBinding, read: readPoint }
}

/**
 * 包装绑定读取器以将陈旧读数显式标记为错误。
 * @param read 原始绑定求值读取器
 */
function guardEditorReading(read: BindingValueReader): BindingValueReader {
  return (binding, siblings, siblingSlots) => {
    const slot = read(binding, siblings, siblingSlots)
    if (slot.state !== 'ok' || slot.isStale !== true) return slot
    if (binding.sourceKind === 'opcua')
      return { state: 'error', message: '点位读数陈旧或质量存疑' }
    if (binding.sourceKind === 'dataset')
      return { state: 'error', message: '台账数据已过期，请检查台账采集与重算' }
    return slot
  }
}
