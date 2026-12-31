/** @fileoverview 校验采集共享类型、枚举集合、数值限制与点位编码规则与后端契约一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  CollectAddressCheck,
  CollectBrowseItem,
  CollectBrowseResult,
  CollectCertificateDiscovery,
  CollectClientCertificate,
  CollectConnectivity,
  CollectHistoryAggregate,
  CollectHistoryBucket,
  CollectPoint,
  CollectPointBatch,
  CollectPointImportResult,
  CollectPointSaved,
  CollectSource,
  CollectSourceRuntime,
  CollectSubtreeItem,
  CollectSubtreeResult,
  CollectWriteResult,
  Page,
  PointMatchOut,
  PointMatchesOut,
} from '@dt/contracts'
import {
  COLLECT_DATA_TYPES,
  COLLECT_MIN_INTERVAL_MS,
  COLLECT_POINT_BATCH_MAX,
  COLLECT_POINT_CODE_MAX_LENGTH,
  COLLECT_POINT_CODE_PATTERN,
  COLLECT_POINT_STATUSES,
  COLLECT_PROTOCOLS,
  COLLECT_READ_MODES,
  isCollectPointCode,
} from '@dt/contracts'

/** 接口模型定义中的属性字段结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 平台服务接口契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  components: { schemas: Record<string, OpenApiSchema> }
  paths: Record<
    string,
    {
      get?: {
        parameters?: {
          name: string
          in: string
          schema: { enum?: string[]; default?: string }
        }[]
      }
    }
  >
}
const schemas = spec.components.schemas

/** 将对象类型键映射为真值标记的辅助类型。 */
type Keys<T> = Record<keyof T, true>

// 待核对契约字段的采集模型映射
const SHAPES: Record<string, Record<string, true>> = {
  PointMatchOut: {
    id: true,
    source_id: true,
    node_key: true,
    code: true,
    name: true,
    description: true,
    unit: true,
    source_name: true,
    source_protocol: true,
    is_enabled: true,
    is_exact: true,
    score: true,
  } satisfies Keys<PointMatchOut>,
  PointMatchesOut: {
    items: true,
    mode: true,
    pending_count: true,
    note: true,
  } satisfies Keys<PointMatchesOut>,
  CertificateDiscoveryOut: {
    sha256: true,
    certificate_der: true,
    application_uri: true,
  } satisfies Keys<CollectCertificateDiscovery>,
  ClientCertificateOut: {
    can_replace: true,
    subject: true,
    issuer: true,
    application_uri: true,
    not_valid_before: true,
    not_valid_after: true,
    sha256: true,
    certificate_der: true,
  } satisfies Keys<CollectClientCertificate>,

  SourceOut: {
    id: true,
    name: true,
    code: true,
    description: true,
    protocol: true,
    endpoint: true,
    username: true,
    has_credential: true,
    options_json: true,
    read_mode: true,
    poll_interval_ms: true,
    is_enabled: true,
    point_count: true,
    live_point_limit: true,
    runtime: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<CollectSource>,

  SourceRuntimeOut: {
    state: true,
    point_count: true,
    error_category: true,
    error_detail: true,
    leader_instance: true,
    updated_at: true,
  } satisfies Keys<CollectSourceRuntime>,

  ConnectivityOut: {
    source_id: true,
    is_reachable: true,
    detail: true,
  } satisfies Keys<CollectConnectivity>,

  BrowseItemOut: {
    address: true,
    name: true,
    has_children: true,
    is_variable: true,
    data_type: true,
  } satisfies Keys<CollectBrowseItem>,

  BrowseOut: {
    items: true,
    continuation_token: true,
    has_more: true,
  } satisfies Keys<CollectBrowseResult>,

  SubtreeItemOut: {
    parent: true,
    address: true,
    name: true,
    has_children: true,
    is_variable: true,
    data_type: true,
  } satisfies Keys<CollectSubtreeItem>,

  SubtreeOut: {
    items: true,
    is_truncated: true,
  } satisfies Keys<CollectSubtreeResult>,

  PointOut: {
    description: true,
    id: true,
    source_id: true,
    node_key: true,
    code: true,
    name: true,
    address: true,
    data_type: true,
    unit: true,
    sampling_interval_ms: true,
    deadband: true,
    archive_enabled: true,
    archive_max_interval_ms: true,
    archive_retention_days: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<CollectPoint>,

  AddressCheckOut: {
    address: true,
    status: true,
    detail: true,
  } satisfies Keys<CollectAddressCheck>,

  PointBatchOut: {
    items: true,
    address_checks: true,
  } satisfies Keys<CollectPointBatch>,

  PointImportOut: {
    items: true,
    address_checks: true,
    created_count: true,
    updated_count: true,
    unchanged_count: true,
  } satisfies Keys<CollectPointImportResult>,

  PointSavedOut: {
    point: true,
    address_check: true,
  } satisfies Keys<CollectPointSaved>,

  WriteOut: {
    point_id: true,
    node_key: true,
    is_written: true,
  } satisfies Keys<CollectWriteResult>,

  AggregateBucketOut: {
    node_key: true,
    bucket_start: true,
    value: true,
    sample_count: true,
  } satisfies Keys<CollectHistoryBucket>,

  AggregateOut: {
    items: true,
    interval: true,
    aggregate: true,
    timezone: true,
    is_truncated: true,
  } satisfies Keys<CollectHistoryAggregate>,

  Page_SourceOut_: {
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<Page<CollectSource>>,
}

/** 校验采集共享类型与后端接口模型字段一致。 */
describe('@dt/contracts 的采集类型与 openapi.json 的字段一致', () => {
  /** 验证单个采集模型与后端接口定义的字段完全一致。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })
})

/**
 * 读取指定模型字段的枚举或常量取值集合。
 * @param schemaName 接口模型名
 * @param field 字段名
 */
function literalsOf(schemaName: string, field: string): string[] {
  const property = schemas[schemaName]?.properties?.[field]
  const found: string[] = []
  /**
   * 递归收集节点中的字符串枚举与常量值。
   * @param node 当前检查的属性节点
   */
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return
    const shape: Record<string, unknown> = { ...node }
    if (Array.isArray(shape.enum)) {
      for (const value of shape.enum) {
        if (typeof value === 'string') found.push(value)
      }
    }
    if (typeof shape.const === 'string') found.push(shape.const)
    for (const value of Object.values(shape)) {
      if (Array.isArray(value)) value.forEach(walk)
      else walk(value)
    }
  }
  walk(property)
  return [...new Set(found)].sort()
}

/**
 * 读取指定模型字段的校验约束值。
 * @param schemaName 接口模型名
 * @param field 字段名
 * @param key 约束属性名
 */
function constraintOf(schemaName: string, field: string, key: string): unknown {
  const property = schemas[schemaName]?.properties?.[field]
  if (typeof property !== 'object' || property === null) return undefined
  return Reflect.get(property, key)
}

/** 校验前端常量集合与后端接口枚举定义一致。 */
describe('const 联合与后端的闭合集合一致', () => {
  /** 验证点位运行状态查询参数的枚举值与默认值。 */
  it('点位运行状态查询参数', () => {
    const parameter = spec.paths[
      '/api/v1/platform/collect-points'
    ]?.get?.parameters?.find(
      (one) => one.in === 'query' && one.name === 'status',
    )
    expect(parameter).toBeDefined()
    expect([...(parameter?.schema.enum ?? [])].sort()).toEqual(
      [...COLLECT_POINT_STATUSES].sort(),
    )
    expect(parameter?.schema.default).toBe('all')
  })
  /** 验证采集协议枚举值一致。 */
  it('协议', () => {
    expect([...COLLECT_PROTOCOLS].sort()).toEqual(
      literalsOf('SourceCreateIn', 'protocol'),
    )
  })

  /** 验证采集读取方式枚举值一致。 */
  it('读取方式', () => {
    expect([...COLLECT_READ_MODES].sort()).toEqual(
      literalsOf('SourceCreateIn', 'read_mode'),
    )
  })

  /** 验证点位数据类型枚举值一致。 */
  it('数据类型', () => {
    expect([...COLLECT_DATA_TYPES].sort()).toEqual(
      literalsOf('PointItemIn', 'data_type'),
    )
  })
})

/** 校验前后端共享的采集数值约束一致。 */
describe('两处前后端各存一份的数字', () => {
  /** 验证批量建点的单批上限与后端约束一致。 */
  it('批量建点的单批上限与后端同值', () => {
    expect(constraintOf('PointCreateIn', 'items', 'maxItems')).toBe(
      COLLECT_POINT_BATCH_MAX,
    )
  })

  /** 验证采样周期下限与后端约束一致。 */
  it('采样周期的下限与后端同值', () => {
    expect(constraintOf('PointItemIn', 'sampling_interval_ms', 'minimum')).toBe(
      COLLECT_MIN_INTERVAL_MS,
    )
  })
})

/** 校验点位编码规则在前后端之间的一致性。 */
describe('点位编码的前后端约束一致', () => {
  /** 验证点位编码字符集与长度约束一致且不影响数据源编码。 */
  it('共享点位编码字符集与长度，不放宽数据源编码', () => {
    expect(constraintOf('PointItemIn', 'code', 'pattern')).toBe(
      COLLECT_POINT_CODE_PATTERN.source,
    )
    expect(constraintOf('PointItemIn', 'code', 'minLength')).toBe(1)
    expect(constraintOf('PointItemIn', 'code', 'maxLength')).toBe(
      COLLECT_POINT_CODE_MAX_LENGTH,
    )
    expect(constraintOf('SourceCreateIn', 'code', 'pattern')).toBe(
      '^[A-Za-z0-9][A-Za-z0-9._-]*$',
    )
  })

  /** 验证点位编码接受可见字符并排除冒号与控制字符。 */
  it('接受可见 ASCII 符号，排除冒号与控制字符', () => {
    for (let value = 0; value < 128; value += 1) {
      const code = String.fromCharCode(value)
      expect(isCollectPointCode(code)).toBe(
        value >= 33 && value <= 126 && value !== 58,
      )
    }
  })

  /** 验证拒绝非法字符、空白、冒号及超长点位编码。 */
  it.each(['', '温度点', 'pump:freq', 'pump freq', 'a'.repeat(65)])(
    '拒绝非 ASCII、空白、冒号和超长编码 %s',
    (code) => {
      expect(isCollectPointCode(code)).toBe(false)
    },
  )

  /** 验证接受达到最大长度的点位编码。 */
  it('允许 64 个字符的点位编码', () => {
    expect(isCollectPointCode('#'.repeat(64))).toBe(true)
  })
})
