/** @fileoverview 配置选项切换时阻止隐藏当前可见的错误与未应用草稿。 */
import type { ConfigStatus } from './configValues'
import { configError, fieldValue } from './configValues'
import type { FormField } from './schemaForm'
import { visibleFields } from './schemaForm'

/**
 * 查找会因本次变更而被隐藏、且仍存在错误或未应用草稿的字段。
 * @param fields 全部字段定义
 * @param config 当前配置对象
 * @param drafts 各字段编辑状态
 * @param change 待应用的单字段变更
 */
export function hiddenInvalidField(
  fields: readonly FormField[],
  config: Record<string, unknown>,
  drafts: Readonly<Record<string, ConfigStatus>>,
  change: { key: string; value: unknown },
): FormField | undefined {
  const next = new Set(
    visibleFields(fields, { ...config, [change.key]: change.value }).map(
      (field) => field.key,
    ),
  )
  return visibleFields(fields, config).find(
    (field) =>
      !next.has(field.key) && hasIssue(field, config, drafts[field.key]),
  )
}
/**
 * 判断字段当前是否存在错误消息、未应用草稿或校验问题。
 * @param field 字段定义
 * @param config 当前配置对象
 * @param draft 字段编辑状态
 */
function hasIssue(
  field: FormField,
  config: Record<string, unknown>,
  draft: ConfigStatus | undefined,
): boolean {
  return (
    draft?.hasDraft === true ||
    Boolean(draft?.message) ||
    configError(field, fieldValue(field, config)) !== ''
  )
}
