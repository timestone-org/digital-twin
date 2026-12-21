/** @fileoverview 大屏画布实时值与台账值的订阅、读取及运行时注入。 */

import type { DashboardNodeView, ModuleConnectionState } from '@dt/contracts'
import { provideRuntimeData } from '@dt/runtime'
import type { BindingValueReader } from '@dt/runtime'
import { ref, type Ref } from 'vue'
import type { DatasetLatestReader } from '@/api/datasetLatest'

import { usePointSamples } from '@/composables/usePointSamples'
import { useDatasetLatestValues } from '@/composables/useDatasetLatestValues'
import { boundPointKeys } from '@/features/dashboard/editorDoc'
import {
  connectedPointReader,
  createBindingReader,
  type ReadPointSample,
} from '@/runtime/bindingReader'
import type { SubscribeDatasetValues } from '@/runtime/datasetStream'
import type { SubscribePoints } from '@/runtime/pointStream'

/** 大屏数据状态与读取接口契约。 */
export interface DashboardValues {
  /** 已收到读数的点位数量。 */
  sampleCount: Ref<number>
  /** 台账标量是否正由实时推送通道驱动。 */
  hasDatasetLivePush: Readonly<Ref<boolean>>
  /** 读取指定点位的当前样本快照。 */
  read: ReadPointSample
  readBinding: () => BindingValueReader
}

/** 大屏实时值与台账值的可选配置。 */
interface DashboardValueOptions {
  subscribe?: SubscribePoints | undefined
  subscribeDataset?: SubscribeDatasetValues | undefined
  connectionState?: (() => ModuleConnectionState) | undefined
  currentConnection?: (() => ModuleConnectionState | undefined) | undefined
  hasDatasetAccess?: boolean
  readDatasetLatest?: DatasetLatestReader
}

/**
 * 装配大屏实时值与台账值来源并注入运行时读取能力。
 * @param nodes 当前大屏节点列表读取函数
 * @param scope 当前大屏作用域标识读取函数
 * @param options 订阅入口、连接状态与台账读取配置
 */
export function useDashboardValues(
  nodes: () => readonly DashboardNodeView[],
  scope: () => string,
  options: DashboardValueOptions = {},
): DashboardValues {
  const {
    subscribe,
    subscribeDataset,
    connectionState,
    currentConnection,
    hasDatasetAccess = true,
    readDatasetLatest,
  } = options
  const hasDatasetLivePush = ref(false)
  const samples = usePointSamples(
    () => boundPointKeys(nodes()),
    scope,
    subscribe,
    currentConnection,
  )
  const read =
    currentConnection === undefined
      ? samples.read
      : connectedPointReader(samples.read, currentConnection)
  const readDataset = useDatasetLatestValues(
    () => nodes().flatMap((node) => node.bindings),
    scope,
    hasDatasetAccess,
    readDatasetLatest,
    {
      subscribe: subscribeDataset,
      connectionState: currentConnection ?? connectionState,
      livePushActive: hasDatasetLivePush,
    },
  )
  /** 创建当前绑定值读取器。 */
  const readBinding = (): BindingValueReader =>
    createBindingReader(read, readDataset)

  provideRuntimeData({
    readBinding,
    ...(connectionState === undefined ? {} : { connectionState }),
  })

  return {
    sampleCount: samples.sampleCount,
    hasDatasetLivePush,
    read,
    readBinding,
  }
}
