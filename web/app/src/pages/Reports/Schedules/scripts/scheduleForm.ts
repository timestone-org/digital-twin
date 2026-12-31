/** @fileoverview 定时规则名称与延迟小时数的表单校验。 */
import type { ReportScheduleUpdate } from '@dt/contracts'

/** 定时规则表单字段错误信息。 */
export interface ScheduleErrors {
  name: string
  delayHours: string
}
/** 校验通过后的定时规则可编辑字段。 */
type ScheduleFields = Required<
  Pick<ReportScheduleUpdate, 'name' | 'delay_hours'>
>

/** 创建空的定时规则字段错误对象。 */
export function emptyScheduleErrors(): ScheduleErrors {
  return { name: '', delayHours: '' }
}

/**
 * 校验定时规则表单输入并将合法延迟转为整数小时。
 * @param name 规则名称
 * @param delay 延迟小时数文本
 */
export function validateScheduleFields(
  name: string,
  delay: string,
): { fields: ScheduleFields | null; errors: ScheduleErrors } {
  const trimmedName = name.trim()
  const hours = delay.trim()
  const delayHours = Number(hours)
  const errors = emptyScheduleErrors()
  if (!trimmedName) errors.name = '规则名称不能为空'
  else if (Array.from(trimmedName).length > 128)
    errors.name = '规则名称最多 128 个字符'
  if (!/^\d+$/.test(hours) || !Number.isFinite(delayHours) || delayHours > 720)
    errors.delayHours = '请输入 0～720 的整数小时数'
  return {
    fields:
      errors.name || errors.delayHours
        ? null
        : { name: trimmedName, delay_hours: delayHours },
    errors,
  }
}
