/** @fileoverview 配置对象的按路径只读与不可变写入工具，供嵌套表单控件使用。 */

import type { ConfigField } from '@dt/contracts'

/** 配置访问路径，字符串表示对象键，数字表示数组下标。 */
export type ConfigPath = readonly (string | number)[]

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 判断值是否为未知元素类型的只读数组。
 * @param value 待检查的值
 */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

/**
 * 按路径读取配置值，提供字段声明时缺省的中间父对象沿用声明默认值。
 * @param root 配置根对象
 * @param path 目标路径
 * @param schema 顶层字段声明列表
 */
export function readConfigAt(
  root: unknown,
  path: ConfigPath,
  schema?: readonly ConfigField[],
): unknown {
  let fields = schema
  let cursor: unknown = root
  for (const [index, segment] of path.entries()) {
    if (typeof segment === 'number') {
      if (!isUnknownArray(cursor)) return undefined
      cursor = cursor[segment]
      fields = undefined
      continue
    }
    const record = isRecord(cursor) ? cursor : {}
    const field: ConfigField | undefined = fields?.find(
      (entry) => entry.key === segment,
    )
    cursor =
      Object.hasOwn(record, segment) || index === path.length - 1
        ? record[segment]
        : field?.default
    fields = field?.fields
  }
  return cursor
}

/**
 * 沿指定路径不可变地写入新值并返回新配置对象。
 * @param root 配置根对象
 * @param path 目标路径，空路径表示整体替换
 * @param value 待写入的新值
 * @param fields 当前层级字段声明列表
 */
export function writeConfigAt(
  root: Record<string, unknown>,
  path: ConfigPath,
  value: unknown,
  fields?: readonly ConfigField[],
): Record<string, unknown> {
  const [head, ...rest] = path
  if (head === undefined) {
    return isRecord(value) ? value : root
  }
  const next = writeInto(root, head, rest, value, fields)
  return isRecord(next) ? next : root
}

/**
 * 不可变地更新容器中的指定键或下标，容器类型不匹配时新建对应容器。
 * @param container 当前容器值
 * @param segment 当前路径段
 * @param rest 剩余路径段
 * @param value 待写入的新值
 * @param fields 当前层级字段声明列表
 */
function writeInto(
  container: unknown,
  segment: string | number,
  rest: ConfigPath,
  value: unknown,
  fields?: readonly ConfigField[],
): unknown {
  if (typeof segment === 'number') {
    const rows: unknown[] = isUnknownArray(container) ? [...container] : []
    rows[segment] = descend(rows[segment], rest, value)
    return rows
  }
  const record = isRecord(container) ? { ...container } : {}
  if (rest.length === 0 && value === undefined) {
    delete record[segment]
    return record
  }
  const field = fields?.find((entry) => entry.key === segment)
  const previous = Object.hasOwn(record, segment)
    ? record[segment]
    : field?.default
  record[segment] = descend(previous, rest, value, field?.fields)
  return record
}

/**
 * 沿剩余路径递归写入新值，路径耗尽时直接返回新值。
 * @param current 当前节点值
 * @param rest 剩余路径段
 * @param value 待写入的新值
 * @param fields 当前层级字段声明列表
 */
function descend(
  current: unknown,
  rest: ConfigPath,
  value: unknown,
  fields?: readonly ConfigField[],
): unknown {
  const [head, ...tail] = rest
  if (head === undefined) return value
  return writeInto(current, head, tail, value, fields)
}
