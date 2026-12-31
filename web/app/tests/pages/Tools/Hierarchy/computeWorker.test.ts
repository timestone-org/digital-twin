/**
 * @fileoverview 层级图计算 Worker 协议契约：draw/arrange/excel 四类动作及错误回传。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import type {
  ComputeRequest,
  ComputeResponse,
} from '@/pages/Tools/Hierarchy/scripts/computeProtocol'
import { SAMPLE } from '@/pages/Tools/Hierarchy/scripts/sample'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

/** 启动层级图计算 Worker 测试环境并返回消息收发工具。 */
async function bootWorker(): Promise<{
  posted: ComputeResponse[]
  send: (req: ComputeRequest) => Promise<ComputeResponse>
}> {
  const posted: ComputeResponse[] = []
  let resolver: ((response: ComputeResponse) => void) | null = null
  vi.spyOn(self, 'postMessage').mockImplementation((message: unknown) => {
    const response = message as ComputeResponse
    posted.push(response)
    resolver?.(response)
    resolver = null
  })
  await import('@/pages/Tools/Hierarchy/scripts/computeWorker')
  return {
    posted,
    send: (req) =>
      new Promise<ComputeResponse>((resolve) => {
        resolver = resolve
        self.onmessage?.(new MessageEvent('message', { data: req }))
      }),
  }
}

/** 层级图计算 Worker 协议契约测试。 */
describe('computeWorker', () => {
  /** 验证 draw、arrange、excel-export 与 excel-import 均返回对应结果。 */
  it('执行 draw、arrange、excel-export 与 excel-import 并返回对应结果', async () => {
    const worker = await bootWorker()
    const doc = structuredClone(SAMPLE)

    const drawn = await worker.send({ action: 'draw', document: doc })
    expect(drawn.ok).toBe(true)
    if (drawn.ok) expect(drawn.result.kind).toBe('drawing')

    const arranged = await worker.send({ action: 'arrange', document: doc })
    expect(arranged.ok).toBe(true)
    if (arranged.ok) expect(arranged.result.kind).toBe('document')

    const exported = await worker.send({
      action: 'excel-export',
      document: doc,
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok || exported.result.kind !== 'xlsx') {
      throw new Error('expected xlsx export')
    }

    const imported = await worker.send({
      action: 'excel-import',
      buffer: exported.result.buffer.buffer,
    })
    expect(imported.ok).toBe(true)
    if (imported.ok) expect(imported.result.kind).toBe('document')
  })

  /** 验证领域错误返回结构化 issues，普通异常返回错误文案。 */
  it('DomainError 返回结构化 issues，普通异常返回文案', async () => {
    const worker = await bootWorker()
    const invalid = structuredClone(SAMPLE)
    invalid.edges = invalid.edges.filter((edge) => edge.source !== 'bus')

    const domainFail = await worker.send({ action: 'draw', document: invalid })
    expect(domainFail.ok).toBe(false)
    if (!domainFail.ok) {
      expect(domainFail.issues.length).toBeGreaterThan(0)
    }

    const excelFail = await worker.send({
      action: 'excel-import',
      buffer: new ArrayBuffer(4),
    })
    expect(excelFail.ok).toBe(false)
    if (!excelFail.ok) {
      expect(excelFail.message.length).toBeGreaterThan(0)
    }
  })
})
