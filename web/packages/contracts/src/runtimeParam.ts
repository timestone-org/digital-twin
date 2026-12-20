/** @fileoverview 运行期可编辑参数的配置项契约。 */

// 可编辑运行参数的分组列表
export const RUNTIME_PARAM_SECTIONS = [
  'opcua',
  'dashboard',
  'collect',
  'archive',
  'dataset',
  'knowledge',
  'assistant',
  'report',
  'modeling',
  'hvac',
  'live',
] as const

/** 运行参数分组标识。 */
export type RuntimeParamSection = (typeof RUNTIME_PARAM_SECTIONS)[number]

// 运行参数编辑控件类型列表
export const RUNTIME_PARAM_KINDS = ['int', 'float', 'switch', 'text'] as const
/** 运行参数编辑控件类型。 */
export type RuntimeParamKind = (typeof RUNTIME_PARAM_KINDS)[number]

// 运行参数生效档位列表
export const RUNTIME_PARAM_TIERS = ['instant', 'reconnect', 'restart'] as const
/** 运行参数生效档位。 */
export type RuntimeParamTier = (typeof RUNTIME_PARAM_TIERS)[number]

// 需要二次确认的危险变更方向列表
export const RUNTIME_PARAM_DANGERS = ['off', 'on', 'decrease'] as const
/** 需要二次确认的危险变更方向。 */
export type RuntimeParamDanger = (typeof RUNTIME_PARAM_DANGERS)[number]

/** 运行期可编辑参数的元数据与当前值状态。 */
export interface RuntimeParamItem {
  section: RuntimeParamSection
  /** 配置字段名。 */
  key: string
  /** 对应的环境变量名。 */
  envName: string
  /** 修改该参数所需的权限码。 */
  writeCode: string
  label: string
  /** 参数用途与调整影响说明。 */
  hint: string
  kind: RuntimeParamKind
  /** 数值单位后缀，开关项为空串。 */
  unit: string
  step: number
  minimum: number
  maximum: number
  tier: RuntimeParamTier
  danger: RuntimeParamDanger | null
  /** 当前生效值。 */
  value: number | boolean | string
  /** 默认配置值。 */
  defaultValue: number | boolean | string
  overridden: boolean
  /** 最近修改者标识，未覆盖时为 null。 */
  updatedBy: string | null
  /** 最近修改者账号名。 */
  updatedByName?: string | null
  updatedAt: string | null
  /** 修改前的生效值。 */
  previousValue: number | boolean | string | null
}
