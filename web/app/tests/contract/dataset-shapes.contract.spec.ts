/** @fileoverview 校验台账相关契约类型与取值集合同平台 OpenAPI 契约保持一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DatasetBackfillInput } from '@/api/dataset'

import type {
  DatasetAggFunc,
  DatasetBackfillJob,
  DatasetBackfillStatus,
  DatasetBatchLatest,
  DatasetBatchLatestInput,
  DatasetBatchLatestItem,
  DatasetCatalogChoice,
  DatasetCatalogFunction,
  DatasetCollectMode,
  DatasetColumn,
  DatasetColumnSource,
  DatasetColumnType,
  DatasetExternalDep,
  DatasetFormulaCatalog,
  DatasetFormulaColumn,
  DatasetFormulaDef,
  DatasetFormulaDefWithUsages,
  DatasetFormulaDeps,
  DatasetFormulaParam,
  DatasetFormulaParamKind,
  DatasetFormulaPreview,
  DatasetFormulaTable,
  DatasetFormulaUsage,
  DatasetFormulaValidation,
  DatasetLatest,
  DatasetOverride,
  DatasetOverrideBulkClear,
  DatasetOverrideWrite,
  DatasetPrevDep,
  DatasetRecomputeJob,
  DatasetRecord,
  DatasetRecordDelete,
  DatasetRecordSource,
  DatasetRecordWrite,
  DatasetSeries,
  DatasetSeriesPoint,
  DatasetTable,
  DatasetTableSummary,
  DatasetWholeDep,
  DatasetWindowDep,
} from '@dt/contracts'
import {
  DATASET_AGG_FUNCS,
  DATASET_BACKFILL_STATUSES,
  DATASET_COLLECT_MODES,
  DATASET_COLUMN_SOURCES,
  DATASET_COLUMN_TYPES,
  DATASET_FORMULA_PARAM_KINDS,
  DATASET_RECORD_SOURCES,
} from '@dt/contracts'

/** OpenAPI Schema 字段定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 平台服务 OpenAPI 契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

/** 类型键集完整性校验辅助类型。 */
type Keys<T> = Record<keyof T, true>

// 台账表摘要字段键集
const SUMMARY_KEYS = {
  id: true,
  code: true,
  name: true,
  description: true,
  collect_mode: true,
  collect_interval_ms: true,
  retention_days: true,
  last_collected_ts: true,
  is_enabled: true,
  column_count: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<DatasetTableSummary>

// 台账表详情字段键集
const TABLE_KEYS = {
  ...SUMMARY_KEYS,
  columns: true,
} satisfies Keys<DatasetTable>

// 台账列定义字段键集
const COLUMN_KEYS = {
  id: true,
  table_id: true,
  key: true,
  name: true,
  unit: true,
  decimals: true,
  data_type: true,
  source: true,
  agg: true,
  node_key: true,
  formula: true,
  formula_deps: true,
  order_index: true,
  is_required: true,
  default_value: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<DatasetColumn>

// 前置依赖字段键集
const PREV_DEP_KEYS = {
  key: true,
  steps: true,
} satisfies Keys<DatasetPrevDep>

// 窗口依赖字段键集
const WINDOW_DEP_KEYS = {
  func: true,
  key: true,
  window: true,
} satisfies Keys<DatasetWindowDep>

// 全表聚合依赖字段键集
const WHOLE_DEP_KEYS = {
  func: true,
  key: true,
} satisfies Keys<DatasetWholeDep>

// 跨表依赖字段键集
const EXTERNAL_DEP_KEYS = {
  table: true,
  key: true,
} satisfies Keys<DatasetExternalDep>

// 公式依赖集合字段键集
const DEPS_KEYS = {
  same_row: true,
  prev: true,
  window: true,
  whole: true,
  external: true,
  model: true,
  referenced_keys: true,
} satisfies Keys<DatasetFormulaDeps>

// 目录可选项字段键集
const CHOICE_KEYS = {
  value: true,
  label: true,
} satisfies Keys<DatasetCatalogChoice>

// 公式目录函数字段键集
const CATALOG_FUNCTION_KEYS = {
  name: true,
  category: true,
  signature: true,
  description: true,
  example: true,
  args: true,
  min_args: true,
  max_args: true,
} satisfies Keys<DatasetCatalogFunction>

// 公式可选列字段键集
const FORMULA_COLUMN_KEYS = {
  key: true,
  name: true,
  unit: true,
  data_type: true,
  source: true,
} satisfies Keys<DatasetFormulaColumn>

// 公式可选表字段键集
const FORMULA_TABLE_KEYS = {
  code: true,
  name: true,
} satisfies Keys<DatasetFormulaTable>

// 公式目录总览字段键集
const CATALOG_KEYS = {
  categories: true,
  functions: true,
  operators: true,
  window_units: true,
  rules: true,
  columns: true,
  tables: true,
  library: true,
} satisfies Keys<DatasetFormulaCatalog>

// 公式校验结果字段键集
const VALIDATION_KEYS = {
  is_ok: true,
  error: true,
  deps: true,
  notation: true,
  notation_text: true,
} satisfies Keys<DatasetFormulaValidation>

// 公式预览结果字段键集
const PREVIEW_KEYS = {
  is_ok: true,
  value: true,
  error: true,
  missing: true,
  should_suggest_sum: true,
  history_refs: true,
} satisfies Keys<DatasetFormulaPreview>

// 单元格修正信息字段键集
const OVERRIDE_KEYS = {
  value: true,
  by: true,
  by_name: true,
  at: true,
  reason: true,
} satisfies Keys<DatasetOverride>

// 台账记录字段键集
const RECORD_KEYS = {
  row_id: true,
  ts: true,
  locator_ts: true,
  values: true,
  overrides: true,
  samples: true,
  computed: true,
  compute_error: true,
  source: true,
  created_by_name: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<DatasetRecord>

// 台账记录写入结果字段键集
const RECORD_WRITE_KEYS = {
  record: true,
  has_stale_downstream: true,
} satisfies Keys<DatasetRecordWrite>

// 台账记录删除结果字段键集
const RECORD_DELETE_KEYS = {
  deleted_row_id: true,
  has_stale_downstream: true,
} satisfies Keys<DatasetRecordDelete>

// 修正写入结果字段键集
const OVERRIDE_WRITE_KEYS = {
  ...RECORD_WRITE_KEYS,
  cleared: true,
} satisfies Keys<DatasetOverrideWrite>

// 批量清除修正结果字段键集
const BULK_CLEAR_KEYS = {
  cleared_rows: true,
  cleared_cells: true,
  recomputed: true,
  failed: true,
  is_truncated: true,
  limit: true,
} satisfies Keys<DatasetOverrideBulkClear>

// 最新值响应字段键集
const LATEST_KEYS = {
  ts: true,
  values: true,
  computed: true,
} satisfies Keys<DatasetLatest>

// 批量最新值请求字段键集
const BATCH_LATEST_IN_KEYS = {
  codes: true,
} satisfies Keys<DatasetBatchLatestInput>

// 批量最新值单表响应字段键集
const BATCH_LATEST_ITEM_KEYS = {
  code: true,
  table_id: true,
  collect_mode: true,
  collect_interval_ms: true,
  is_enabled: true,
  ts: true,
  values: true,
  computed: true,
  column_keys: true,
  is_missing: true,
} satisfies Keys<DatasetBatchLatestItem>

// 批量最新值响应字段键集
const BATCH_LATEST_OUT_KEYS = {
  items: true,
} satisfies Keys<DatasetBatchLatest>

// 时序数据点字段键集
const SERIES_POINT_KEYS = {
  ts: true,
  value: true,
} satisfies Keys<DatasetSeriesPoint>

// 时序数据响应字段键集
const SERIES_KEYS = {
  series: true,
  is_truncated: true,
  limit: true,
} satisfies Keys<DatasetSeries>

// 库公式参数定义字段键集
const FORMULA_PARAM_KEYS = {
  name: true,
  kind: true,
  label: true,
  hint: true,
  default: true,
} satisfies Keys<DatasetFormulaParam>

// 库公式定义字段键集
const FORMULA_DEF_KEYS = {
  id: true,
  code: true,
  name: true,
  category: true,
  expression: true,
  params: true,
  description: true,
  is_builtin: true,
  is_enabled: true,
  signature: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<DatasetFormulaDef>

// 库公式引用明细字段键集
const FORMULA_USAGE_KEYS = {
  table_id: true,
  table_code: true,
  table_name: true,
  column_id: true,
  column_key: true,
  column_name: true,
  formula: true,
  is_direct: true,
} satisfies Keys<DatasetFormulaUsage>

// 含引用明细的库公式定义字段键集
const FORMULA_DEF_WITH_USAGES_KEYS = {
  ...FORMULA_DEF_KEYS,
  usages: true,
} satisfies Keys<DatasetFormulaDefWithUsages>

// 重算任务状态字段键集
const RECOMPUTE_JOB_KEYS = {
  table_id: true,
  table_code: true,
  status: true,
  since: true,
  until: true,
  recomputed: true,
  failed: true,
  is_truncated: true,
  limit: true,
  started_at: true,
  updated_at: true,
  finished_at: true,
  error: true,
  message: true,
} satisfies Keys<DatasetRecomputeJob>

// 回填任务状态字段键集
const BACKFILL_JOB_KEYS = {
  table_id: true,
  table_code: true,
  status: true,
  interval_ms: true,
  since: true,
  until: true,
  requested_since: true,
  requested_until: true,
  is_clamped: true,
  fast_path: true,
  total_buckets: true,
  done_buckets: true,
  written_rows: true,
  recomputed: true,
  recompute_failed: true,
  is_recompute_truncated: true,
  cursor: true,
  started_at: true,
  updated_at: true,
  finished_at: true,
  error: true,
  message: true,
  notes: true,
} satisfies Keys<DatasetBackfillJob>

// 契约名与前端键集映射表
const SHAPES: Record<string, Record<string, true>> = {
  TableSummaryOut: { ...SUMMARY_KEYS },
  TableOut: { ...TABLE_KEYS },
  ColumnOut: { ...COLUMN_KEYS },
  FormulaPrevDepOut: { ...PREV_DEP_KEYS },
  FormulaWindowDepOut: { ...WINDOW_DEP_KEYS },
  FormulaWholeDepOut: { ...WHOLE_DEP_KEYS },
  FormulaExternalDepOut: { ...EXTERNAL_DEP_KEYS },
  FormulaDepsOut: { ...DEPS_KEYS },
  CatalogChoiceOut: { ...CHOICE_KEYS },
  CatalogFunctionOut: { ...CATALOG_FUNCTION_KEYS },
  FormulaColumnOut: { ...FORMULA_COLUMN_KEYS },
  FormulaTableOut: { ...FORMULA_TABLE_KEYS },
  FormulaFunctionsOut: { ...CATALOG_KEYS },
  FormulaValidateOut: { ...VALIDATION_KEYS },
  FormulaPreviewOut: { ...PREVIEW_KEYS },
  OverrideOut: { ...OVERRIDE_KEYS },
  RecordOut: { ...RECORD_KEYS },
  RecordWriteOut: { ...RECORD_WRITE_KEYS },
  RecordDeleteOut: { ...RECORD_DELETE_KEYS },
  OverrideWriteOut: { ...OVERRIDE_WRITE_KEYS },
  OverrideBulkClearOut: { ...BULK_CLEAR_KEYS },
  LatestOut: { ...LATEST_KEYS },
  BatchLatestIn: { ...BATCH_LATEST_IN_KEYS },
  BatchLatestItemOut: { ...BATCH_LATEST_ITEM_KEYS },
  BatchLatestOut: { ...BATCH_LATEST_OUT_KEYS },
  DatasetSeriesPointOut: { ...SERIES_POINT_KEYS },
  SeriesOut: { ...SERIES_KEYS },
  FormulaParamSpec: { ...FORMULA_PARAM_KEYS },
  FormulaParamIn: { ...FORMULA_PARAM_KEYS },
  FormulaDefOut: { ...FORMULA_DEF_KEYS },
  FormulaUsageOut: { ...FORMULA_USAGE_KEYS },
  FormulaDefWithUsagesOut: { ...FORMULA_DEF_WITH_USAGES_KEYS },
  RecomputeJobOut: { ...RECOMPUTE_JOB_KEYS },
  BackfillJobOut: { ...BACKFILL_JOB_KEYS },
  BackfillStartIn: {
    ...({ since: true, until: true } satisfies Keys<DatasetBackfillInput>),
  },
}

/** 验证台账线形类型及取值集合与 OpenAPI 契约一致。 */
describe('台账线形与 openapi 一致', () => {
  /** 验证各契约模型的键集与前端类型一致。 */
  it.each(Object.keys(SHAPES))('%s 的键与手写类型逐字相等', (name) => {
    const schema = schemas[name]
    expect(schema).toBeDefined()
    const declared = Object.keys(schema?.properties ?? {}).sort()
    expect(Object.keys(SHAPES[name] ?? {}).sort()).toEqual(declared)
  })

  /** 验证采集模式、列来源、数据类型、聚合函数与记录来源取值集合一致。 */
  it('列的三组闭合取值与后端 CHECK 约束同集合', () => {
    const enums: Record<string, readonly string[]> = {
      DatasetCollectMode: DATASET_COLLECT_MODES,
      DatasetColumnSource: DATASET_COLUMN_SOURCES,
      DatasetColumnType: DATASET_COLUMN_TYPES,
      DatasetAggFunc: DATASET_AGG_FUNCS,
      DatasetRecordSource: DATASET_RECORD_SOURCES,
    }
    expect(Object.values(enums).map((values) => [...values].sort())).toEqual([
      ['aggregate', 'manual'],
      ['formula', 'manual', 'point'],
      ['bool', 'number', 'string'],
      ['avg', 'count', 'delta', 'first', 'last', 'max', 'min', 'sum'],
      ['collect', 'import', 'manual'],
    ])
  })

  /** 验证库公式参数类型取值集合完整。 */
  it('库公式的形参种类是两档闭合取值', () => {
    const kind: DatasetFormulaParamKind = 'value'
    expect([...DATASET_FORMULA_PARAM_KINDS].sort()).toEqual(['column', 'value'])
    expect(DATASET_FORMULA_PARAM_KINDS).toContain(kind)
  })

  /** 验证库公式定义同时包含内置标记与启用状态字段。 */
  it('停用与删除在类型上是两件事，但破坏力相同', () => {
    const def: DatasetFormulaDef = {
      id: 'f-1',
      code: '占比',
      name: '占比(%)',
      category: 'basic',
      expression: '{部分} / {整体} * 100',
      params: [
        { name: '部分', kind: 'column', label: '', hint: '', default: null },
        { name: '整体', kind: 'value', label: '', hint: '', default: 1 },
      ],
      description: null,
      is_builtin: true,
      is_enabled: false,
      signature: '@占比(部分, 整体)',
      created_at: '2026-08-24T10:00:00.000Z',
      updated_at: '2026-08-24T10:00:00.000Z',
    }
    expect([def.is_builtin, def.is_enabled]).toEqual([true, false])
  })

  /** 验证库公式引用明细可区分直接与间接引用。 */
  it('间接引用在类型上分得出来', () => {
    const usage: DatasetFormulaUsage = {
      table_id: 't-1',
      table_code: 'shift',
      table_name: '班次台账',
      column_id: 'c-1',
      column_key: '净水',
      column_name: '净水量',
      formula: '@翻倍净值({进水}, {出水})',
      is_direct: false,
    }
    expect(usage.is_direct).toBe(false)
  })

  /** 验证记录来源包含预期枚举值。 */
  it('一行的来源是三档闭合取值', () => {
    const source: DatasetRecordSource = 'collect'
    expect(DATASET_RECORD_SOURCES).toContain(source)
  })

  /** 验证记录字段结构中生效值与修正记录分离表达。 */
  it('一行的取值口径已经生效，前端不再叠一次修正', () => {
    const record: DatasetRecord = {
      row_id: 'r-1',
      ts: '2026-08-23T10:00:00.000Z',
      values: { 温度: 25 },
      overrides: {
        温度: {
          value: 25,
          by: 'u-1',
          by_name: '张三',
          at: '2026-08-23T10:05:00.000Z',
          reason: null,
        },
      },
      samples: null,
      computed: {},
      compute_error: null,
      source: 'manual',
      created_by_name: '张三',
      created_at: '2026-08-23T10:00:00.000Z',
      updated_at: '2026-08-23T10:05:00.000Z',
    }
    expect(record.values['温度']).toBe(record.overrides?.['温度']?.value)
  })

  /** 验证时序响应包含截断标志与上限字段。 */
  it('序列的截断标记与行数上限都在类型里', () => {
    const series: DatasetSeries = {
      series: { 产量: [{ ts: '2026-08-23T10:00:00.000Z', value: 1 }] },
      is_truncated: true,
      limit: 20000,
    }
    expect([series.is_truncated, series.limit]).toEqual([true, 20000])
  })

  /** 验证回填任务状态集合包含四档取值。 */
  it('回填的四档状态与后端字面量同集合', () => {
    const status: DatasetBackfillStatus = 'cancelled'
    expect([...DATASET_BACKFILL_STATUSES].sort()).toEqual([
      'cancelled',
      'done',
      'failed',
      'running',
    ])
    expect(DATASET_BACKFILL_STATUSES).toContain(status)
  })

  /** 验证回填任务对象同时包含请求区间与实际执行区间。 */
  it('回填回执同时带请求区间与实际区间', () => {
    const job: DatasetBackfillJob = {
      table_id: 't-1',
      table_code: 'shift',
      status: 'running',
      interval_ms: 3600000,
      since: '2026-08-20T00:00:00.000Z',
      until: '2026-08-23T00:00:00.000Z',
      requested_since: '2026-07-01T00:00:00.000Z',
      requested_until: '2026-08-24T00:00:00.000Z',
      is_clamped: true,
      fast_path: 'raw',
      total_buckets: 72,
      done_buckets: 0,
      written_rows: 0,
      recomputed: 0,
      recompute_failed: 0,
      is_recompute_truncated: false,
      cursor: null,
      started_at: '2026-08-24T05:30:00.000Z',
      updated_at: '2026-08-24T05:30:00.000Z',
      finished_at: null,
      error: null,
      message: '已开始回填 72 个桶',
      notes: ['起点早于点位历史的保留期（30 天）'],
    }
    expect(job.requested_since < job.since).toBe(true)
    expect([job.fast_path, job.notes.length]).toEqual(['raw', 1])
  })

  /** 验证点位来源列的枚举组合与协议无关。 */
  it('中间那档列来源是 point 而不是协议名', () => {
    const source: DatasetColumnSource = 'point'
    const mode: DatasetCollectMode = 'aggregate'
    const kind: DatasetColumnType = 'number'
    const agg: DatasetAggFunc = 'delta'
    expect([source, mode, kind, agg]).toEqual([
      'point',
      'aggregate',
      'number',
      'delta',
    ])
  })
})
