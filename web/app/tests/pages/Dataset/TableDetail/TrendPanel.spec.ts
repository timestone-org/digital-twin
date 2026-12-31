/**
 * @fileoverview 台账趋势分区组件的测试套件，验证可选列筛选、曲线刷新同步、截断提示、异常空态、切换台账重置与时间范围查询。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetColumn, DatasetSeries, DatasetTable } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as dataset from '@/api/dataset'
import TrendPanel from '@/pages/Dataset/TableDetail/components/TrendPanel.vue'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/datasets/t1/trend', query: {} }),
  RouterLink: {
    props: ['to'],
    template:
      '<a data-test="deep-link" :data-path="to.path" :data-table="to.query.tableId"><slot /></a>',
  },
}))

/**
 * 构造台账列测试对象。
 * @param key 列标识
 * @param over 需要覆盖的列字段
 */
function column(key: string, over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: `id-${key}`,
    table_id: 't1',
    key,
    name: key.toUpperCase(),
    unit: 'kW',
    decimals: 2,
    data_type: 'number',
    source: 'point',
    agg: 'avg',
    node_key: `s1:${key}`,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造台账详情测试对象。
 * @param id 台账标识
 */
function table(id = 't1'): DatasetTable {
  return {
    id,
    code: `code-${id}`,
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    columns: [],
  }
}

/**
 * 构造时序曲线响应对象。
 * @param over 需要覆盖的响应字段
 */
function series(over: Partial<DatasetSeries> = {}): DatasetSeries {
  return {
    series: { a: [{ ts: '2026-08-24T00:00:00.000Z', value: 1 }] },
    is_truncated: false,
    limit: 5000,
    ...over,
  }
}

// 折线图测试桩组件
const ChartStub = {
  props: { series: { type: Array, default: () => [] } },
  template:
    '<div data-test="chart">{{ series.map((one) => one.key).join(",") }}</div>',
}

const STUBS = { DtLineChart: ChartStub } // 组件桩映射

const NUMERIC = [column('a'), column('b'), column('c'), column('d')] // 默认数值列集合

beforeEach(() => {
  vi.spyOn(dataset, 'getDatasetSeries').mockResolvedValue(series())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载趋势分区组件。
 * @param columns 台账列列表
 * @param id 台账标识
 */
function render(columns: readonly DatasetColumn[] = NUMERIC, id = 't1') {
  return mount(TrendPanel, {
    props: { table: table(id), columns, busy: false },
    global: { stubs: STUBS },
  })
}

/**
 * 挂载趋势分区组件并等待异步加载完成。
 * @param columns 台账列列表
 * @param id 台账标识
 */
async function open(columns: readonly DatasetColumn[] = NUMERIC, id = 't1') {
  const wrapper = render(columns, id)
  await flushPromises()
  return wrapper
}

/**
 * 提取勾选列标签文本列表。
 * @param wrapper 组件挂载包装器
 */
function labels(wrapper: ReturnType<typeof render>): string[] {
  return wrapper.findAll('.dt-checkbox__label').map((one) => one.text())
}

/**
 * 读取当前传入折线图的系列标识文本。
 * @param wrapper 组件挂载包装器
 */
function chartKeys(wrapper: ReturnType<typeof render>): string {
  return wrapper.get('[data-test="chart"]').text()
}

/** 验证趋势曲线可选列的筛选与初始加载规则。 */
describe('画哪些列', () => {
  /** 验证仅数值列出现在可选指标列表中。 */
  it('只有数值列进勾选清单：文本列画不出曲线', async () => {
    const wrapper = await open([
      column('a'),
      column('note', { data_type: 'string' }),
    ])
    expect(labels(wrapper)).toEqual(['A（kW）'])
  })

  /** 验证无数值列时显示空状态指引。 */
  it('一列数值列都没有时明说画不了，并指路去配列', async () => {
    const wrapper = await open([column('note', { data_type: 'string' })])
    expect(wrapper.text()).toContain('暂无可选指标')
    expect(wrapper.text()).toContain('仅支持数值列')
  })

  /** 验证挂载后自动勾选前几列并请求时序数据。 */
  it('进来就已经勾上前几列并取过数，不是一张空图', async () => {
    await open()
    expect(vi.mocked(dataset.getDatasetSeries)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dataset.getDatasetSeries).mock.calls[0]?.[1]).toEqual([
      'a',
      'b',
      'c',
    ])
  })
})

/** 验证新增勾选列在重新查询前的提示与同步行为。 */
describe('勾选与取数不同步这件事', () => {
  /** 验证新勾选的列在重新查询前不会进入图表系列。 */
  it('⚠ 新勾的列在重查之前不进图——绝不画一条会被读成「没数据」的空曲线', async () => {
    const wrapper = await open()
    await wrapper.findAll('input[type="checkbox"]')[3]?.setValue(true)
    await flushPromises()
    expect(chartKeys(wrapper)).toBe('a')
    expect(chartKeys(wrapper)).not.toContain('d')
  })

  /** 验证勾选变更后提示用户点击查询更新曲线。 */
  it('新勾的列会明说「点查询刷新曲线」，而不是静悄悄地不画', async () => {
    const wrapper = await open()
    await wrapper.findAll('input[type="checkbox"]')[3]?.setValue(true)
    await flushPromises()
    expect(wrapper.text()).toContain('点击「查询」更新曲线')
  })

  /** 验证点击查询后隐藏提示并将新列加入图表。 */
  it('重查之后那条提示消失，新列也进了图', async () => {
    const wrapper = await open()
    await wrapper.findAll('input[type="checkbox"]')[3]?.setValue(true)
    vi.mocked(dataset.getDatasetSeries).mockResolvedValue(
      series({
        series: {
          a: [],
          b: [],
          c: [],
          d: [{ ts: '2026-08-24T00:00:00.000Z', value: 1 }],
        },
      }),
    )
    const query = wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
    await query?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('点击「查询」更新曲线')
    expect(chartKeys(wrapper)).toContain('d')
  })
})

/** 验证时序结果达到上限时的截断提示。 */
describe('截断', () => {
  /** 验证截断时提示已省略更早的数据并给出上限信息。 */
  it('⚠ 触顶时说清砍掉的是**更早**那一段，并给出怎么看到它', async () => {
    vi.mocked(dataset.getDatasetSeries).mockResolvedValue(
      series({ is_truncated: true, limit: 5000 }),
    )
    const wrapper = await open()
    expect(wrapper.text()).toContain('更早')
    expect(wrapper.text()).toContain('5000')
    expect(wrapper.text()).toContain('缩小')
  })

  /** 验证未截断时不显示截断提示。 */
  it('没触顶时不说这句话', async () => {
    const wrapper = await open()
    expect(wrapper.text()).not.toContain('更早')
  })
})

/** 验证时序接口失败时的错误态渲染。 */
describe('取数失败', () => {
  /** 验证请求失败时不渲染图表并展示错误文案。 */
  it('⚠ 失败时不画图：一张空图与「这段时间确实没数据」长得一模一样', async () => {
    vi.mocked(dataset.getDatasetSeries).mockRejectedValue(
      new BizError(40000, '归档库连不上', 503, 'trace'),
    )
    const wrapper = await open()
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('归档库连不上')
  })
})

/** 验证切换台账后的状态重置与重新查询行为。 */
describe('换台账', () => {
  /** 验证切换台账后按新表列重新选择并拉取曲线。 */
  it('⚠ 整块按 tableId 重建：新表重新播种勾选，不留上一张表的曲线', async () => {
    const wrapper = await open()
    await wrapper.setProps({
      table: table('t2'),
      columns: [column('x'), column('y')],
    })
    await flushPromises()
    const calls = vi.mocked(dataset.getDatasetSeries).mock.calls
    expect(calls[calls.length - 1]?.[0]).toBe('t2')
    expect(calls[calls.length - 1]?.[1]).toEqual(['x', 'y'])
  })
})

/** 验证跳转至趋势分析页的深链参数。 */
describe('跳去趋势分析页', () => {
  /** 验证深链包含目标路由与当前台账标识。 */
  it('深链带着这张台账，且地址由共用的构造函数产出', async () => {
    const wrapper = await open()
    const link = wrapper.get('[data-test="deep-link"]')
    expect(link.attributes('data-path')).toBe('/trend')
    expect(link.attributes('data-table')).toBe('t1')
  })
})

/** 验证预设时间范围切换后的查询窗口。 */
describe('时间范围', () => {
  /** 验证切换预设范围后按对应时长发起查询。 */
  it('换一档范围再查，发出去的就是那一档的窗口', async () => {
    const wrapper = await open()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()
    document
      .querySelectorAll('.dt-select-menu__item')[0]
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    const range = vi.mocked(dataset.getDatasetSeries).mock.calls.at(-1)?.[2]
    expect(
      Date.parse(range?.until ?? '') - Date.parse(range?.since ?? ''),
    ).toBe(3_600_000)
  })
})

/** 验证自定义时间范围输入与校验规则。 */
describe('自定义范围', () => {
  /**
   * 在下拉菜单中选择自定义时间范围选项。
   * @param wrapper 组件挂载包装器
   */
  async function pickCustom(wrapper: ReturnType<typeof render>) {
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()
    const items = document.querySelectorAll('.dt-select-menu__item')
    items[items.length - 1]?.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flushPromises()
  }

  /** 验证填写起止时间后按指定区间发起查询。 */
  it('两端都填上之后按填的那一段取数', async () => {
    const wrapper = await open()
    await pickCustom(wrapper)
    const fields = wrapper.findAll('input[type="datetime-local"]')
    await fields[0]?.setValue('2026-08-01T00:00')
    await fields[1]?.setValue('2026-08-02T00:00')
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    const range = vi.mocked(dataset.getDatasetSeries).mock.calls.at(-1)?.[2]
    expect(
      Date.parse(range?.until ?? '') - Date.parse(range?.since ?? ''),
    ).toBe(86_400_000)
  })

  /** 验证仅填写单端时间时禁用查询按钮并提示补全。 */
  it('⚠ 只填了一端时按钮点不动，本地就看得出的错不占一次往返', async () => {
    const wrapper = await open()
    await pickCustom(wrapper)
    await wrapper
      .findAll('input[type="datetime-local"]')[0]
      ?.setValue('2026-08-01T00:00')
    const query = wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
    expect(query?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('开始时间和结束时间')
  })
})

/** 验证台账信息未就绪时的空渲染行为。 */
describe('台账还没取回来时', () => {
  /** 验证台账为空时不展示图表与深链入口。 */
  it('不画图也不给一个指向空 id 的深链', () => {
    const wrapper = mount(TrendPanel, {
      props: { table: null, columns: [], busy: false },
      global: { stubs: STUBS },
    })
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="deep-link"]').exists()).toBe(false)
  })
})

/** 验证空数据点状态及一键扩大到最近 30 天查询。 */
it('查询成功但没有点时显示独立空态，一键扩大到最近 30 天', async () => {
  vi.mocked(dataset.getDatasetSeries).mockResolvedValueOnce(
    series({ series: { a: [], b: [], c: [] } }),
  )
  vi.spyOn(dataset, 'listDatasetRecords').mockResolvedValue({
    items: [],
    next: null,
    has_more: false,
  })
  const wrapper = await open()
  expect(wrapper.text()).toContain('所选时段没有记录')
  await wrapper.get('[data-test="trend-30d"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('共 1 个数据点')
  expect(wrapper.text()).not.toContain('所选时段没有记录')
})

/** 验证定位末条记录时间窗口时包含末条记录并保留已选列。 */
it('末条记录时间对齐后包含它本身，并保留已选列', async () => {
  const ts = '2026-08-24T06:25:40.000Z'
  vi.mocked(dataset.getDatasetSeries).mockResolvedValueOnce(
    series({ series: { a: [], b: [], c: [] } }),
  )
  vi.spyOn(dataset, 'listDatasetRecords').mockResolvedValue({
    items: [
      {
        ts,
        row_id: 'r',
        computed: {},
        values: {},
        compute_error: null,
        overrides: null,
        samples: null,
        source: 'manual',
        created_at: ts,
        updated_at: ts,
        created_by_name: null,
      },
    ],
    next: null,
    has_more: false,
  })
  const wrapper = await open()
  await wrapper.get('[data-test="trend-last"]').trigger('click')
  await flushPromises()
  expect(
    vi.mocked(dataset.getDatasetSeries).mock.calls.at(-1)?.slice(1, 3),
  ).toEqual([
    ['a', 'b', 'c'],
    { since: '2026-08-23T06:26:00.000Z', until: '2026-08-24T06:26:00.000Z' },
  ])
  expect(wrapper.text()).toContain('共 1 个数据点')
})

/** 验证读取末条记录失败时提示读取异常并隐藏定位按钮。 */
it('末条记录查询失败时不误判为从未录入', async () => {
  vi.mocked(dataset.getDatasetSeries).mockResolvedValue(
    series({ series: { a: [], b: [], c: [] } }),
  )
  vi.spyOn(dataset, 'listDatasetRecords').mockRejectedValue(
    new Error('timeout'),
  )
  const wrapper = await open()
  expect(wrapper.text()).toContain('暂时无法读取最近记录')
  expect(wrapper.find('[data-test="trend-last"]').exists()).toBe(false)
})
