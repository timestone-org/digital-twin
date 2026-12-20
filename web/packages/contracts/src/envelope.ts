/** @fileoverview 后端统一响应信封、分页形状与错误码定义。 */

/** 所有响应体的唯一形状。204 无 body 时不适用。 */
export interface ApiEnvelope<TData> {
  code: number
  message: string
  data: TData | null
  trace_id: string
  details?: FieldError[]
}

/** 字段级校验错误。`field` 是点号与方括号表达的嵌套路径。 */
export interface FieldError {
  field: string
  code: string
  message: string
}

/** 页码分页的集合响应。 */
export interface Page<TItem> {
  items: TItem[]
  page: number
  size: number
  total: number
}

/** 游标分页的集合响应。 */
export interface CursorPage<TItem> {
  items: TItem[]
  /** 下一页游标，调用方原样回传。 */
  next: string | null
  has_more: boolean
}

export const SUCCESS_CODE = 0 // 成功响应业务码

// 前端按码分支的已发布错误码表
export const ERROR_CODES = {
  validationFailed: 40001,
  rateLimited: 40002,
  notFound: 40003,
  conflict: 40004,
  unauthenticated: 40100,
  invalidCredentials: 40101,
  tokenInvalid: 40102,
  refreshRejected: 40103,
  accountDisabled: 40104,
  serviceKeyInvalid: 40105,
  permissionRequired: 40106,
  grantExceedsOperator: 40107,
  targetHigherPrivileged: 40108,
  selfLockout: 40109,
  builtinImmutable: 40110,
  tooManyLoginAttempts: 40111,
  signupDisabled: 40112,
  /** 台账编码已被占用。 */
  datasetTableCodeTaken: 41203,
  /** 同一张台账下已有同名列标识。 */
  datasetColumnKeyTaken: 41204,
  /** 台账下仍存在数据行，需二次确认后强制删除。 */
  datasetTableNotEmpty: 41205,
  /** 仍有其他列公式引用该列。 */
  datasetColumnInUse: 41206,
  /** 其他台账的公式引用该表。 */
  datasetTableInUse: 41209,
  /** 已有历史桶回填任务正在运行。 */
  datasetBackfillBusy: 41231,
  /** 取消时回填任务已不在运行。 */
  datasetBackfillNotRunning: 41232,
  /** 库公式语法、引用或依赖无效。 */
  datasetFormulaInvalid: 41212,
  /** 公式标识已被占用。 */
  datasetFormulaCodeTaken: 41221,
  /** 公式仍被台账列或其他库公式引用。 */
  datasetFormulaInUse: 41222,
  /** 预设公式不允许删除或恢复出厂规则。 */
  datasetFormulaPresetRule: 41223,
  /** 同一次成功运行已经发布过模型版本。 */
  modelingRunAlreadyPublished: 41411,
  /** 命令已受理但结果尚未确认。 */
  modelingCommandPending: 41443,
  /** 同一幂等键命中旧式命令冲突。 */
  modelingLegacyCommandConflict: 41444,
  modelingDeletionImpactChanged: 41446,
  workshopNotFound: 41601,
  roomNotFound: 41602,
  acUnitNotFound: 41603,
  workshopNameTaken: 41604,
  roomNameTaken: 41605,
  acUnitSerialTaken: 41606,
  workshopNotEmpty: 41607,
  roomNotEmpty: 41608,
  datasetNotFound: 41609,
  bindingNotFound: 41610,
  sourceObjectInvalid: 41611,
  sourceObjectShapeMismatch: 41612,
  timeRangeInvalid: 41613,
  metricUnknown: 41614,
  cursorInvalid: 41615,
  startupRebuildInProgress: 41616,
  /** 服务组合与模型工件不匹配。 */
  modelConfigInvalid: 41620,
  /** 对话版本冲突，需重新拉取后重试。 */
  knowledgeChatConflict: 42323,
  hierarchyProjectUnavailable: 42501,
  internal: 50000,
  dependencyUnavailable: 50001,
  /** 外部数据源不可用。 */
  sourceUnavailable: 51601,
} as const

/** 已发布的业务错误码联合类型。 */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES]
