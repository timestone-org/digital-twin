/** @fileoverview 自定义卡片配置的纯函数编辑工具，提供部件与数据格的读取、增删、排序与字段更新。 */
import { readArray, readRecord, readText } from '@dt/modules'

export const PARTS_KEY = 'parts' // 部件列表配置键名
export const CELLS_KEY = 'cells' // 数据格列表配置键名

const MIN_ROWS = 1 // 部件与数据格的最少保留数量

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
