/** @fileoverview 验证台账清单的分页加载、权限校验、错误处理与并发竞态控制。 */
import type { DatasetTableSummary, Page } from '@dt/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as dataset from '@/api/dataset'
import { useLedgerOptions } from '@/pages/Modeling/Canvas/scripts/useLedgerOptions'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造台账摘要测试项。
 * @param code 台账编码
 */
function table(code: string): DatasetTableSummary {
  return {
    id: `id-${code}`,
    code,
    name: `台账 ${code}`,
    description: null,
    collect_mode: 'manual',
    collect_interval_ms: 86_400_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 1,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造台账分页响应测试数据。
 * @param items 当前页台账列表
 * @param over 覆盖默认字段的分页属性
 */
function pageOf(
  items: DatasetTableSummary[],
  over: Partial<Page<DatasetTableSummary>> = {},
): Page<DatasetTableSummary> {
  return { items, page: 1, size: 200, total: items.length, ...over }
}

/** 创建可从外部手动决议的延迟 Promise 对象。 */
function deferred<TValue>() {
  /** 默认的空决议回调。 */
  let resolve: (value: TValue) => void = () => undefined
  const promise = new Promise<TValue>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证台账清单加载状态机与并发控制。 */
describe('台账清单', () => {
  /** 验证分页数据超过一页时持续翻页直至拉取完整。 */
  it('超过一页时接着翻，直到拿全', async () => {
    const listTables = vi
      .spyOn(dataset, 'listDatasetTables')
      .mockResolvedValueOnce(
        pageOf([table('a'), table('b')], { size: 2, total: 3 }),
      )
      .mockResolvedValueOnce(
        pageOf([table('c')], { page: 2, size: 2, total: 3 }),
      )
    const ledger = useLedgerOptions({ canView: () => true })

    await ledger.loadTables()

    expect(ledger.tables.value.map((item) => item.code)).toEqual([
      'a',
      'b',
      'c',
    ])
    expect(listTables.mock.calls.map(([query]) => query?.page)).toEqual([1, 2])
    expect(ledger.state.value).toBe('ready')
  })

  /** 验证无查看权限时不发起请求并置为无权限状态。 */
  it('没有 dataset:view 时一趟都不发，状态是「没权限」', async () => {
    const listTables = vi.spyOn(dataset, 'listDatasetTables')
    const ledger = useLedgerOptions({ canView: () => false })

    await ledger.loadTables()

    expect(listTables).not.toHaveBeenCalled()
    expect(ledger.state.value).toBe('denied')
    expect(ledger.note.value).toContain('dataset:view')
  })

  /** 验证请求失败与无权限状态区分且重试成功后恢复就绪。 */
  it('拉取失败是「失败」不是「没权限」，重试成功后转成「就绪」', async () => {
    const listTables = vi
      .spyOn(dataset, 'listDatasetTables')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(pageOf([table('a')]))
    const ledger = useLedgerOptions({ canView: () => true })

    await ledger.loadTables()
    expect(ledger.state.value).toBe('failed')
    expect(ledger.note.value).not.toContain('dataset:view')

    await ledger.loadTables()

    expect(listTables).toHaveBeenCalledTimes(2)
    expect(ledger.state.value).toBe('ready')
    expect(ledger.note.value).toBe('')
  })

  /** 验证返回空列表时进入空态并给出提示文案。 */
  it('一张台账都没有时说「还没建过」', async () => {
    vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue(pageOf([]))
    const ledger = useLedgerOptions({ canView: () => true })

    await ledger.loadTables()

    expect(ledger.state.value).toBe('empty')
    expect(ledger.note.value).toContain('暂无台账')
  })

  /** 验证并发请求乱序返回时仅采纳最后一次发起的结果。 */
  it('连发两次时只有最后一次能写状态', async () => {
    const slow = deferred<Page<DatasetTableSummary>>()
    const fast = deferred<Page<DatasetTableSummary>>()
    vi.spyOn(dataset, 'listDatasetTables')
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const ledger = useLedgerOptions({ canView: () => true })

    const first = ledger.loadTables()
    const second = ledger.loadTables()
    fast.resolve(pageOf([table('new')]))
    await second
    slow.resolve(pageOf([table('old')]))
    await first

    expect(ledger.tables.value.map((item) => item.code)).toEqual(['new'])
  })
})
