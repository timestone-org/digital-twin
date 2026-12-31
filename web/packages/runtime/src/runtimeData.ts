/**
 * @fileoverview 运行态数据源的依赖注入接口与默认值，用于向渲染子树提供绑定读取、实时连接状态与历史序列读取能力。
 */
import type {
  BindingView,
  ModuleConnectionState,
  SeriesReader,
} from '@dt/contracts'
import { inject, provide, type InjectionKey } from 'vue'

import type { BindingSlot, BindingValueReader } from './moduleValues'

/** 运行态数据源注入契约。 */
export interface RuntimeDataSource {
  /** 获取当前的绑定读取函数。 */
  readBinding: () => BindingValueReader
  /** 获取当前实时通道连接状态。 */
  connectionState?: () => ModuleConnectionState
  /** 批量读取时序槽的历史序列。 */
  readSeries?: SeriesReader
  /** 获取用于触发历史序列刷新的递增序号。 */
  seriesEpoch?: () => number
  /** 按台账编码获取用于触发对应台账序列刷新的递增序号。 */
  datasetEpoch?: (tableCode: string) => number
  /** 发布当前节点渲染使用的序列槽并返回清理函数。 */
  observeSeries?: (
    nodeId: string,
    bindings: readonly BindingView[],
    slots: ReadonlyMap<string, BindingSlot>,
  ) => () => void
}

// 运行态数据源依赖注入键
export const RUNTIME_DATA_KEY: InjectionKey<RuntimeDataSource> =
  Symbol('dt-runtime-data')

// 未配置数据源时的默认错误绑定结果
const UNWIRED: BindingSlot = {
  state: 'error',
  message: '未配置数据读取来源',
}

/** 创建未装配读取能力时的默认空数据源。 */
export function emptyRuntimeData(): RuntimeDataSource {
  return { readBinding: () => () => UNWIRED }
}

const EMPTY = emptyRuntimeData() // 默认空数据源实例

/**
 * 向当前组件子树注入运行态数据源。
 * @param source 待注入的数据源实例
 */
export function provideRuntimeData(source: RuntimeDataSource): void {
  provide(RUNTIME_DATA_KEY, source)
}

/** 获取当前组件子树注入的运行态数据源，未注入时返回默认空数据源。 */
export function useRuntimeData(): RuntimeDataSource {
  return inject(RUNTIME_DATA_KEY, EMPTY)
}
