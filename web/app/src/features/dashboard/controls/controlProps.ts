/** @fileoverview 配置控件共用的 props 与事件类型契约。 */
import type { ConfigField } from '@dt/contracts'

/** 配置控件接收的 props 契约。 */
export interface ConfigControlProps {
  /** 字段的清单声明。 */
  field: ConfigField
  /** 字段当前值。 */
  value: unknown
  /** 控件嵌套深度。 */
  depth?: number | undefined
  /** 关联标签的主输入元素标识。 */
  controlId?: string | undefined
  /** 是否禁用控件。 */
  disabled?: boolean | undefined
  /** 提交单个子键覆盖值的回调。 */
  updateSubkey?:
    ((key: string, value: unknown, continuous: boolean) => void) | undefined
}

/** 配置控件抛出的事件契约。 */
export interface ConfigControlEmits {
  update: [value: unknown, isContinuous: boolean]
}
