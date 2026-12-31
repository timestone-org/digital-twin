/** @fileoverview 图纸生成、自动排布与表格导入导出的异步计算入口。 */
import { arrange } from './arrange'
import type {
  ComputeRequest,
  ComputeResponse,
  ComputeResult,
} from './computeProtocol'
import { generate } from './drawing'
import { DomainError } from './graph'

/**
 * 根据请求动作执行对应的图纸或表格计算任务。
 * @param request 计算任务请求
 */
async function compute(request: ComputeRequest): Promise<ComputeResult> {
  if (request.action === 'draw')
    return { kind: 'drawing', drawing: generate(request.document) }
  if (request.action === 'arrange')
    return { kind: 'document', document: await arrange(request.document) }
  const excel = await import('./excel')
  if (request.action === 'excel-import')
    return {
      kind: 'document',
      document: await excel.importExcel(request.buffer),
    }
  return { kind: 'xlsx', buffer: await excel.exportExcel(request.document) }
}
self.onmessage = (event: MessageEvent<ComputeRequest>) => {
  void compute(event.data)
    .then((result) => {
      const response: ComputeResponse = { ok: true, result }
      self.postMessage(response)
    })
    .catch((error: unknown) => {
      const response: ComputeResponse = {
        ok: false,
        message: error instanceof Error ? error.message : '计算失败',
        issues: error instanceof DomainError ? error.issues : [],
      }
      self.postMessage(response)
    })
}
