/** @fileoverview 点位选择弹窗中绑定槽位的可读标签生成。 */
import {
  TWIN_VIEW_BINDINGS,
  twinBindingRows,
  type TwinConfig,
} from '@dt/twin-config'

import { expandSubSlotRows } from '@/features/dashboard/bindingSlots'

/**
 * 生成绑定槽位的可读名称；无法识别时回退为字段键。
 * @param config 当前孪生配置
 * @param fieldKey 目标绑定字段键
 */
export function twinPickLabel(config: TwinConfig, fieldKey: string): string {
  const row = expandSubSlotRows(
    twinBindingRows(config),
    TWIN_VIEW_BINDINGS,
  ).find((item) => item.fieldKey === fieldKey)
  if (row === undefined) return fieldKey
  const spec = TWIN_VIEW_BINDINGS.find((item) => item.key === row.slotKey)
  const sub = fieldKey.slice(fieldKey.lastIndexOf('.') + 1)
  const field = spec?.arrayFields?.find((item) => item.key === sub)
  return [spec?.label, row.label, field?.label]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ')
}
