/** @fileoverview 自定义卡片配置的纯函数编辑工具，提供部件与数据格的读取、增删、排序、绑定交换与字段更新。 */
import type { BindingPayload, ConfigField } from '@dt/contracts'
import { readArray, readRecord, readText } from '@dt/modules'

export const PARTS_KEY = 'parts' // 部件列表配置键名
export const CELLS_KEY = 'cells' // 数据格列表配置键名

const MIN_ROWS = 1 // 部件与数据格的最少保留数量
const CELL_BINDING_PATTERN = /^cellValues\[(\d+)\](\..+)$/ // 数据格绑定键名格式

/**
 * 读取配置中指定列表的副本。
 * @param config 卡片配置
 * @param key 列表键名
 */
function rowsOf(config: Record<string, unknown>, key: string): unknown[] {
  return [...readArray(config[key])]
}

/**
 * 返回替换指定列表后的新配置。
 * @param config 卡片配置
 * @param key 列表键名
 * @param rows 新列表
 */
function withRows(
  config: Record<string, unknown>,
  key: string,
  rows: readonly unknown[],
): Record<string, unknown> {
  return { ...config, [key]: [...rows] }
}

/**
 * 读取卡片配置中的部件列表。
 * @param config 卡片配置
 */
export function partsOf(
  config: Record<string, unknown>,
): Record<string, unknown>[] {
  return rowsOf(config, PARTS_KEY).map((one) => readRecord(one))
}

/**
 * 读取卡片配置中的数据格列表。
 * @param config 卡片配置
 */
export function cellsOf(
  config: Record<string, unknown>,
): Record<string, unknown>[] {
  return rowsOf(config, CELLS_KEY).map((one) => readRecord(one))
}

/**
 * 加一件部件，落在末尾。
 * @param config 当前配置
 * @param kind 部件档名
 */
export function addPart(
  config: Record<string, unknown>,
  kind: string,
): Record<string, unknown> {
  return withRows(config, PARTS_KEY, [...partsOf(config), { kind }])
}

/**
 * 删除指定部件，仅剩最少数量时保持不变。
 * @param config 当前配置
 * @param index 部件下标
 */
export function removePart(
  config: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  const rows = partsOf(config)
  if (rows.length <= MIN_ROWS || index < 0 || index >= rows.length)
    return config
  return withRows(
    config,
    PARTS_KEY,
    rows.filter((_row, at) => at !== index),
  )
}

/**
 * 上移或下移指定部件，越界时保持不变。
 * @param config 当前配置
 * @param index 部件下标
 * @param delta 移动偏移量
 */
export function movePart(
  config: Record<string, unknown>,
  index: number,
  delta: number,
): Record<string, unknown> {
  const rows = partsOf(config)
  const to = index + delta
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) {
    return config
  }
  const next = [...rows]
  const moved = next[index]
  const target = next[to]
  if (moved === undefined || target === undefined) return config
  next[index] = target
  next[to] = moved
  return withRows(config, PARTS_KEY, next)
}

/**
 * 在数据格列表末尾新增一个带默认名称的数据格。
 * @param config 当前配置
 */
export function addCell(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const rows = cellsOf(config)
  return withRows(config, CELLS_KEY, [
    ...rows,
    { label: `点位 ${String(rows.length + 1)}`, unit: '', precision: 1 },
  ])
}

/**
 * 删除指定数据格，仅剩最少数量时保持不变。
 * @param config 当前配置
 * @param index 数据格下标
 */
export function removeCell(
  config: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  const rows = cellsOf(config)
  if (rows.length <= MIN_ROWS || index < 0 || index >= rows.length)
    return config
  return withRows(
    config,
    CELLS_KEY,
    rows.filter((_row, at) => at !== index),
  )
}

/**
 * 上移或下移指定数据格，越界时保持不变。
 * @param config 当前配置
 * @param index 数据格下标
 * @param delta 移动偏移量
 */
export function moveCell(
  config: Record<string, unknown>,
  index: number,
  delta: number,
): Record<string, unknown> {
  const rows = cellsOf(config)
  const to = index + delta
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) {
    return config
  }
  const next = [...rows]
  const moved = next[index]
  const target = next[to]
  if (moved === undefined || target === undefined) return config
  next[index] = target
  next[to] = moved
  return withRows(config, CELLS_KEY, next)
}

/**
 * 交换两个数据格对应的点位绑定索引，保证调整格顺序后数据绑定仍跟随原格。
 * @param bindings 节点当前绑定列表
 * @param fromIndex 原下标
 * @param toIndex 目标下标
 */
export function swapCellBindings(
  bindings: readonly BindingPayload[],
  fromIndex: number,
  toIndex: number,
): BindingPayload[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) {
    return [...bindings]
  }
  return bindings.map((binding) => {
    const matched = CELL_BINDING_PATTERN.exec(binding.fieldKey)
    if (matched === null) return binding
    const current = Number(matched[1])
    const suffix = matched[2] ?? ''
    if (current === fromIndex) {
      return { ...binding, fieldKey: `cellValues[${String(toIndex)}]${suffix}` }
    }
    if (current === toIndex) {
      return {
        ...binding,
        fieldKey: `cellValues[${String(fromIndex)}]${suffix}`,
      }
    }
    return binding
  })
}

/**
 * 生成部件在结构栏中的辅助标识文案，优先显示自定义标签，其次显示读数来源名称。
 * @param row 部件行配置
 * @param itemSchema 部件列表项字段声明
 */
export function partRowNote(
  row: Record<string, unknown>,
  itemSchema: readonly ConfigField[],
): string {
  const kind = readText(row.kind).trim()
  const labelKey = kind !== '' ? `${kind}-label` : 'label'
  const label = (readText(row[labelKey]) || readText(row.label)).trim()
  if (label !== '') return label
  const slotKey = kind !== '' ? `${kind}-slot` : 'slot'
  const slot = (readText(row[slotKey]) || readText(row.slot)).trim()
  if (slot === '') return ''
  const slotField =
    itemSchema.find((field) => field.key === slotKey) ??
    itemSchema.find((field) => field.key === 'slot')
  const slotOption = slotField?.options?.find((one) => one.value === slot)
  return slotOption?.label ?? slot
}

/**
 * 修改指定部件或数据格的单个字段值。
 * @param config 当前配置
 * @param key 列表键名
 * @param index 行下标
 * @param field 字段键名
 * @param value 新字段值
 */
export function setRowField(
  config: Record<string, unknown>,
  key: string,
  index: number,
  field: string,
  value: unknown,
): Record<string, unknown> {
  const rows = rowsOf(config, key).map((one) => readRecord(one))
  const row = rows[index]
  if (row === undefined) return config
  rows[index] = { ...row, [field]: value }
  return withRows(config, key, rows)
}

/**
 * 获取指定下标部件的类型标识。
 * @param config 当前配置
 * @param index 部件下标
 */
export function partKindAt(
  config: Record<string, unknown>,
  index: number,
): string {
  return readText(partsOf(config)[index]?.kind)
}
