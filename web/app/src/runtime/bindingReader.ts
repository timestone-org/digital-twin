/**
 * @fileoverview 把一条绑定读成 `@dt/runtime` 要的 `BindingSlot`：
 * 实时点位与台账标量各查页面缓存，常量与派生就地算，历史序列交给异步读取器。
 *
 * ⚠ 按 `sourceKind` 穷举分支，末尾有一条 `never` 兜底：`BindingSourceKind`
 * 是闭合联合，再加一种来源时这里**编译不过**，而不是安静地少认一种
 * （docs/DASHBOARD_DESIGN.md §5.5）。
 * ⚠ 取不到就说取不到：没有快照就是 `pending`，取数失败就是 `error`，
 * 绝不拿 `null` 冒充「现场报的就是空」。
 */
import type {
  BindingView,
  DatasetBindingDetail,
  PointSample,
} from '@dt/contracts'
import { resolveComputedSlot, resolveStaticValue } from '@dt/datasources'
import type { BindingSlot, BindingValueReader } from '@dt/runtime'

/** 序列类来源要异步取数，同步的读取器给不出——说清楚，不留白。 */
const SERIES_MESSAGE = '序列要异步取数，画布上不展开'

/** 实时点位还没配点位身份。 */
const NO_POINT_MESSAGE = '实时绑定尚未选择点位'

/** 取一个点位当前的快照；没收到过给 undefined。 */
export type ReadPointSample = (nodeKey: string) => PointSample | undefined

/** 查询已由页面异步取得的台账最新值。 */
export type ReadDatasetValue = (
  datasetKey: string,
  detail?: DatasetBindingDetail,
) => BindingSlot | undefined

export function connectedPointReader(
  read: ReadPointSample,
  currentConnection: () => string | undefined,
): ReadPointSample {
  return (nodeKey) => {
    const state = currentConnection()
    return state === undefined || state === 'open'
      ? read(nodeKey)
      : { state: 'error', errorMessage: '实时连接已断开，数据可能过期' }
  }
}

/** 一个点位的快照 → 一条槽的结果。 */
function slotOfSample(sample: PointSample): BindingSlot {
  if (sample.state === 'error') {
    return { state: 'error', message: sample.errorMessage }
  }
  if (sample.quality === 'bad') {
    return { state: 'error', message: '点位读数质量不可用' }
  }
  const isStale = sample.state === 'stale' || sample.quality === 'uncertain'
  return {
    state: 'ok',
    value: sample.value,
    // ⚠ 照实带上采样时刻：模块要显示「更新于」全靠它，而值有多旧不由这里判
    timestampMs: sample.timestampMs,
    ...(isStale ? { isStale: true } : {}),
  }
}

/**
 * 造一个绑定读取器。
 * @param readPoint 快照缓存的查询函数
 */
export function createBindingReader(
  readPoint: ReadPointSample,
  readDataset?: ReadDatasetValue,
): BindingValueReader {
  return (binding: BindingView, siblings, siblingSlots): BindingSlot => {
    const kind = binding.sourceKind
    if (kind === 'opcua') {
      if (binding.nodeKey === null) {
        return { state: 'error', message: NO_POINT_MESSAGE }
      }
      const sample = readPoint(binding.nodeKey)
      return sample === undefined ? { state: 'pending' } : slotOfSample(sample)
    }
    if (kind === 'static') {
      const slot = resolveStaticValue(binding.staticValueJson)
      return slot.state === 'ok'
        ? { state: 'ok', value: slot.value }
        : { state: 'error', message: slot.error.message }
    }
    if (kind === 'computed') {
      const spec = binding.computeJson
      if (spec === null) {
        return { state: 'error', message: '派生绑定没有配置运算规格' }
      }
      return resolveComputedSlot(spec, siblings, siblingSlots)
    }
    if (kind === 'dataset') return readDatasetSlot(binding, readDataset)
    if (kind === 'archive') {
      return { state: 'error', message: SERIES_MESSAGE }
    }
    return assertNever(kind)
  }
}

/** 台账标量只读异步缓存，不在同步求值时发请求。 */
function readDatasetSlot(
  binding: BindingView,
  readDataset: ReadDatasetValue | undefined,
): BindingSlot {
  if (readDataset === undefined)
    return { state: 'error', message: SERIES_MESSAGE }
  const detail = binding.detailJson
  if (detail === null || !('datasetKey' in detail))
    return { state: 'error', message: '台账绑定尚未选择数据列' }
  return readDataset(detail.datasetKey, detail) ?? { state: 'pending' }
}

/** 新增一种来源却没在上面认它时，这一行编译不过。 */
function assertNever(kind: never): never {
  throw new Error(`没有认出的绑定来源：${String(kind)}`)
}
