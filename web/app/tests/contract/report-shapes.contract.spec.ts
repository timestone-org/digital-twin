/** @fileoverview 报告前端类型与真实 OpenAPI 的逐字段契约。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ReportSchemas } from '@dt/contracts'

const spec = JSON.parse(
  readFileSync(
    join(
      process.cwd(),
      '..',
      'server',
      'services',
      'platform-server',
      'openapi.json',
    ),
    'utf8',
  ),
) as {
  components: {
    schemas: Record<
      string,
      { properties?: Record<string, unknown>; enum?: string[] }
    >
  }
}

const shapes = {
  ChartSeries: { name: true, points: true, values: true } satisfies Record<
    keyof ReportSchemas['ChartSeries'],
    true
  >,
  DocumentMark: { attrs: true, type: true } satisfies Record<
    keyof ReportSchemas['DocumentMark'],
    true
  >,
  DocumentNode: {
    attrs: true,
    content: true,
    marks: true,
    text: true,
    type: true,
  } satisfies Record<keyof ReportSchemas['DocumentNode'], true>,
  ImportResultOut: {
    doc_json: true,
    dropped: true,
    page_json: true,
  } satisfies Record<keyof ReportSchemas['ImportResultOut'], true>,
  ImportTicketOut: {
    fields: true,
    object_key: true,
    url: true,
  } satisfies Record<keyof ReportSchemas['ImportTicketOut'], true>,
  JsonValue: {} satisfies Record<keyof ReportSchemas['JsonValue'], true>,
  LatestRenderOut: {
    render: true,
    template_code: true,
    template_id: true,
    template_name: true,
    watermark_text: true,
  } satisfies Record<keyof ReportSchemas['LatestRenderOut'], true>,
  Margins: {
    bottom: true,
    left: true,
    right: true,
    top: true,
  } satisfies Record<keyof ReportSchemas['Margins'], true>,
  MetricDef: {
    agg: true,
    anchor: true,
    expr: true,
    key: true,
    mode: true,
    name: true,
    offset: true,
    table: true,
    unit: true,
    window: true,
  } satisfies Record<keyof ReportSchemas['MetricDef'], true>,
  MetricValue: {
    value_kind: true,
    error: true,
    is_truncated: true,
    is_stale: true,
    name: true,
    since: true,
    until: true,
    value: true,
  } satisfies Record<keyof ReportSchemas['MetricValue'], true>,
  NodeValue: {
    categories: true,
    columns: true,
    is_truncated: true,
    is_stale: true,
    kind: true,
    rows: true,
    series: true,
    text: true,
    title: true,
    x_axis: true,
  } satisfies Record<keyof ReportSchemas['NodeValue'], true>,
  PageSettings: {
    font_family: true,
    font_size_pt: true,
    footer: true,
    header: true,
    height_cm: true,
    margins_cm: true,
    orientation: true,
    is_toc_enabled: true,
    size: true,
    watermark: true,
    width_cm: true,
  } satisfies Record<keyof ReportSchemas['PageSettings'], true>,
  PreviewOut: {
    api_results: true,
    checked_at: true,
    collect_results: true,
    is_valid: true,
    metrics: true,
    nodes: true,
    period: true,
    timezone: true,
    warnings: true,
  } satisfies Record<keyof ReportSchemas['PreviewOut'], true>,
  RenderDetailOut: {
    created_at: true,
    error: true,
    finished_at: true,
    granularity: true,
    id: true,
    imported: true,
    kind: true,
    period: true,
    preview: true,
    schedule_id: true,
    started_at: true,
    status: true,
    template_id: true,
    timezone: true,
    warnings: true,
  } satisfies Record<keyof ReportSchemas['RenderDetailOut'], true>,
  RenderOut: {
    created_at: true,
    error: true,
    finished_at: true,
    granularity: true,
    id: true,
    kind: true,
    period: true,
    schedule_id: true,
    started_at: true,
    status: true,
    template_id: true,
    timezone: true,
    warnings: true,
  } satisfies Record<keyof ReportSchemas['RenderOut'], true>,
  ReportApiColumn: {
    key: true,
    name: true,
    pointer: true,
    data_type: true,
  } satisfies Record<keyof ReportSchemas['ReportApiColumn'], true>,
  ReportApiConnectionItemOut: {
    auth_header_name: true,
    auth_type: true,
    base_url: true,
    code: true,
    created_at: true,
    description: true,
    has_credential: true,
    headers: true,
    id: true,
    is_enabled: true,
    name: true,
    origin: true,
    row_version: true,
    updated_at: true,
    username: true,
  } satisfies Record<keyof ReportSchemas['ReportApiConnectionItemOut'], true>,
  ReportApiConnectionOut: {
    code: true,
    name: true,
  } satisfies Record<keyof ReportSchemas['ReportApiConnectionOut'], true>,
  ReportApiProbeColumnOut: {
    data_type: true,
    key: true,
    name: true,
    pointer: true,
    sample: true,
  } satisfies Record<keyof ReportSchemas['ReportApiProbeColumnOut'], true>,
  ReportApiProbeOut: {
    detected_row_shape: true,
    detected_rows_pointer: true,
    duration_ms: true,
    http_status: true,
    row_count: true,
    sample_json_preview: true,
    sample_rows: true,
    suggested_columns: true,
    suggested_time_pointer: true,
  } satisfies Record<keyof ReportSchemas['ReportApiProbeOut'], true>,
  ReportApiResult: {
    source_code: true,
    name: true,
    row_count: true,
    columns: true,
    rows: true,
    error: true,
  } satisfies Record<keyof ReportSchemas['ReportApiResult'], true>,
  ReportApiSource: {
    allow_missing_fields: true,
    code: true,
    name: true,
    connection: true,
    path: true,
    method: true,
    query: true,
    body: true,
    rows_pointer: true,
    row_shape: true,
    time_pointer: true,
    time_window_mode: true,
    columns: true,
    offset: true,
  } satisfies Record<keyof ReportSchemas['ReportApiSource'], true>,
  ReportAssetUploadOut: {
    asset_key: true,
    content_type: true,
    height_px: true,
    size_bytes: true,
    url: true,
    width_px: true,
  } satisfies Record<keyof ReportSchemas['ReportAssetUploadOut'], true>,
  ReportCollectPoint: {
    key: true,
    name: true,
    node_key: true,
    unit: true,
  } satisfies Record<keyof ReportSchemas['ReportCollectPoint'], true>,
  ReportCollectSource: {
    agg: true,
    bucket: true,
    code: true,
    mode: true,
    name: true,
    offset: true,
    points: true,
    window: true,
  } satisfies Record<keyof ReportSchemas['ReportCollectSource'], true>,
  ReportRuntimeOut: {
    api_connections: true,
    is_schedule_enabled: true,
    timezone: true,
  } satisfies Record<keyof ReportSchemas['ReportRuntimeOut'], true>,
  ReportTemplateOut: {
    api_sources: true,
    code: true,
    collect_sources: true,
    created_at: true,
    description: true,
    doc_json: true,
    granularity: true,
    id: true,
    is_enabled: true,
    metrics: true,
    name: true,
    page_json: true,
    row_version: true,
    updated_at: true,
  } satisfies Record<keyof ReportSchemas['ReportTemplateOut'], true>,
  ReportTemplateSummaryOut: {
    code: true,
    created_at: true,
    description: true,
    granularity: true,
    id: true,
    is_enabled: true,
    name: true,
    row_version: true,
    updated_at: true,
  } satisfies Record<keyof ReportSchemas['ReportTemplateSummaryOut'], true>,
  ScheduleOut: {
    created_at: true,
    delay_hours: true,
    granularity: true,
    id: true,
    is_enabled: true,
    last_run_period: true,
    name: true,
    row_version: true,
    template_id: true,
    updated_at: true,
  } satisfies Record<keyof ReportSchemas['ScheduleOut'], true>,
  SeriesPoint: { ts: true, value: true } satisfies Record<
    keyof ReportSchemas['SeriesPoint'],
    true
  >,
  TemplateIssue: {
    is_blocking: true,
    message: true,
    scope: true,
    where: true,
  } satisfies Record<keyof ReportSchemas['TemplateIssue'], true>,
  ValidationOut: { is_valid: true, issues: true } satisfies Record<
    keyof ReportSchemas['ValidationOut'],
    true
  >,
  Watermark: {
    font_size_pt: true,
    rotation: true,
    text: true,
  } satisfies Record<keyof ReportSchemas['Watermark'], true>,
}

const enums = {
  CollectBucket: [
    'raw',
    'minute',
    'hour',
    'day',
    'month',
  ] satisfies ReportSchemas['CollectBucket'][],
  CollectSourceMode: [
    'live',
    'archive',
  ] satisfies ReportSchemas['CollectSourceMode'][],
  ReportApiAuthType: [
    'none',
    'bearer',
    'api_key',
    'basic',
    'custom_headers',
  ] satisfies ReportSchemas['ReportApiAuthType'][],
  ReportApiConnectionOrigin: [
    'database',
    'env',
    'bdm',
  ] satisfies ReportSchemas['ReportApiConnectionOrigin'][],
  TimeWindowMode: [
    'strict',
    'filter',
    'ignore',
  ] satisfies ReportSchemas['TimeWindowMode'][],
}

/** 校验报告前端类型与枚举均与规范一致。 */
describe('报告线形', () => {
  /** 校验各报告模型的字段集合与规范一致。 */
  it.each(Object.entries(shapes))('%s 字段一致', (name, fields) => {
    expect(spec.components.schemas[name]).toBeDefined()
    expect(Object.keys(fields).sort()).toEqual(
      Object.keys(spec.components.schemas[name]?.properties ?? {}).sort(),
    )
  })

  /** 校验各报告枚举取值与规范一致。 */
  it.each(Object.entries(enums))('%s 枚举一致', (name, values) => {
    expect(spec.components.schemas[name]).toBeDefined()
    expect([...values].sort()).toEqual(
      [...(spec.components.schemas[name]?.enum ?? [])].sort(),
    )
  })
})
