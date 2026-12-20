/** @fileoverview 点位批量导入的分批切分、幂等提交、进度反馈与局部失败记账契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectPoint, CollectPointItemInput } from '@dt/contracts'
import { COLLECT_POINT_BATCH_MAX } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import {
  chunk,
  importPoints,
  importCsvPoints,
} from '@/pages/Collect/scripts/pointImport'

/**
 * 构造最小点位导入输入项。
 * @param code 点位编码
 */
function item(code: string): CollectPointItemInput {
  return { code, name: code, address: `ns=2;s=${code}` }
}

/**
 * 批量构造指定数量的点位导入输入项。
 * @param count 生成的点位数量
 */
function items(count: number): CollectPointItemInput[] {
  return Array.from({ length: count }, (_, index) => item(`p${index}`))
}

/**
 * 根据输入项构造已保存的点位响应对象。
 * @param sourceId 所属数据源编号
 * @param point 待转换的点位输入项
 */
function savedPoint(
  sourceId: string,
  point: CollectPointItemInput,
): CollectPoint {
  const timestamp = '2026-08-01T00:00:00.000Z'
  return {
    id: point.code,
    source_id: sourceId,
    node_key: `${sourceId}:${point.code}`,
    code: point.code,
    name: point.name,
    description: point.description ?? null,
    address: point.address,
    data_type: point.data_type ?? 'float',
    unit: point.unit ?? null,
    sampling_interval_ms: point.sampling_interval_ms ?? 1000,
    deadband: point.deadband ?? 0,
    archive_enabled: point.archive_enabled ?? true,
    archive_max_interval_ms: point.archive_max_interval_ms ?? 60_000,
    archive_retention_days: point.archive_retention_days ?? null,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

let createMock: ReturnType<typeof vi.fn<typeof collect.createPoints>>

beforeEach(() => {
  createMock = vi
    .fn<typeof collect.createPoints>()
    .mockImplementation((batch) => {
      return Promise.resolve({
        items: batch.items.map((one) => savedPoint(batch.source_id, one)),
        address_checks: batch.items.map((one) => ({
          address: one.address,
          status: 'passed',
          detail: null,
        })),
      })
    })
  vi.spyOn(collect, 'createPoints').mockImplementation(createMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 批量导入切分规则。 */
describe('切批', () => {
  /** 验证数量恰好等于单批上限时不拆分。 */
  it('刚好一批时不切', () => {
    expect(chunk(items(COLLECT_POINT_BATCH_MAX))).toHaveLength(1)
  })

  /** 验证超出单批上限一条时拆分为两批。 */
  it('多一条就切成两批', () => {
    expect(chunk(items(COLLECT_POINT_BATCH_MAX + 1))).toHaveLength(2)
  })

  /** 验证空清单返回零批。 */
  it('空清单切出零批，不发一个空请求', () => {
    expect(chunk([])).toEqual([])
  })

  /** 验证切批后各批合并总数与输入一致。 */
  it('切完的总条数与切之前一致——丢一条不会有任何报错', () => {
    const batches = chunk(items(450))
    expect(batches.flat()).toHaveLength(450)
  })
})

/** 逐批提交与结果统计行为。 */
describe('逐批提交', () => {
  /** 验证 CSV 导入分批累计变更统计并单独记录失败批次。 */
  it('CSV 分批累计新增、更新与未变更，并独立记录失败', async () => {
    const saved = vi
      .spyOn(collect, 'importPoints')
      .mockResolvedValueOnce({
        items: [],
        address_checks: [{ address: 'x', status: 'unverified', detail: null }],
        created_count: 10,
        updated_count: 180,
        unchanged_count: 10,
      })
      .mockRejectedValueOnce(new Error('该批校验失败'))
    const progress = vi.fn()
    const result = await importCsvPoints('s1', items(201), progress, true)
    expect(result).toMatchObject({
      created: 10,
      updated: 180,
      unchanged: 10,
      unverified: 1,
    })
    expect(result.failures[0]?.codes).toEqual(['p200'])
    expect(progress).toHaveBeenLastCalledWith({ done: 201, total: 201 })
    expect(saved.mock.calls[0]?.[0].is_skipping_existing).toBe(true)
    expect(saved.mock.calls[0]?.[1]).not.toBe(saved.mock.calls[1]?.[1])
  })

  /** 验证空 CSV 导入不发起网络请求。 */
  it('空 CSV 不发导入请求', async () => {
    const saved = vi.spyOn(collect, 'importPoints')
    expect(await importCsvPoints('s1', [])).toMatchObject({
      created: 0,
      updated: 0,
      unchanged: 0,
    })
    expect(saved).not.toHaveBeenCalled()
  })

  /** 验证每个批次使用独立的幂等键。 */
  it('每批各带一个幂等键——共用一个键会让第二批起静默丢失', async () => {
    await importPoints('s1', items(COLLECT_POINT_BATCH_MAX + 1))
    const keys = createMock.mock.calls.map((call) => call[1])

    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })

  /** 验证全部成功时正确记录创建条数。 */
  it('全成功时记下建了多少条', async () => {
    const outcome = await importPoints('s1', items(3))
    expect(outcome.created).toBe(3)
    expect(outcome.failures).toEqual([])
  })

  /** 验证回调进度按已提交总条数递增。 */
  it('进度按已提交条数走，含失败批', async () => {
    const seen: number[] = []
    await importPoints('s1', items(COLLECT_POINT_BATCH_MAX + 5), (progress) =>
      seen.push(progress.done),
    )
    expect(seen).toEqual([COLLECT_POINT_BATCH_MAX, COLLECT_POINT_BATCH_MAX + 5])
  })

  /** 验证单批失败不影响其余批次继续提交与计数。 */
  it('一批失败不带走其它批——前面几批是真的已经进库了', async () => {
    createMock.mockRejectedValueOnce(
      new BizError(41104, '编码已存在', 409, 't'),
    )
    const outcome = await importPoints('s1', items(COLLECT_POINT_BATCH_MAX + 1))

    expect(outcome.failures).toHaveLength(1)
    expect(outcome.created).toBe(1)
  })

  /** 验证失败明细携带对应批次号与点位编码列表。 */
  it('失败里带上这一批的编码，用户才回得去文件里找', async () => {
    createMock.mockRejectedValueOnce(
      new BizError(41104, '编码已存在', 409, 't'),
    )
    const outcome = await importPoints('s1', items(2))

    expect(outcome.failures[0]?.codes).toEqual(['p0', 'p1'])
    expect(outcome.failures[0]?.batch).toBe(1)
  })

  /** 验证未验证地址独立计数而不计入普通成功。 */
  it('没到现场确认过的寻址串单独计数，不混进「成功」里', async () => {
    createMock.mockResolvedValueOnce({
      items: [savedPoint('s1', item('p0'))],
      address_checks: [
        { address: 'ns=2;s=p0', status: 'unverified', detail: '采集侧离线' },
      ],
    })
    const outcome = await importPoints('s1', items(1))

    expect(outcome.unverified).toBe(1)
  })

  /** 验证空点位列表不触发创建请求。 */
  it('空清单不发任何请求', async () => {
    const outcome = await importPoints('s1', [])

    expect(createMock).not.toHaveBeenCalled()
    expect(outcome.created).toBe(0)
  })
})
