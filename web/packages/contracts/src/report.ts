/** @fileoverview 从 platform OpenAPI 生成的报告契约。 */
export interface ReportSchemas {
  ChartSeries: {
    name: string
    points: ReportSchemas['SeriesPoint'][]
    values?: (string | null)[]
  }
  CollectBucket: 'raw' | 'minute' | 'hour' | 'day' | 'month'
  CollectSourceMode: 'live' | 'archive'
  DocumentMark: {
    attrs?: Record<string, ReportSchemas['JsonValue']>
    type: string
  }
  DocumentNode: {
    attrs?: Record<string, ReportSchemas['JsonValue']>
    content?: ReportSchemas['DocumentNode'][]
    marks?: ReportSchemas['DocumentMark'][]
    text?: string | null
    type: string
  }
  ImportResultOut: {
    doc_json: ReportSchemas['DocumentNode']
    dropped: string[]
    page_json: ReportSchemas['PageSettings']
  }
  ImportStartIn: { object_key: string }
  ImportTicketIn: { size_bytes: number }
  ImportTicketOut: {
    fields: Record<string, string>
    object_key: string
    url: string
  }
  JsonValue: unknown
  LatestRenderOut: {
    render?: ReportSchemas['RenderOut'] | null
    template_code?: string | null
    template_id?: string | null
    template_name?: string | null
    watermark_text?: string | null
  }
  Margins: { bottom?: number; left?: number; right?: number; top?: number }
  MetricDef: {
    agg?: 'avg' | 'min' | 'max' | 'last' | 'first' | 'sum' | 'count' | 'delta'
    anchor?: 'period' | 'latest'
    expr?: string | null
    key?: string | null
    mode?: 'latest' | 'at_bucket' | 'window_agg' | 'expr'
    name: string
    offset?: number
    table?: string | null
    unit?: string | null
    window?: string | null
  }
  MetricValue: {
    error?: string | null
    is_stale?: boolean
    is_truncated?: boolean
    name: string
    since?: string | null
    until?: string | null
    value: string | boolean | null
    value_kind?: 'number' | 'text' | 'boolean' | 'empty'
  }
  NodeValue: {
    categories?: string[]
    columns?: string[]
    is_stale?: boolean
    is_truncated?: boolean
    kind: string
    rows?: string[][]
    series?: ReportSchemas['ChartSeries'][]
    text?: string
    title?: string
    x_axis?: 'time' | 'category' | 'field'
  }
  PageSettings: {
    font_family?: string
    font_size_pt?: number
    footer?: string
    header?: string
    height_cm?: number
    is_toc_enabled?: boolean
    margins_cm?: ReportSchemas['Margins']
    orientation?: 'portrait' | 'landscape'
    size?: 'A4' | 'A3' | 'Letter' | 'Legal' | 'custom'
    watermark?: ReportSchemas['Watermark'] | null
    width_cm?: number
  }
  PreviewIn: {
    draft?: ReportSchemas['TemplateBody'] | null
    granularity?: 'day' | 'month' | 'quarter' | 'year' | null
    period: string
  }
  PreviewOut: {
    api_results?: ReportSchemas['ReportApiResult'][]
    checked_at?: string | null
    collect_results?: ReportSchemas['ReportApiResult'][]
    is_valid: boolean
    metrics: ReportSchemas['MetricValue'][]
    nodes: Record<string, ReportSchemas['NodeValue']>
    period: string
    timezone: string
    warnings: string[]
  }
  RenderCreateIn: {
    granularity?: 'day' | 'month' | 'quarter' | 'year' | null
    period: string
    template_id: string
  }
  RenderDetailOut: {
    created_at: string
    error: string | null
    finished_at: string | null
    granularity: 'day' | 'month' | 'quarter' | 'year'
    id: string
    imported?: ReportSchemas['ImportResultOut'] | null
    kind: 'render' | 'import'
    period: string
    preview?: ReportSchemas['PreviewOut'] | null
    schedule_id: string | null
    started_at: string | null
    status: 'pending' | 'running' | 'succeeded' | 'failed'
    template_id: string | null
    timezone: string
    warnings: string[]
  }
  RenderOut: {
    created_at: string
    error: string | null
    finished_at: string | null
    granularity: 'day' | 'month' | 'quarter' | 'year'
    id: string
    kind: 'render' | 'import'
    period: string
    schedule_id: string | null
    started_at: string | null
    status: 'pending' | 'running' | 'succeeded' | 'failed'
    template_id: string | null
    timezone: string
    warnings: string[]
  }
  ReportApiAuthType: 'none' | 'bearer' | 'api_key' | 'basic' | 'custom_headers'
  ReportApiColumn: {
    data_type?: 'number' | 'text' | 'boolean'
    key: string
    name: string
    pointer: string
  }
  ReportApiConnectionCreateIn: {
    auth_header_name?: string | null
    auth_type?: ReportSchemas['ReportApiAuthType']
    base_url: string
    code: string
    credential?: string | null
    description?: string | null
    headers?: Record<string, string>
    is_enabled?: boolean
    name: string
    username?: string | null
  }
  ReportApiConnectionItemOut: {
    auth_header_name?: string | null
    auth_type?: ReportSchemas['ReportApiAuthType']
    base_url?: string | null
    code: string
    created_at?: string | null
    description?: string | null
    has_credential?: boolean
    headers?: Record<string, string>
    id?: string | null
    is_enabled?: boolean
    name: string
    origin?: ReportSchemas['ReportApiConnectionOrigin']
    row_version?: number
    updated_at?: string | null
    username?: string | null
  }
  ReportApiConnectionOrigin: 'database' | 'env' | 'bdm'
  ReportApiConnectionOut: { code: string; name: string }
  ReportApiConnectionUpdateIn: {
    auth_header_name?: string | null
    auth_type?: ReportSchemas['ReportApiAuthType'] | null
    base_url?: string | null
    credential?: string | null
    description?: string | null
    expected_version: number
    headers?: Record<string, string> | null
    is_enabled?: boolean | null
    name?: string | null
    should_clear_credential?: boolean
    username?: string | null
  }
  ReportApiProbeColumnOut: {
    data_type: 'number' | 'text' | 'boolean'
    key: string
    name: string
    pointer: string
    sample?: string
  }
  ReportApiProbeIn: {
    body?: Record<string, ReportSchemas['JsonValue']> | null
    connection: string
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    method?: 'GET' | 'POST'
    offset?: number
    path: string
    period: string
    query?: Record<string, string>
    row_shape?: 'auto' | 'single'
    rows_pointer?: string
  }
  ReportApiProbeOut: {
    detected_row_shape: 'auto' | 'single'
    detected_rows_pointer: string
    duration_ms: number
    http_status: number
    row_count: number
    sample_json_preview?: string
    sample_rows?: Record<string, string>[]
    suggested_columns?: ReportSchemas['ReportApiProbeColumnOut'][]
    suggested_time_pointer?: string | null
  }
  ReportApiResult: {
    columns: string[]
    error?: string | null
    name: string
    row_count: number
    rows: string[][]
    source_code: string
  }
  ReportApiSource: {
    allow_missing_fields?: boolean
    body?: Record<string, ReportSchemas['JsonValue']> | null
    code: string
    columns: ReportSchemas['ReportApiColumn'][]
    connection: string
    method?: 'GET' | 'POST'
    name: string
    offset?: number
    path: string
    query?: Record<string, string>
    row_shape?: 'auto' | 'single'
    rows_pointer?: string
    time_pointer?: string | null
    time_window_mode?: ReportSchemas['TimeWindowMode']
  }
  ReportAssetUploadOut: {
    asset_key: string
    content_type: string
    height_px: number
    size_bytes: number
    url: string
    width_px: number
  }
  ReportCollectPoint: {
    key: string
    name: string
    node_key: string
    unit?: string | null
  }
  ReportCollectSource: {
    agg?: 'avg' | 'min' | 'max' | 'last' | 'first' | 'sum' | 'count' | 'delta'
    bucket?: ReportSchemas['CollectBucket']
    code: string
    mode?: ReportSchemas['CollectSourceMode']
    name: string
    offset?: number
    points: ReportSchemas['ReportCollectPoint'][]
    window?: string | null
  }
  ReportRuntimeOut: {
    api_connections?: ReportSchemas['ReportApiConnectionOut'][]
    is_schedule_enabled: boolean
    timezone: string
  }
  ReportTemplateCreateIn: {
    api_sources?: ReportSchemas['ReportApiSource'][]
    code: string
    collect_sources?: ReportSchemas['ReportCollectSource'][]
    description?: string | null
    doc_json?: ReportSchemas['DocumentNode']
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    is_enabled?: boolean
    metrics?: ReportSchemas['MetricDef'][]
    name: string
    page_json?: ReportSchemas['PageSettings']
  }
  ReportTemplateOut: {
    api_sources?: ReportSchemas['ReportApiSource'][]
    code: string
    collect_sources?: ReportSchemas['ReportCollectSource'][]
    created_at: string
    description: string | null
    doc_json: ReportSchemas['DocumentNode']
    granularity: 'day' | 'month' | 'quarter' | 'year'
    id: string
    is_enabled: boolean
    metrics: ReportSchemas['MetricDef'][]
    name: string
    page_json: ReportSchemas['PageSettings']
    row_version: number
    updated_at: string
  }
  ReportTemplateSummaryOut: {
    code: string
    created_at: string
    description: string | null
    granularity: 'day' | 'month' | 'quarter' | 'year'
    id: string
    is_enabled: boolean
    name: string
    row_version: number
    updated_at: string
  }
  ScheduleCreateIn: {
    delay_hours?: number
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    is_enabled?: boolean
    name: string
    template_id: string
  }
  ScheduleOut: {
    created_at: string
    delay_hours: number
    granularity: 'day' | 'month' | 'quarter' | 'year'
    id: string
    is_enabled: boolean
    last_run_period: string | null
    name: string
    row_version: number
    template_id: string
    updated_at: string
  }
  ScheduleUpdateIn: {
    delay_hours?: number
    expected_version: number
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    is_enabled?: boolean
    name: string
  }
  SeriesPoint: { ts: string; value: string | null }
  TemplateBody: {
    api_sources?: ReportSchemas['ReportApiSource'][]
    collect_sources?: ReportSchemas['ReportCollectSource'][]
    description?: string | null
    doc_json?: ReportSchemas['DocumentNode']
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    is_enabled?: boolean
    metrics?: ReportSchemas['MetricDef'][]
    name: string
    page_json?: ReportSchemas['PageSettings']
  }
  TemplateIssue: {
    is_blocking?: boolean
    message: string
    scope: string
    where: string
  }
  TemplateUpdateIn: {
    api_sources?: ReportSchemas['ReportApiSource'][]
    collect_sources?: ReportSchemas['ReportCollectSource'][]
    description?: string | null
    doc_json?: ReportSchemas['DocumentNode']
    expected_version: number
    granularity?: 'day' | 'month' | 'quarter' | 'year'
    is_enabled?: boolean
    metrics?: ReportSchemas['MetricDef'][]
    name: string
    page_json?: ReportSchemas['PageSettings']
  }
  TimeWindowMode: 'strict' | 'filter' | 'ignore'
  ValidationOut: { is_valid: boolean; issues: ReportSchemas['TemplateIssue'][] }
  Watermark: { font_size_pt?: number; rotation?: number; text?: string }
}
export type ReportTemplate = ReportSchemas['ReportTemplateOut']
export type ReportTemplateSummary = ReportSchemas['ReportTemplateSummaryOut']
export type ReportTemplateCreate = ReportSchemas['ReportTemplateCreateIn']
export type ReportTemplateUpdate = ReportSchemas['TemplateUpdateIn']
export type ReportBody = ReportSchemas['TemplateBody']
export type ReportDocument = ReportSchemas['DocumentNode']
export type ReportMetric = ReportSchemas['MetricDef']
export type ReportPage = ReportSchemas['PageSettings']
export type ReportPreview = ReportSchemas['PreviewOut']
export type ReportRender = ReportSchemas['RenderOut']
export type ReportRenderDetail = ReportSchemas['RenderDetailOut']
export type ReportSchedule = ReportSchemas['ScheduleOut']
export type ReportScheduleCreate = ReportSchemas['ScheduleCreateIn']
export type ReportScheduleUpdate = ReportSchemas['ScheduleUpdateIn']
export type ReportApiConnectionItem =
  ReportSchemas['ReportApiConnectionItemOut']
export type ReportApiConnectionCreate =
  ReportSchemas['ReportApiConnectionCreateIn']
export type ReportApiConnectionUpdate =
  ReportSchemas['ReportApiConnectionUpdateIn']
export type ReportApiProbe = ReportSchemas['ReportApiProbeOut']
export type ReportLatestRender = ReportSchemas['LatestRenderOut']
export type ReportAssetUpload = ReportSchemas['ReportAssetUploadOut']
