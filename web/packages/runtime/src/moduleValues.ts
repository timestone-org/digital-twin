/**
 * @fileoverview 模块绑定求值器，将节点绑定列表通过注入的读取器求值并转换后输出为组件值对象、逐槽元信息及状态计数。
 */
import type {
  BindingView,
  BindingSpec,
  BindingTransform,
  HistoryPoint,
  ModuleSlotMeta,
} from '@dt/contracts'

/** 单条绑定的读取结果联合类型。 */
export type BindingSlot =
  | {
      state: 'ok'
      value: unknown
      /** 采样或统计桶时间戳（UTC 毫秒）。 */
      timestampMs?: number
      /** 是否随实时通道断开而标记陈旧。 */
      dependsOnRealtime?: boolean
      /** 历史数据点序列。 */
      points?: readonly HistoryPoint[]
      /** 历史序列是否被截断。 */
      isTruncated?: boolean
      /** 历史序列截断方向。 */
      truncatedSide?: 'early' | 'late'
      /** 当前值是否来自陈旧降级结果。 */
      isStale?: boolean
    }
  /** 尚未收到首帧数据。 */
  | { state: 'pending' }
  /** 读取失败及错误说明。 */
  | { state: 'error'; message: string }

/**
 * 读取单条绑定当前值的函数类型。
 * @param binding 目标绑定定义
 * @param siblings 同节点已求值槽的展示值映射
 * @param siblingSlots 同节点已求值槽的元信息映射
 */
export type BindingValueReader = (
  binding: BindingView,
  siblings: Readonly<Record<string, unknown>>,
  siblingSlots?: Readonly<Record<string, ModuleSlotMeta>>,
) => BindingSlot

/** 模块各档绑定槽的数量统计。 */
export interface ModuleValuesTally {
  /** 已配置绑定总数。 */
  bound: number
  /** 成功取得非空值的槽数量。 */
  ok: number
  /** 带实时采样依赖且取得非空值的槽数量。 */
  sampled: number
  /** 读取成功但值为空的槽数量。 */
  empty: number
  /** 等待首帧数据的槽数量。 */
  pending: number
  /** 读取失败的槽数量。 */
  error: number
}

/** 模块一次绑定求值的输出结果。 */
export interface ModuleValues {
  /** 传递给模块的渲染值对象。 */
  values: Record<string, unknown>
  /** 各失败槽对应的错误信息映射。 */
  errors: Record<string, string>
  /** 已配置槽的元信息映射。 */
  slots: Record<string, ModuleSlotMeta>
  tally: ModuleValuesTally
  /** 所有结果中最新的采样时间戳，无则返回 null。 */
  valueTimeMs: number | null
}

/** 模块绑定求值的输入参数。 */
export interface ModuleValuesInput {
  /** 模块清单声明的绑定槽列表。 */
  specs: readonly BindingSpec[]
  /** 节点已配置的绑定列表。 */
  bindings: readonly BindingView[]
  read: BindingValueReader
}

const CYCLE_MESSAGE = '派生绑定的输入成环，收敛不了' // 派生绑定循环依赖错误提示

// 数组槽位键格式匹配正则
const ARRAY_FIELD_KEY =
  /^(?<key>[A-Za-z_$][\w$-]*)\[(?<index>\d+)\](?:\.(?<sub>[A-Za-z_$][\w$-]*))?$/

/** 绑定求值过程中的累计状态对象。 */
interface EvaluationState {
  values: Record<string, unknown>
  errors: Record<string, string>
  slots: Record<string, ModuleSlotMeta>
  siblings: Record<string, unknown>
  tally: ModuleValuesTally
  valueTimeMs: number | null
}

/**
 * 判断未知值是否为数组。
 * @param value 待判断的值
 */
function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/**
 * 判断未知值是否为普通键值对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 按槽键路径将值写入目标值对象，支持数组行与子槽位路径。
 * @param values 目标值对象
 * @param fieldKey 绑定槽键路径
 * @param value 待写入的值
 */
export function injectFieldValue(
  values: Record<string, unknown>,
  fieldKey: string,
  value: unknown,
): void {
  const groups = ARRAY_FIELD_KEY.exec(fieldKey)?.groups
  const key = groups?.key
  const index = groups?.index
  if (key === undefined || index === undefined) {
    values[fieldKey] = value
    return
  }
  const rows = ensureArray(values, key)
  const at = Number(index)
  const sub = groups?.sub
  if (sub === undefined) rows[at] = value
  else ensureRow(rows, at)[sub] = value
}

/**
 * 获取或初始化目标对象上指定键对应的数组。
 * @param bag 目标对象
 * @param key 数组字段键名
 */
function ensureArray(bag: Record<string, unknown>, key: string): unknown[] {
  const current = bag[key]
  if (isUnknownArray(current)) return current
  const created: unknown[] = []
  bag[key] = created
  return created
}

/**
 * 获取或初始化数组指定下标处的行对象。
 * @param rows 目标数组
 * @param index 行下标
 */
function ensureRow(rows: unknown[], index: number): Record<string, unknown> {
  const current = rows[index]
  if (isRecord(current)) return current
  const created: Record<string, unknown> = {}
  rows[index] = created
  return created
}

/**
 * 获取数组行子槽对应的伴生历史序列槽键名，非数组子槽返回 undefined。
 * @param fieldKey 绑定槽键路径
 */
export function pointsFieldKeyOf(fieldKey: string): string | undefined {
  const groups = ARRAY_FIELD_KEY.exec(fieldKey)?.groups
  return groups?.sub === undefined ? undefined : `${fieldKey}Points`
}

/**
 * 根据绑定槽键路径查找对应的绑定槽声明。
 * @param specs 模块清单声明的绑定槽列表
 * @param fieldKey 绑定槽键路径
 */
export function resolveBindingSpec(
  specs: readonly BindingSpec[],
  fieldKey: string,
): BindingSpec | undefined {
  const groups = ARRAY_FIELD_KEY.exec(fieldKey)?.groups
  const parent = specs.find((spec) => spec.key === (groups?.key ?? fieldKey))
  const sub = groups?.sub
  if (parent === undefined || sub === undefined) return parent
  return parent.arrayFields?.find((spec) => spec.key === sub)
}

/**
 * 对数值应用绑定的缩放、偏移与舍入变换。
 * @param value 原始绑定值
 * @param transform 数值变换配置
 */
export function applyBindingTransform(
  value: unknown,
  transform: BindingTransform | null,
): unknown {
  if (transform === null || typeof value !== 'number') return value
  const scaled = value * (transform.scale ?? 1) + (transform.offset ?? 0)
  const round = transform.round
  if (round === null || round === undefined || !Number.isFinite(round)) {
    return scaled
  }
  const unit = Math.pow(10, round)
  const rounded = Math.round(scaled * unit) / unit
  return Number.isFinite(rounded) ? rounded : scaled
}

/**
 * 对历史序列的每个数据点应用定值变换。
 * @param points 原始历史数据点列表
 * @param transform 数值变换配置
 */
function transformPoints(
  points: readonly HistoryPoint[],
  transform: BindingTransform | null,
): readonly HistoryPoint[] {
  if (transform === null) return points
  return points.map((point) => ({
    t: point.t,
    v: applyBindingTransform(point.v, transform),
  }))
}

/**
 * 按绑定槽声明的枚举映射将数值转换为展示语义值。
 * @param value 变换后的绑定值
 * @param spec 绑定槽声明
 */
export function applyEnumMap(
  value: unknown,
  spec: BindingSpec | undefined,
): unknown {
  const enumMap = spec?.enumMap
  if (enumMap === undefined || typeof value !== 'number') return value
  return enumMap[String(value)] ?? value
}

/**
 * 将原始绑定值经定值变换与枚举映射转换为最终渲染值。
 * @param value 原始绑定值
 * @param binding 绑定配置对象
 * @param spec 绑定槽声明
 */
export function bindingDisplayValue(
  value: unknown,
  binding: BindingView,
  spec: BindingSpec | undefined,
): unknown {
  return applyEnumMap(applyBindingTransform(value, binding.transformJson), spec)
}

/**
 * 执行模块全部普通绑定与派生绑定的求值与汇总。
 * @param input 求值输入参数
 */
export function computeModuleValues(input: ModuleValuesInput): ModuleValues {
  const state: EvaluationState = {
    values: {},
    errors: {},
    slots: {},
    siblings: {},
    tally: { bound: 0, ok: 0, empty: 0, pending: 0, error: 0, sampled: 0 },
    valueTimeMs: null,
  }
  const derived: BindingView[] = []
  for (const binding of input.bindings) {
    if (binding.computeJson === null) resolveBinding(binding, input, state)
    else derived.push(binding)
  }
  resolveDerived(derived, input, state)
  return {
    values: state.values,
    errors: state.errors,
    slots: state.slots,
    tally: state.tally,
    valueTimeMs: state.valueTimeMs,
  }
}

/**
 * 读取并求值单条绑定，同时更新累计结果与统计计数。
 * @param binding 目标绑定配置
 * @param input 求值输入参数
 * @param state 求值累计状态
 */
function resolveBinding(
  binding: BindingView,
  input: ModuleValuesInput,
  state: EvaluationState,
): void {
  state.tally.bound += 1
  const slot = withInputMetadata(
    binding,
    input.read(binding, state.siblings, state.slots),
    state.slots,
  )
  if (slot.state === 'pending') {
    state.tally.pending += 1
    state.slots[binding.fieldKey] = { state: 'pending' }
    return
  }
  if (slot.state === 'error') {
    state.tally.error += 1
    state.errors[binding.fieldKey] = slot.message
    state.slots[binding.fieldKey] = { state: 'error', message: slot.message }
    return
  }
  noteTimestamp(state, slot.timestampMs)
  state.slots[binding.fieldKey] = okSlotMeta(slot)
  injectPoints(state.values, binding, slot.points)
  const spec = resolveBindingSpec(input.specs, binding.fieldKey)
  const value = bindingDisplayValue(slot.value, binding, spec)
  if (value === null || value === undefined) state.tally.empty += 1
  else {
    state.tally.ok += 1
    if (slot.timestampMs !== undefined && slot.dependsOnRealtime !== false)
      state.tally.sampled += 1
  }
  state.siblings[binding.fieldKey] = value
  injectFieldValue(state.values, binding.fieldKey, value)
}

/**
 * 为派生绑定合并其输入槽的时间戳、陈旧标记与实时依赖元信息。
 * @param binding 目标绑定配置
 * @param slot 读取器返回的绑定结果
 * @param siblings 同节点已求值槽的元信息映射
 */
function withInputMetadata(
  binding: BindingView,
  slot: BindingSlot,
  siblings: Readonly<Record<string, ModuleSlotMeta>>,
): BindingSlot {
  if (slot.state !== 'ok' || binding.computeJson === null) return slot
  let timestampMs = slot.timestampMs
  let isStale = slot.isStale === true
  for (const key of binding.computeJson.inputs) {
    const input = siblings[key]
    timestampMs = earlierTimestamp(timestampMs, input?.timestampMs)
    if (input?.isStale === true) isStale = true
  }
  return {
    ...slot,
    ...(timestampMs === undefined ? {} : { timestampMs }),
    ...(isStale ? { isStale: true } : {}),
    ...(realtimeDependencyOf(slot, binding.computeJson.inputs, siblings) ===
    false
      ? { dependsOnRealtime: false }
      : {}),
  }
}

/**
 * 汇总派生绑定及其输入槽的实时通道依赖标志。
 * @param slot 读取器返回的成功结果
 * @param inputs 派生绑定的输入槽键列表
 * @param siblings 同节点已求值槽的元信息映射
 */
function realtimeDependencyOf(
  slot: Extract<BindingSlot, { state: 'ok' }>,
  inputs: readonly string[],
  siblings: Readonly<Record<string, ModuleSlotMeta>>,
): boolean | undefined {
  let dependency = slot.dependsOnRealtime
  for (const key of inputs) {
    const input = siblings[key]
    if (input?.timestampMs === undefined) continue
    if (input.dependsOnRealtime !== false) return true
    dependency ??= false
  }
  return dependency
}

/**
 * 返回两个可选时间戳中的较早值。
 * @param left 左侧时间戳
 * @param right 右侧时间戳
 */
function earlierTimestamp(
  left: number | undefined,
  right: number | undefined,
): number | undefined {
  if (left === undefined) return right
  return right === undefined ? left : Math.min(left, right)
}

/**
 * 提取成功绑定结果对应的槽元信息对象。
 * @param slot 成功状态的绑定读取结果
 */
function okSlotMeta(
  slot: Extract<BindingSlot, { state: 'ok' }>,
): ModuleSlotMeta {
  return {
    state: 'ok',
    ...(slot.timestampMs !== undefined
      ? { timestampMs: slot.timestampMs }
      : {}),
    ...(slot.isTruncated !== undefined
      ? { isTruncated: slot.isTruncated }
      : {}),
    ...(slot.truncatedSide !== undefined
      ? { truncatedSide: slot.truncatedSide }
      : {}),
    ...(slot.isStale !== undefined ? { isStale: slot.isStale } : {}),
    ...(slot.dependsOnRealtime === false ? { dependsOnRealtime: false } : {}),
  }
}

/**
 * 将变换后的历史序列写入对应的伴生槽键。
 * @param values 目标值对象
 * @param binding 目标绑定配置
 * @param points 原始历史序列
 */
function injectPoints(
  values: Record<string, unknown>,
  binding: BindingView,
  points: readonly HistoryPoint[] | undefined,
): void {
  if (points === undefined) return
  const key = pointsFieldKeyOf(binding.fieldKey)
  if (key === undefined) return
  injectFieldValue(values, key, transformPoints(points, binding.transformJson))
}

/**
 * 更新累计状态中的最新采样时间戳。
 * @param state 求值累计状态
 * @param timestampMs 当前绑定的采样时间戳
 */
function noteTimestamp(
  state: EvaluationState,
  timestampMs: number | undefined,
): void {
  if (timestampMs === undefined) return
  state.valueTimeMs =
    state.valueTimeMs === null
      ? timestampMs
      : Math.max(state.valueTimeMs, timestampMs)
}

/**
 * 按依赖就绪顺序迭代求解派生绑定，并将无法收敛的项标记为成环错误。
 * @param derived 待求解的派生绑定列表
 * @param input 求值输入参数
 * @param state 求值累计状态
 */
function resolveDerived(
  derived: readonly BindingView[],
  input: ModuleValuesInput,
  state: EvaluationState,
): void {
  const unresolved = new Set(derived.map((binding) => binding.fieldKey))
  let pending: readonly BindingView[] = derived
  while (pending.length > 0) {
    const waiting: BindingView[] = []
    const ready: BindingView[] = []
    for (const binding of pending) {
      if (waitsForSibling(binding, unresolved)) waiting.push(binding)
      else ready.push(binding)
    }
    if (ready.length === 0) break
    for (const binding of ready) {
      unresolved.delete(binding.fieldKey)
      resolveBinding(binding, input, state)
    }
    pending = waiting
  }
  for (const binding of pending) reportCycle(binding, state)
}

/**
 * 判断派生绑定是否仍依赖尚未求解的同节点槽。
 * @param binding 派生绑定配置
 * @param unresolved 未求解的槽键集合
 */
function waitsForSibling(
  binding: BindingView,
  unresolved: ReadonlySet<string>,
): boolean {
  return (binding.computeJson?.inputs ?? []).some((key) => unresolved.has(key))
}

/**
 * 将成环的派生绑定记录为错误并写入空值。
 * @param binding 成环的派生绑定配置
 * @param state 求值累计状态
 */
function reportCycle(binding: BindingView, state: EvaluationState): void {
  state.tally.bound += 1
  state.tally.error += 1
  state.errors[binding.fieldKey] = CYCLE_MESSAGE
  state.slots[binding.fieldKey] = { state: 'error', message: CYCLE_MESSAGE }
  state.siblings[binding.fieldKey] = null
  injectFieldValue(state.values, binding.fieldKey, null)
}
