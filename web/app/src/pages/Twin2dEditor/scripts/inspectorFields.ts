/**
 * @fileoverview 检查器通用工具，提供枚举选项转换、补丁变更判断、字体属性更新比较与常用数值范围。
 */
import type { DtNumberRange, DtSegmentedOption, FontValue } from '@dt/contracts'
import { TWIN_2D_EDGE_ROUTES } from '@dt/twin2d'
import type { Twin2dEdgeRoute } from '@dt/twin2d'

// 0 到 1 的数值输入范围
export const TWIN_2D_UNIT_RANGE: Readonly<DtNumberRange> = Object.freeze({
  min: 0,
  max: 1,
  step: 0.05,
})

// 设计像素的数值输入范围
export const TWIN_2D_PX_RANGE: Readonly<DtNumberRange> = Object.freeze({
  step: 1,
})

/**
 * 将闭合枚举取值表转换为分段选项列表。
 * @param list 枚举取值列表
 * @param labels 各枚举值的显示文本
 */
export function enumOptions<T extends string>(
  list: readonly T[],
  labels: Readonly<Record<T, string>>,
): readonly DtSegmentedOption[] {
  return list.map((value) => ({ value, label: labels[value] }))
}

const ROUTE_ALIAS_OF_ORTHOGONAL: Twin2dEdgeRoute = 'step' // 与正交路由等价的存量别名

/**
 * 生成连线路由下拉选项，仅在当前值为存量别名时保留该项。
 * @param current 当前路由值
 * @param labels 各路由值的显示文本
 */
export function twin2dRouteOptions(
  current: Twin2dEdgeRoute,
  labels: Readonly<Record<Twin2dEdgeRoute, string>>,
): readonly DtSegmentedOption[] {
  const shown = TWIN_2D_EDGE_ROUTES.filter(
    (route) => route !== ROUTE_ALIAS_OF_ORTHOGONAL || route === current,
  )
  return enumOptions(shown, labels)
}

/**
 * 判断补丁中是否存在与当前值不同的字段。
 * @param current 当前字段值对象
 * @param patch 待写入的补丁对象
 */
export function fieldsChanged(
  current: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): boolean {
  return Object.entries(patch).some(([key, value]) => current[key] !== value)
}

/**
 * 返回更新指定字体字段后的副本，空值时移除该字段。
 * @param font 当前字体配置
 * @param key 待更新字段名
 * @param value 新字段值
 */
export function twin2dFontWith<K extends keyof FontValue>(
  font: FontValue,
  key: K,
  value: FontValue[K],
): FontValue {
  const next: FontValue = { ...font }
  if (value === undefined || value === '') delete next[key]
  else next[key] = value
  return next
}

/**
 * 比较两份字体配置的所有字段是否相等。
 * @param a 第一份字体配置
 * @param b 第二份字体配置
 */
export function twin2dSameFont(a: FontValue, b: FontValue): boolean {
  return (
    a.family === b.family &&
    a.size === b.size &&
    a.weight === b.weight &&
    a.letterSpacing === b.letterSpacing &&
    a.color === b.color
  )
}
