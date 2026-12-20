/** @fileoverview 流水线迁移的预检、独立导入与已保存图导出。 */
import type {
  ModelingImportInspection,
  ModelingPipeline,
  ModelingPipelineImportInput,
  ModelingTransferDocument,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { MODELING_CANVAS_HEADERS } from './modelingCanvasProtocol'
import { requestData } from './client'

/**
 * 预检待导入流水线文档的兼容性与校验结果。
 * @param document 待导入的迁移文档内容
 * @param signal 请求中止信号
 */
export async function inspectPipelineImport(
  document: unknown,
  signal?: AbortSignal,
): Promise<ModelingImportInspection> {
  return await requestData<ModelingImportInspection>(
    '/modeling-pipelines:inspect-import',
    {
      baseUrl: PLATFORM_BASE_URL,
      headers: MODELING_CANVAS_HEADERS,
      method: 'POST',
      body: document,
      ...(signal ? { signal } : {}),
    },
  )
}

/**
 * 导入迁移文档并创建独立流水线。
 * @param input 导入请求参数
 * @param idempotencyKey 请求幂等键
 * @param signal 请求中止信号
 */
export async function importPipeline(
  input: ModelingPipelineImportInput,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>('/modeling-pipelines:import', {
    baseUrl: PLATFORM_BASE_URL,
    method: 'POST',
    body: input,
    headers: { ...MODELING_CANVAS_HEADERS, 'Idempotency-Key': idempotencyKey },
    ...(signal ? { signal } : {}),
  })
}

/**
 * 导出指定流水线已保存的迁移文档。
 * @param pipelineId 流水线标识
 * @param signal 请求中止信号
 */
export async function exportPipeline(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<ModelingTransferDocument> {
  return await requestData<ModelingTransferDocument>(
    `/modeling-pipelines/${encodeURIComponent(pipelineId)}:export`,
    {
      baseUrl: PLATFORM_BASE_URL,
      headers: MODELING_CANVAS_HEADERS,
      method: 'POST',
      ...(signal ? { signal } : {}),
    },
  )
}
