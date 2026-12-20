/** @fileoverview 空调原始数据取数错误分类与用户提示文案转换。 */
import { ERROR_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

// 原始数据错误类别集合
export const AC_DATA_FAULTS = [
  'unbound',
  'unavailable',
  'range',
  'other',
] as const
/** 空调原始数据取数错误类别。 */
export type AcDataFault = (typeof AC_DATA_FAULTS)[number]

/** 分类后的空调原始数据错误描述。 */
export interface AcDataProblem {
  kind: AcDataFault
  message: string
}

/**
 * 将取数异常分类并转换为可展示的错误描述。
 * @param caught 捕获的异常对象
 */
export function describeAcDataError(caught: unknown): AcDataProblem {
  const code = caught instanceof BizError ? caught.code : null
  if (code === ERROR_CODES.bindingNotFound) {
    return {
      kind: 'unbound',
      message:
        '当前空调尚未绑定数据源。请在空调台账的「数据与达标」中完成绑定。',
    }
  }
  if (code === ERROR_CODES.sourceUnavailable) {
    return {
      kind: 'unavailable',
      message:
        '外部数据源暂不可用，无法读取所选时段的数据。请在数据源恢复后重试。',
    }
  }
  if (code === ERROR_CODES.timeRangeInvalid) {
    return { kind: 'range', message: describeError(caught) }
  }
  return { kind: 'other', message: describeError(caught) }
}
