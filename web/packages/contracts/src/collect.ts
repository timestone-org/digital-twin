/** @fileoverview 数据采集数据源、点位、浏览、写入、历史聚合与证书的对外类型契约。 */

// 支持配置的采集协议集合
export const COLLECT_PROTOCOLS = ['http', 'modbus_tcp', 'opcua', 's7'] as const
/** 支持配置的采集协议。 */
export type CollectProtocol = (typeof COLLECT_PROTOCOLS)[number]

export const COLLECT_READABLE_PROTOCOLS = COLLECT_PROTOCOLS // 可读取的采集协议集合
/** 可读取的采集协议。 */
export type CollectReadableProtocol =
  (typeof COLLECT_READABLE_PROTOCOLS)[number]

export const COLLECT_READ_MODES = ['subscribe', 'poll'] as const // 采集读取模式集合
/** 采集读取模式（订阅或轮询）。 */
export type CollectReadMode = (typeof COLLECT_READ_MODES)[number]

// 协议无关的采集点位值类型集合
export const COLLECT_DATA_TYPES = ['float', 'int', 'bool', 'string'] as const
/** 采集点位值类型。 */
export type CollectDataType = (typeof COLLECT_DATA_TYPES)[number]

// 采集点位运行状态筛选枚举集合
export const COLLECT_POINT_STATUSES = [
  'all',
  'abnormal',
  'waiting',
  'stale',
  'good',
] as const
/** 采集点位运行状态筛选值。 */
export type CollectPointStatus = (typeof COLLECT_POINT_STATUSES)[number]

// 数据源采集运行状态集合
export const COLLECT_SOURCE_STATES = [
  'online',
  'connecting',
  'offline',
  'unknown',
] as const
/** 数据源采集运行状态。 */
export type CollectSourceState = (typeof COLLECT_SOURCE_STATES)[number]

// 数据源连接失败错误分类集合
export const COLLECT_ERROR_CATEGORIES = ['transient', 'config', 'auth'] as const
/** 数据源连接失败错误分类。 */
export type CollectErrorCategory = (typeof COLLECT_ERROR_CATEGORIES)[number]

// 点位寻址串校验结果状态集合
export const COLLECT_CHECK_STATUSES = [
  'passed',
  'rejected',
  'unverified',
] as const
/** 点位寻址串校验结果状态。 */
export type CollectCheckStatus = (typeof COLLECT_CHECK_STATUSES)[number]

/** 数据源当前采集运行态信息。 */
export interface CollectSourceRuntime {
  state: CollectSourceState
  /** 采集侧实际挂载的点位数。 */
  point_count: number
  error_category: CollectErrorCategory | null
  /** 错误分类详情或异常类型名。 */
  error_detail: string | null
  leader_instance: string | null
  updated_at: string | null
}

/** 采集数据源对外信息（不包含凭据口令）。 */
export interface CollectSource {
  id: string
  name: string
  /** 数据源唯一编码（创建后不可变更）。 */
  code: string
  /** 用途备注说明。 */
  description: string | null
  protocol: CollectReadableProtocol
  endpoint: string
  /** 设备连接用户名；匿名连接为 null。 */
  username: string | null
  has_credential: boolean
  options_json: Record<string, string>
  read_mode: CollectReadMode
  poll_interval_ms: number
  is_enabled: boolean
  /** 已配置点位总数。 */
  point_count: number
  /** 实时覆盖点位上限。 */
  live_point_limit: number
  runtime: CollectSourceRuntime
  created_at: string
  updated_at: string
}

/** 创建采集数据源的请求参数。 */
export interface CollectSourceCreateInput {
  name: string
  code: string
  description?: string | undefined
  protocol: CollectProtocol
  endpoint: string
  username?: string | undefined
  credential?: string | undefined
  options_json?: Record<string, string> | undefined
  read_mode?: CollectReadMode | undefined
  poll_interval_ms?: number | undefined
  is_enabled?: boolean | undefined
}

/** 更新采集数据源的请求参数（未传字段保持不变）。 */
export interface CollectSourceUpdateInput {
  name?: string | undefined
  /** 传入 null 表示清空备注。 */
  description?: string | null | undefined
  endpoint?: string | undefined
  /** 传入 null 表示改为匿名连接。 */
  username?: string | null | undefined
  credential?: string | null | undefined
  options_json?: Record<string, string> | undefined
  read_mode?: CollectReadMode | undefined
  poll_interval_ms?: number | undefined
  is_enabled?: boolean | undefined
}

/** 数据源连通性测试结果。 */
export interface CollectConnectivity {
  source_id: string
  is_reachable: boolean
  detail: string | null
}

/** 数据源地址空间浏览返回的单个节点项。 */
export interface CollectBrowseItem {
  address: string
  name: string
  has_children: boolean
  /** 是否为可配置为点位的变量节点。 */
  is_variable: boolean
  /** 探测到的变量数据类型；未读取到时为 null。 */
  data_type: CollectDataType | null
}

/** 地址空间分页浏览结果。 */
export interface CollectBrowseResult {
  items: CollectBrowseItem[]
  continuation_token: string | null
  has_more: boolean
}

/** 地址空间子树平铺遍历中的单个节点项。 */
export interface CollectSubtreeItem extends CollectBrowseItem {
  parent: string | null
}

/** 地址空间子树遍历结果。 */
export interface CollectSubtreeResult {
  items: CollectSubtreeItem[]
  is_truncated: boolean
}

/** 采集点位配置信息。 */
export interface CollectPoint {
  id: string
  source_id: string
  node_key: string
  code: string
  name: string
  description?: string | null
  /** 协议寻址串。 */
  address: string
  data_type: CollectDataType
  unit: string | null
  sampling_interval_ms: number
  deadband: number
  archive_enabled: boolean
  archive_max_interval_ms: number
  archive_retention_days: number | null
  created_at: string
  updated_at: string
}

/** 批量创建点位时的单项输入。 */
export interface CollectPointItemInput {
  code: string
  name: string
  description?: string | null
  address: string
  data_type?: CollectDataType | undefined
  unit?: string | null | undefined
  sampling_interval_ms?: number | undefined
  deadband?: number | undefined
  archive_enabled?: boolean | undefined
  archive_max_interval_ms?: number | undefined
  archive_retention_days?: number | null | undefined
}

/** 批量创建采集点位的请求参数。 */
export interface CollectPointCreateInput {
  source_id: string
  items: CollectPointItemInput[]
}

/** 更新单个采集点位的请求参数。 */
export interface CollectPointUpdateInput {
  name?: string | undefined
  description?: string | null | undefined
  address?: string | undefined
  data_type?: CollectDataType | undefined
  unit?: string | null | undefined
  sampling_interval_ms?: number | undefined
  deadband?: number | undefined
  archive_enabled?: boolean | undefined
  archive_max_interval_ms?: number | undefined
  archive_retention_days?: number | null | undefined
}

/** 点位 CSV 导入中的单项更新或新建字段。 */
export interface CollectPointImportItemInput extends CollectPointUpdateInput {
  code: string
}

/** 批量导入采集点位的请求参数。 */
export interface CollectPointImportInput {
  source_id: string
  items: CollectPointImportItemInput[]
  is_skipping_existing?: boolean
}

/** 批量导入采集点位的统计与明细结果。 */
export interface CollectPointImportResult extends CollectPointBatch {
  created_count: number
  updated_count: number
  unchanged_count: number
}

/** 批量删除采集点位的请求参数。 */
export interface CollectPointDeleteInput {
  point_ids: string[]
  is_forced?: boolean | undefined
}

/** 单个点位寻址串在现场的校验结论。 */
export interface CollectAddressCheck {
  address: string
  status: CollectCheckStatus
  detail: string | null
}

/** 批量创建点位的结果与寻址校验明细。 */
export interface CollectPointBatch {
  items: CollectPoint[]
  address_checks: CollectAddressCheck[]
}

/** 更新点位后的保存结果及寻址校验结论。 */
export interface CollectPointSaved {
  point: CollectPoint
  address_check: CollectAddressCheck | null
}

/** 向点位下发写值的执行结果。 */
export interface CollectWriteResult {
  point_id: string
  node_key: string
  is_written: boolean
}

// 点位历史分桶聚合档位集合
export const COLLECT_AGGREGATES = ['avg', 'max', 'min', 'sum', 'count'] as const
/** 点位历史分桶聚合档位。 */
export type CollectAggregate = (typeof COLLECT_AGGREGATES)[number]

/** 单个历史聚合时间桶的数据。 */
export interface CollectHistoryBucket {
  node_key: string
  bucket_start: string
  value: number | null
  sample_count: number
}

/** 点位历史分桶聚合查询结果。 */
export interface CollectHistoryAggregate {
  items: CollectHistoryBucket[]
  interval: string
  aggregate: string
  timezone: string
  is_truncated: boolean
}

export const COLLECT_POINT_BATCH_MAX = 200 // 批量建点单批上限
export const COLLECT_POINT_DELETE_BATCH_MAX = 200 // 批量删点单批上限
export const COLLECT_MIN_INTERVAL_MS = 50 // 采样与轮询周期下限（毫秒）

export const COLLECT_MIN_ARCHIVE_HEARTBEAT_MS = 1 // 归档心跳周期下限（毫秒）

/** 从目标端点读取的待确认公开证书信息。 */
export interface CollectCertificateDiscovery {
  sha256: string
  certificate_der: string
  application_uri: string
}

/** 采集器共用的客户端应用证书信息（DER 为 Base64 编码）。 */
export interface CollectClientCertificate {
  can_replace: boolean
  subject: string
  issuer: string
  application_uri: string
  not_valid_before: string
  not_valid_after: string
  sha256: string
  certificate_der: string
}
