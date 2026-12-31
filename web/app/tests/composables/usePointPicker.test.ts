/** @fileoverview 验证点位选择器的列表搜索、防竞态、数据源筛选、分页判断及语义搜索与候选核对行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Page, PointMatchesOut, PointMatchOut } from '@dt/contracts'

import * as collectApi from '@/api/collect'
import * as searchApi from '@/api/collectSearch'
import type { CollectPoint, CollectSource } from '@dt/contracts'
import { BizError } from '@/api/client'
import { usePointPicker } from '@/composables/usePointPicker'

/**
 * 构造采集点位夹具对象。
 * @param code 点位编码
 */
function point(code: string): CollectPoint {
  return {
    id: code,
    source_id: 's1',
    node_key: `s1:${code}`,
    code,
    name: `点位 ${code}`,
    address: `ns=2;s=${code}`,
    data_type: 'float',
    unit: null,
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60000,
    archive_retention_days: null,
    created_at: '2026-08-16T00:00:00.000Z',
    updated_at: '2026-08-16T00:00:00.000Z',
  }
}

/**
 * 构造采集点位分页响应夹具。
 * @param items 当前页点位列表
 * @param total 点位总数
 */
function page(items: CollectPoint[], total = items.length): Page<CollectPoint> {
  return { items, total, page: 1, size: 50 }
}

/**
 * 构造采集数据源夹具对象。
 * @param over 需要覆盖的字段
 */
function source(over: Partial<CollectSource> = {}): CollectSource {
  return {
    id: 's1',
    name: '一号车间 PLC',
    code: 'plant1',
    protocol: 'opcua',
    description: null,
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 1,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 1,
      error_category: null,
      error_detail: null,
      leader_instance: 'c1',
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造采集数据源分页响应夹具。
 * @param items 数据源列表
 */
function sourcePage(items: CollectSource[]): Page<CollectSource> {
  return { items, total: items.length, page: 1, size: 200 }
}

/** 创建可外部手动兑现的延迟 Promise 控制器。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  /** 兑现当前延迟 Promise。 */
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 点位列表搜索行为测试。 */
describe('搜索', () => {
  /** 验证空关键字与未选数据源时按无筛选条件发起请求。 */
  it('把关键字与数据源传给接口，空串按不筛处理', async () => {
    const list = vi
      .spyOn(collectApi, 'listPoints')
      .mockResolvedValue(page([point('t1')]))
    const picker = usePointPicker()

    await picker.search()

    expect(list.mock.calls[0]?.[0]).toMatchObject({
      q: undefined,
      sourceId: undefined,
      page: 1,
    })
    expect(picker.items.value).toHaveLength(1)
  })

  /** 验证传递去首尾空白后的关键字与所选数据源。 */
  it('关键字与数据源都传下去', async () => {
    const list = vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([]))
    const picker = usePointPicker()
    picker.keyword.value = '  温度  '
    picker.sourceId.value = 's1'

    await picker.search()

    expect(list.mock.calls[0]?.[0]).toMatchObject({
      q: '温度',
      sourceId: 's1',
    })
  })

  /** 验证并发搜索乱序返回时仅采纳最后一次请求结果。 */
  it('乱序返回时只有最后一次能写结果', async () => {
    const slow = deferred<Page<CollectPoint>>()
    const quick = deferred<Page<CollectPoint>>()
    vi.spyOn(collectApi, 'listPoints')
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(quick.promise)
    const picker = usePointPicker()

    const first = picker.search()
    const second = picker.search()
    quick.resolve(page([point('new')]))
    slow.resolve(page([point('old')]))
    await Promise.all([first, second])

    expect(picker.items.value.map((item) => item.code)).toEqual(['new'])
  })

  /** 验证搜索失败时清空列表、展示错误文案并结束加载态。 */
  it('失败时清空列表并给出一句能看的话', async () => {
    vi.spyOn(collectApi, 'listPoints').mockRejectedValue(
      new BizError(40300, '没有权限', 403, 't'),
    )
    const picker = usePointPicker()

    await picker.search()

    expect(picker.items.value).toEqual([])
    expect(picker.error.value).toBe('没有权限')
    expect(picker.loading.value).toBe(false)
  })

  /** 验证销毁选择器后在途请求失败不再写回错误状态。 */
  it('掐掉在途请求之后，那一次的失败不再写状态', async () => {
    const pending = deferred<Page<CollectPoint>>()
    vi.spyOn(collectApi, 'listPoints').mockReturnValue(
      pending.promise.then(() => {
        throw new BizError(50000, '炸了', 500, 't')
      }),
    )
    const picker = usePointPicker()

    const search = picker.search()
    picker.dispose()
    pending.resolve(page([]))
    await search

    expect(picker.error.value).toBeNull()
  })
})

/** 数据源清单加载与名称映射测试。 */
describe('数据源清单', () => {
  /** 验证加载数据源前后下拉选项包含默认全部项及对应协议标签。 */
  it('缺省只有「全部数据源」一档，拉回来之后每个源一档并带上协议', async () => {
    vi.spyOn(collectApi, 'listSources').mockResolvedValue(
      sourcePage([source()]),
    )
    const picker = usePointPicker()

    expect(picker.sourceOptions.value).toEqual([
      { value: '', label: '全部数据源' },
    ])
    await picker.loadSources()

    expect(picker.sourceOptions.value.at(-1)).toEqual({
      value: 's1',
      label: '一号车间 PLC · OPC UA',
    })
  })

  /** 验证能按 ID 解析数据源名称且未知 ID 返回空字符串。 */
  it('认得出点位归哪个源；不在清单里的给空串，绝不瞎猜一个名字', async () => {
    vi.spyOn(collectApi, 'listSources').mockResolvedValue(
      sourcePage([source()]),
    )
    const picker = usePointPicker()
    await picker.loadSources()

    expect(picker.sourceName('s1')).toBe('一号车间 PLC')
    expect(picker.sourceName('s9')).toBe('')
  })

  /** 验证数据源清单加载失败时记录错误并保留默认全部选项。 */
  it('拉不到清单时留下原因，档位退回只剩「全部数据源」', async () => {
    vi.spyOn(collectApi, 'listSources').mockRejectedValue(
      new BizError(50000, '炸了', 500, 't'),
    )
    const picker = usePointPicker()

    await picker.loadSources()

    expect(picker.sourceError.value).toBe('炸了')
    expect(picker.sourceOptions.value).toHaveLength(1)
  })
})

/** 分页完整性标识测试。 */
describe('列没列全', () => {
  /** 验证总数大于当前页数量时标记存在更多结果。 */
  it('总数比这一页多就是没列全', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(
      page([point('t1')], 120),
    )
    const picker = usePointPicker()

    await picker.search()

    expect(picker.hasMore.value).toBe(true)
  })

  /** 验证当前页已包含全部结果时标记无更多结果。 */
  it('列全了就不算没列全', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([point('t1')]))
    const picker = usePointPicker()

    await picker.search()

    expect(picker.hasMore.value).toBe(false)
  })
})

/**
 * 构造语义搜索候选点位夹具。
 * @param code 点位编码
 */
function match(code = 'temp'): PointMatchOut {
  return {
    id: code,
    node_key: `s1:${code}`,
    code,
    name: '余热水箱测温',
    source_id: 's1',
    source_name: '能源站',
    source_protocol: 'modbus_tcp',
    description: '余热回收水箱温度',
    unit: '℃',
    is_enabled: true,
    is_exact: false,
    score: 0.9,
  }
}
/**
 * 构造语义搜索响应夹具。
 * @param code 候选点位编码
 */
function matches(code = 'temp'): PointMatchesOut {
  return { items: [match(code)], mode: 'hybrid', pending_count: 0 }
}

/** 语义搜索与候选精确核对行为测试。 */
describe('语义搜索与候选核对', () => {
  /** 验证语义搜索传递自然语言描述与数据源并保留索引提示信息。 */
  it('传递自然语言与数据源，返回相关性候选而不伪造总数', async () => {
    const search = vi
      .spyOn(searchApi, 'searchCollectPoints')
      .mockResolvedValue({
        ...matches(),
        pending_count: 3,
        note: '有3个点位正在等待语义索引',
      })
    const picker = usePointPicker(true)
    picker.keyword.value = '  水箱温度  '
    picker.sourceId.value = 's1'
    await picker.search()
    expect(search).toHaveBeenCalledWith(
      '水箱温度',
      's1',
      expect.any(AbortSignal),
      20,
    )
    expect(picker.matches.value?.pending_count).toBe(3)
    expect(picker.matches.value?.note).toContain('等待语义索引')
    expect(picker.hasMore.value).toBe(false)
  })

  /** 验证空输入切换回列表搜索且滞后语义响应不会覆盖结果。 */
  it('空输入走列表；切回关键词时旧语义响应不覆盖列表', async () => {
    const slow = deferred<PointMatchesOut>()
    vi.spyOn(searchApi, 'searchCollectPoints').mockReturnValue(slow.promise)
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([point('new')]))
    const picker = usePointPicker(true)
    picker.keyword.value = '水箱温度'
    const first = picker.search()
    picker.keyword.value = '  '
    await picker.search()
    slow.resolve(matches('old'))
    await first
    expect(picker.matches.value).toBeNull()
    expect(picker.items.value[0]?.code).toBe('new')
  })

  /** 验证乱序返回的语义搜索结果不会覆盖最新结果与模式状态。 */
  it('乱序语义响应不能覆盖最近结果与状态', async () => {
    const slow = deferred<PointMatchesOut>()
    vi.spyOn(searchApi, 'searchCollectPoints')
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(matches('new'))
    const picker = usePointPicker(true)
    picker.keyword.value = '旧设备'
    const first = picker.search()
    picker.keyword.value = '新设备'
    await picker.search()
    slow.resolve({ ...matches('old'), mode: 'keyword', note: '旧请求降级' })
    await first
    expect(picker.matches.value?.items[0]?.code).toBe('new')
    expect(picker.matches.value?.mode).toBe('hybrid')
  })

  /** 验证输入超过长度限制时给出错误提示且不发起请求。 */
  it('超长输入显示明确原因，不请求模型', async () => {
    const search = vi.spyOn(searchApi, 'searchCollectPoints')
    const picker = usePointPicker(true)
    picker.keyword.value = '温'.repeat(301)
    await picker.search()
    expect(picker.error.value).toBe('点位描述请控制在300字以内')
    expect(search).not.toHaveBeenCalled()
  })

  /** 验证语义搜索被拒绝时清空候选列表并展示错误原因。 */
  it('搜索被拒绝时清空候选并展示原因', async () => {
    vi.spyOn(searchApi, 'searchCollectPoints')
      .mockResolvedValueOnce(matches())
      .mockRejectedValueOnce(new BizError(40300, '没有权限', 403, 't'))
    const picker = usePointPicker(true)
    picker.keyword.value = '温度'
    await picker.search()
    await picker.search()
    expect(picker.matches.value).toBeNull()
    expect(picker.error.value).toBe('没有权限')
  })

  /** 验证核对候选完整配置时跳过相似编码并继续翻页精确匹配。 */
  it('核对完整配置时跳过相似编码并继续翻页精确匹配身份', async () => {
    vi.spyOn(collectApi, 'listPoints')
      .mockResolvedValueOnce({ ...page([point('temp1')], 201), size: 200 })
      .mockResolvedValueOnce({
        ...page([point('temp')], 201),
        page: 2,
        size: 200,
      })
    const picker = usePointPicker(true)
    expect(await picker.resolve(match())).toEqual(point('temp'))
    expect(collectApi.listPoints).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, sourceId: 's1', q: 'temp' }),
      expect.any(AbortSignal),
    )
  })

  /** 验证目标点位不存在时返回空值并提示重新搜索而非回填相似项。 */
  it('候选已删除时不回填相似点位', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([point('temp1')]))
    const picker = usePointPicker(true)
    expect(await picker.resolve(match())).toBeNull()
    expect(picker.error.value).toBe('点位已不存在，请重新搜索')
  })

  /** 验证关闭面板或重新搜索会取消在途核对且不写回结果或错误。 */
  it.each(['关闭', '重搜'])('%s时取消在途选择，不回填绑定', async (action) => {
    const pending = deferred<Page<CollectPoint>>()
    vi.spyOn(collectApi, 'listPoints')
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(page([]))
    const picker = usePointPicker(true)
    const selection = picker.resolve(match())
    expect(picker.selecting.value).toBe(true)
    if (action === '关闭') picker.dispose()
    else await picker.search()
    pending.resolve(page([point('temp')]))
    expect(await selection).toBeNull()
    expect(picker.selecting.value).toBe(false)
    expect(picker.error.value).toBeNull()
  })
})
