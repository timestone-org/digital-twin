/** @fileoverview 报告模板、渲染记录、定时任务、外部接口连接与资源素材接口封装。 */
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

/**
 * 构造带有平台服务基础地址的请求选项。
 * @param extra 额外请求选项
 */
function options(extra: RequestOptions = {}): RequestOptions {
  return { baseUrl: PLATFORM_BASE_URL, ...extra }
}

/**
 * 构造带幂等键的写操作请求选项。
 * @param body 请求体载荷
 * @param method HTTP 请求方法
 */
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

/**
 * 分页查询报告模板列表。
 * @param page 页码
 * @param size 每页条数
 * @param q 搜索关键词
 * @param signal 请求取消信号
 */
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

/**
 * 查询单个报告模板详情。
 * @param id 报告模板标识
 * @param signal 请求取消信号
 */
export const getReport = (id: string, signal?: AbortSignal) =>
  requestData<ReportTemplate>(`/report-templates/${id}`, options({ signal }))

/**
 * 创建新的报告模板。
 * @param body 报告模板创建参数
 */
export const createReport = (body: ReportTemplateCreate) =>
  requestData<ReportTemplate>('/report-templates', write(body))

/**
 * 保存报告模板修改。
 * @param id 报告模板标识
 * @param body 报告模板更新参数
 */
export const saveReport = (id: string, body: ReportTemplateUpdate) =>
  requestData<ReportTemplate>(`/report-templates/${id}`, write(body, 'PUT'))

/**
 * 校验报告模板正文结构与配置合法性。
 * @param body 报告模板正文
 */
export const validateReport = (body: ReportBody) =>
  requestData<ReportSchemas['ValidationOut']>(
    '/report-templates:validate',
    write(body),
  )

/**
 * 删除指定报告模板。
 * @param id 报告模板标识
 */
export const deleteReport = (id: string) =>
  request(`/report-templates/${id}`, options({ method: 'DELETE' }))

/**
 * 使用指定账期和草稿内容预览报告渲染结果。
 * @param id 报告模板标识
 * @param period 报告账期
 * @param draft 报告模板草稿正文
 * @param signal 请求取消信号
 */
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

/**
 * 按模板与账期触发报告生成任务。
 * @param id 报告模板标识
 * @param period 报告账期
 */
export const generateReport = (id: string, period: string) =>
  requestData<ReportRender>(
    '/report-renders',
    write({ template_id: id, period }),
  )

/**
 * 游标分页查询报告渲染记录列表。
 * @param after 分页游标
 * @param templateId 可选报告模板标识筛选
 * @param signal 请求取消信号
 * @param limit 单页条数上限
 */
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

/**
 * 查询指定模板或编码的最新一条报告渲染结果。
 * @param params 模板筛选条件与排序口径
 * @param signal 请求取消信号
 */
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

/**
 * 查询单条报告渲染记录详情。
 * @param id 渲染记录标识
 * @param signal 请求取消信号
 */
export const getReportRender = (id: string, signal?: AbortSignal) =>
  requestData<ReportRenderDetail>(
    `/report-renders/${encodeURIComponent(id)}`,
    options({ signal }),
  )

/**
 * 只读拉取报告 Word 原件用于在线预览。
 * @param id 渲染记录标识
 * @param signal 请求取消信号
 */
export const previewReportFile = (id: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-renders/${encodeURIComponent(id)}/preview-file`,
    options({ signal }),
  )

/**
 * 正式下载报告 Word 原件并记录下载审计。
 * @param id 渲染记录标识
 * @param signal 请求取消信号
 */
export const downloadReport = (id: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-renders/${encodeURIComponent(id)}/files`,
    options({ signal }),
  )

/**
 * 分页查询报告定时生成任务列表。
 * @param page 页码
 * @param size 每页条数
 * @param signal 请求取消信号
 */
export const listReportSchedules = (
  page = 1,
  size = 20,
  signal?: AbortSignal,
) =>
  requestData<Page<ReportSchedule>>(
    '/report-schedules',
    options({ query: { page, size }, signal }),
  )

/**
 * 创建报告定时生成任务。
 * @param body 定时任务创建参数
 */
export const createReportSchedule = (body: ReportScheduleCreate) =>
  requestData<ReportSchedule>('/report-schedules', write(body))

/**
 * 更新指定报告定时生成任务。
 * @param id 定时任务标识
 * @param body 定时任务更新参数
 */
export const saveReportSchedule = (id: string, body: ReportScheduleUpdate) =>
  requestData<ReportSchedule>(`/report-schedules/${id}`, write(body, 'PUT'))

/**
 * 删除指定报告定时生成任务。
 * @param id 定时任务标识
 */
export const deleteReportSchedule = (id: string) =>
  request(`/report-schedules/${id}`, options({ method: 'DELETE' }))

/**
 * 获取报告渲染运行时配置信息。
 * @param signal 请求取消信号
 */
export const reportRuntime = (signal?: AbortSignal) =>
  requestData<ReportSchemas['ReportRuntimeOut']>(
    '/report-renders/runtime/settings',
    options({ signal }),
  )

/**
 * 获取报告运行时中已配置的外部接口连接清单。
 * @param signal 请求取消信号
 */
export async function reportApiConnections(signal?: AbortSignal) {
  return (await reportRuntime(signal)).api_connections ?? []
}

/**
 * 查询报告外部接口连接列表。
 * @param signal 请求取消信号
 */
export const listReportApiConnections = (signal?: AbortSignal) =>
  requestData<ReportApiConnectionItem[]>(
    '/report-api-connections',
    options({ signal }),
  )

/**
 * 创建报告外部接口连接。
 * @param body 接口连接创建参数
 */
export const createReportApiConnection = (body: ReportApiConnectionCreate) =>
  requestData<ReportApiConnectionItem>('/report-api-connections', write(body))

/**
 * 更新指定报告外部接口连接。
 * @param id 接口连接标识
 * @param body 接口连接更新参数
 */
export const updateReportApiConnection = (
  id: string,
  body: ReportApiConnectionUpdate,
) =>
  requestData<ReportApiConnectionItem>(
    `/report-api-connections/${encodeURIComponent(id)}`,
    write(body, 'PATCH'),
  )

/**
 * 删除指定报告外部接口连接。
 * @param id 接口连接标识
 */
export const deleteReportApiConnection = (id: string) =>
  request(
    `/report-api-connections/${encodeURIComponent(id)}`,
    options({ method: 'DELETE' }),
  )

/**
 * 探测指定报告外部 API 数据源的连通性与返回结构。
 * @param body 探测请求参数
 * @param signal 请求取消信号
 */
export const probeReportApiSource = (
  body: ReportSchemas['ReportApiProbeIn'],
  signal?: AbortSignal,
) =>
  requestData<ReportApiProbe>('/report-api-sources:probe', {
    ...write(body),
    signal,
  })

/**
 * 上传报告编辑器内嵌图片资源。
 * @param file 待上传的图片文件
 * @param signal 请求取消信号
 */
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

/**
 * 鉴权下载报告内嵌图片资源的二进制内容。
 * @param assetKey 图片资源标识
 * @param signal 请求取消信号
 */
export const downloadReportAsset = (assetKey: string, signal?: AbortSignal) =>
  requestBytes(
    `/report-assets/${encodeURIComponent(assetKey)}`,
    options({ signal }),
  )

/**
 * 将报告原件上传至对象存储并提交异步导入任务。
 * @param file 待导入的报告文件
 * @param signal 请求取消信号
 */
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

/**
 * 分页拉取供选择器使用的全部报告模板摘要。
 * @param signal 请求取消信号
 */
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
