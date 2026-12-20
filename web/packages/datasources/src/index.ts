/** @fileoverview 数据源包的公共导出入口。 */
export type { DataSourceErrorCode } from './errors'
export {
  DATA_SOURCE_ERROR_CODES,
  DataSourceError,
  isDataSourceError,
} from './errors'
export type { DataSlot, DataSlotError, DataSlotOk } from './slot'
export { errorSlot, okSlot } from './slot'
export {
  __resetProviders,
  getProvider,
  hasProvider,
  listProviders,
  registerProvider,
} from './registry'
export type { RealtimePorts } from './realtime/provider'
export { createRealtimeProvider } from './realtime/provider'
export { createStaticProvider, resolveStaticValue } from './static/provider'
export type { ComputedInputSlot, ComputedSlot } from './computed/provider'
export {
  computeValue,
  createComputedProvider,
  resolveComputedSlot,
} from './computed/provider'
export type { HistoryPorts } from './history/provider'
export { createHistoryProvider } from './history/provider'
export type { DatasetPorts } from './dataset/provider'
export { createDatasetProvider } from './dataset/provider'
