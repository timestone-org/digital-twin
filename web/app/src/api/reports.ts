/** @fileoverview 报告模块 API，全部走平台前缀。 */
import type {
  CursorPage,
  Page,
  ReportApiConnectionCreate,
  ReportApiConnectionItem,
  ReportApiConnectionUpdate,
  ReportApiProbe,
  ReportAssetUpload,
  ReportBody,
  ReportLatestRender,
  ReportPreview,
  ReportRender,
  ReportRenderDetail,
  ReportSchedule,
  ReportScheduleCreate,
  ReportScheduleUpdate,
  ReportSchemas,
  ReportTemplate,
  ReportTemplateCreate,
  ReportTemplateSummary,
  ReportTemplateUpdate,
} from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'
import {
  request,
  requestBytes,
  requestData,
  type RequestOptions,
} from './client'
import { newIdempotencyKey } from './idempotency'
import { postUploadForm } from './upload'

function options(extra: RequestOptions = {}): RequestOptions {
  return { baseUrl: PLATFORM_BASE_URL, ...extra }
}

function write(
  body: unknown,
  method: 'POST' | 'PUT' | 'PATCH' = 'POST',
): RequestOptions {
  return options({
    method,
    body,
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  })
}

export const listReports = (
  page = 1,
  size = 20,
  q?: string,
  signal?: AbortSignal,
) =>
  requestData<Page<ReportTemplateSummary>>(
    '/report-templates',
    options({ query: { page, size, q }, signal }),
  )

export const getReport = (id: string, signal?: AbortSignal) =>
  requestData<ReportTemplate>(`/report-templates/${id}`, options({ signal }))

export const createReport = (body: ReportTemplateCreate) =>
  requestData<ReportTemplate>('/report-templates', write(body))

export const saveReport = (id: string, body: ReportTemplateUpdate) =>
  requestData<ReportTemplate>(`/report-templates/${id}`, write(body, 'PUT'))

export const validateReport = (body: ReportBody) =>
  requestData<ReportSchemas['ValidationOut']>(
    '/report-templates:validate',
    write(body),
  )

export const deleteReport = (id: string) =>
  request(`/report-templates/${id}`, options({ method: 'DELETE' }))

export const previewReport = (
  id: string,
  period: string,
  draft: ReportBody,
  signal?: AbortSignal,
) =>
  requestData<ReportPreview>(`/report-templates/${id}:preview`, {
    ...write({ period, draft }),
    signal,
  })

export const generateReport = (id: string, period: string) =>
  requestData<ReportRender>(
    '/report-renders',
    write({ template_id: id, period }),
  )

export const listReportRenders = (
  after?: string,
  templateId?: string,
  signal?: AbortSignal,
  limit = 20,
) =>
  requestData<CursorPage<ReportRender>>(
    '/report-renders',
    options({ query: { after, limit, template_id: templateId }, signal }),
  )

export const getLatestReportRender = (
  params: {
    templateCode?: string | undefined
    templateId?: string | undefined
    orderBy?: 'period' | 'created_at' | undefined
  } = {},
  signal?: AbortSignal,
) =>
  requestData<ReportLatestRender>(
    '/report-renders/latest',
    options({
      query: {
        template_code: params.templateCode || undefined,
        template_id: params.templateId || undefined,
        order_by: params.orderBy ?? 'period',
      },
      signal,
    }),
  )

export const getReportRender = (id: string, signal?: AbortSignal) =>
  requestData<ReportRenderDetail>(
    `/report-renders/${encodeURIComponent(id)}`,
    options({ signal }),
  )

/** 在线只读预览 Word 原件（仅需 report:view，不写下载审计）。 */
export const previewReportFile = (id: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-renders/${encodeURIComponent(id)}/preview-file`,
    options({ signal }),
  )

/** 正式下载 Word 原件（需 report:render，写入下载审计）。 */
export const downloadReport = (id: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-renders/${encodeURIComponent(id)}/files`,
    options({ signal }),
  )

export const listReportSchedules = (
  page = 1,
  size = 20,
  signal?: AbortSignal,
) =>
  requestData<Page<ReportSchedule>>(
    '/report-schedules',
    options({ query: { page, size }, signal }),
  )

export const createReportSchedule = (body: ReportScheduleCreate) =>
  requestData<ReportSchedule>('/report-schedules', write(body))

export const saveReportSchedule = (id: string, body: ReportScheduleUpdate) =>
  requestData<ReportSchedule>(`/report-schedules/${id}`, write(body, 'PUT'))

export const deleteReportSchedule = (id: string) =>
  request(`/report-schedules/${id}`, options({ method: 'DELETE' }))

export const reportRuntime = (signal?: AbortSignal) =>
  requestData<ReportSchemas['ReportRuntimeOut']>(
    '/report-renders/runtime/settings',
    options({ signal }),
  )

export async function reportApiConnections(signal?: AbortSignal) {
  return (await reportRuntime(signal)).api_connections ?? []
}

export const listReportApiConnections = (signal?: AbortSignal) =>
  requestData<ReportApiConnectionItem[]>(
    '/report-api-connections',
    options({ signal }),
  )

export const createReportApiConnection = (body: ReportApiConnectionCreate) =>
  requestData<ReportApiConnectionItem>('/report-api-connections', write(body))

export const updateReportApiConnection = (
  id: string,
  body: ReportApiConnectionUpdate,
) =>
  requestData<ReportApiConnectionItem>(
    `/report-api-connections/${encodeURIComponent(id)}`,
    write(body, 'PATCH'),
  )

export const deleteReportApiConnection = (id: string) =>
  request(
    `/report-api-connections/${encodeURIComponent(id)}`,
    options({ method: 'DELETE' }),
  )

export const probeReportApiSource = (
  body: ReportSchemas['ReportApiProbeIn'],
  signal?: AbortSignal,
) =>
  requestData<ReportApiProbe>('/report-api-sources:probe', {
    ...write(body),
    signal,
  })

/** 上传编辑器内嵌图片（原始二进制直传，校验 MIME 与尺寸上限）。 */
export const uploadReportAsset = (file: File, signal?: AbortSignal) =>
  requestData<ReportAssetUpload>(
    '/report-assets:upload',
    options({
      method: 'POST',
      body: file,
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'Idempotency-Key': newIdempotencyKey(),
      },
      signal,
    }),
  )

/** 鉴权拉取报告内嵌图片字节（用于编辑器内 Blob 展示）。 */
export const downloadReportAsset = (assetKey: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-assets/${encodeURIComponent(assetKey)}`,
    options({ signal }),
  )

/** 将原件直传对象存储，再提交异步导入。 */
export async function importReport(
  file: File,
  signal?: AbortSignal,
): Promise<ReportRender> {
  const ticket = await requestData<ReportSchemas['ImportTicketOut']>(
    '/report-templates:upload-ticket',
    write({ size_bytes: file.size }),
  )
  await postUploadForm(ticket.url, ticket.fields, file, { signal })
  return await requestData<ReportRender>(
    '/report-templates:import',
    write({ object_key: ticket.object_key }),
  )
}

/** 分页取齐规则选择器的模板目录，避免只能选第一页。 */
export async function listReportChoices(
  signal?: AbortSignal,
): Promise<ReportTemplateSummary[]> {
  const items: ReportTemplateSummary[] = []
  for (let page = 1; page <= 50; page += 1) {
    const found = await listReports(page, 200, undefined, signal)
    items.push(...found.items)
    if (items.length >= found.total || found.items.length === 0) return items
  }
  throw new Error('报告模板目录超过加载上限')
}
