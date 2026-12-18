/**
 * @fileoverview 把 `@dt/contracts` 的采集类型钉在 platform-server 的
 * openapi.json 上。
 *
 * 做法与 `opcua-shapes.contract.spec.ts` 同源，理由也同源：手写的类型比真接口
 * 宽松时，页面对着不存在的字段取值会拿到 undefined 并**崩在渲染里**，而
 * typecheck、lint、单测全绿——编译器无从发现后端改了字段名。
 *
 * ⚠ 还额外钉两件后端与前端各存一份的**数字**：批量建点的单批上限与采样周期
 * 下限。它们漂开的表现分别是「导入永远 422」与「表单放行一个后端会拒的值」，
 * 两者都不会在任何编译期报出来。
 */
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

interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// ⚠ 用 process.cwd()（= web/）而不是 import.meta.url：happy-dom 下后者不是 file URL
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

type Keys<T> = Record<keyof T, true>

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

describe('@dt/contracts 的采集类型与 openapi.json 的字段一致', () => {
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })
})

/** 从 openapi 里取一个字段的枚举 / const 取值集合。 */
function literalsOf(schemaName: string, field: string): string[] {
  const property = schemas[schemaName]?.properties?.[field]
  const found: string[] = []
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

/** 从 openapi 里取一个字段的数值约束。 */
function constraintOf(schemaName: string, field: string, key: string): unknown {
  const property = schemas[schemaName]?.properties?.[field]
  if (typeof property !== 'object' || property === null) return undefined
  return Reflect.get(property, key)
}

describe('const 联合与后端的闭合集合一致', () => {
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
  it('协议', () => {
    // 平台先开放 s7 配置面，前端页面随下一 PR 接入并收紧回全等断言。
    expect([...COLLECT_PROTOCOLS, 's7'].sort()).toEqual(
      literalsOf('SourceCreateIn', 'protocol'),
    )
  })

  it('读取方式', () => {
    expect([...COLLECT_READ_MODES].sort()).toEqual(
      literalsOf('SourceCreateIn', 'read_mode'),
    )
  })

  it('数据类型', () => {
    expect([...COLLECT_DATA_TYPES].sort()).toEqual(
      literalsOf('PointItemIn', 'data_type'),
    )
  })
})

describe('两处前后端各存一份的数字', () => {
  it('批量建点的单批上限与后端同值', () => {
    // ⚠ 前端切批比后端大一条，表现就是「每一批都 422」，而文件本身没问题
    expect(constraintOf('PointCreateIn', 'items', 'maxItems')).toBe(
      COLLECT_POINT_BATCH_MAX,
    )
  })

  it('采样周期的下限与后端同值', () => {
    // ⚠ 前端放得比后端松，表现是表单说「可以」而保存时 422 指到一个字段
    expect(constraintOf('PointItemIn', 'sampling_interval_ms', 'minimum')).toBe(
      COLLECT_MIN_INTERVAL_MS,
    )
  })
})

describe('点位编码的前后端约束一致', () => {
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

  it('接受可见 ASCII 符号，排除冒号与控制字符', () => {
    for (let value = 0; value < 128; value += 1) {
      const code = String.fromCharCode(value)
      expect(isCollectPointCode(code)).toBe(
        value >= 33 && value <= 126 && value !== 58,
      )
    }
  })

  it.each(['', '温度点', 'pump:freq', 'pump freq', 'a'.repeat(65)])(
    '拒绝非 ASCII、空白、冒号和超长编码 %s',
    (code) => {
      expect(isCollectPointCode(code)).toBe(false)
    },
  )

  it('允许 64 个字符的点位编码', () => {
    expect(isCollectPointCode('#'.repeat(64))).toBe(true)
  })
})
