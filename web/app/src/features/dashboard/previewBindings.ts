/** @fileoverview 将模块清单中的演示值转换为静态绑定列表。 */
import type { BindingSpec, BindingView, ModulePreview } from '@dt/contracts'

const PREVIEW_ID = 'preview' // 演示绑定 ID 前缀

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 构造单条静态演示绑定。
 * @param fieldKey 槽键
 * @param value 演示值
 */
function staticBinding(fieldKey: string, value: unknown): BindingView {
  return {
    id: `${PREVIEW_ID}:${fieldKey}`,
    fieldKey,
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: value,
    computeJson: null,
    detailJson: null,
    transformJson: null,
  }
}

/**
 * 将数组槽的演示值展开为逐行静态绑定。
 * @param key 槽键
 * @param rows 演示值中的数组
 */
function arrayBindings(key: string, rows: readonly unknown[]): BindingView[] {
  return rows.flatMap((row, index) => {
    if (!isRecord(row)) return [staticBinding(`${key}[${index}]`, row)]
    return Object.entries(row).map(([sub, value]) =>
      staticBinding(`${key}[${index}].${sub}`, value),
    )
  })
}

/**
 * 根据模块清单声明的绑定槽将演示值转换为静态绑定列表，忽略未声明或为空的槽位。
 * @param specs 模块清单声明的绑定槽
 * @param preview 清单的演示配置段
 */
export function previewBindings(
  specs: readonly BindingSpec[],
  preview: ModulePreview | undefined,
): BindingView[] {
  const values = preview?.values
  if (values === undefined) return []
  return specs.flatMap((spec) => {
    const value = values[spec.key]
    if (value === undefined || value === null) return []
    if (spec.isArray === true && Array.isArray(value)) {
      return arrayBindings(spec.key, value)
    }
    return [staticBinding(spec.key, value)]
  })
}
