/** @fileoverview 趋势分析页的数据源权限隔离、深链预选、查询交互与异常提示测试。 */
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  type VueWrapper,
} from '@vue/test-utils'
import type {
  CollectHistoryAggregate,
  CollectPoint,
  CollectSource,
  DatasetSeries,
  DatasetTable,
  DatasetTableSummary,
  Page,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import * as dataset from '@/api/dataset'
import * as histories from '@/api/pointHistories'
import TrendPage from '@/pages/Trend/index.vue'
import { useAuthStore } from '@/stores/auth'

const query = ref<Record<string, unknown>>({})

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/trend',
    /** 读取当前路由查询参数。 */
    get query() {
      return query.value
    },
    /** 读取当前完整路由路径表示。 */
    get fullPath() {
      return JSON.stringify(query.value)
    },
  }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const ChartStub = {
  props: { series: { type: Array, default: () => [] } },
  template:
    '<div data-test="chart">{{ series.map((one) => one.key).join(",") }}</div>',
}

const STUBS = { DtLineChart: ChartStub } // 趋势页折线图组件测试桩

/**
 * 构造测试用数据台账摘要对象。
 * @param id 台账 ID
 * @param name 台账显示名称
 */
function summary(id: string, name = '能耗台账'): DatasetTableSummary {
  return {
    id,
    code: `code-${id}`,
    name,
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 1,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/**
 * 构造测试用数据台账详情对象。
 * @param id 台账 ID
 */
function detail(id: string): DatasetTable {
  return {
    ...summary(id),
    columns: [
      {
        id: 'c1',
        table_id: id,
        key: 'power',
        name: '有功功率',
        unit: 'kW',
        decimals: 2,
        data_type: 'number',
        source: 'point',
        agg: 'avg',
        node_key: 's1:p1',
        formula: null,
        formula_deps: null,
        order_index: 0,
        is_required: false,
        default_value: null,
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-08-01T00:00:00.000Z',
      },
    ],
  }
}

/**
 * 将台账摘要数组包装为分页响应。
 * @param items 台账摘要列表
 */
function tablePage(items: DatasetTableSummary[]): Page<DatasetTableSummary> {
  return { items, total: items.length, page: 1, size: 200 }
}

/**
 * 构造测试用采集点位对象。
 * @param over 需要覆盖的点位字段
 */
function point(over: Partial<CollectPoint> = {}): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: 's1:p1',
    code: 'p1',
    name: '车间温度',
    address: 'ns=2;s=T1',
    data_type: 'float',
    unit: '℃',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 将点位数组包装为分页响应。
 * @param items 采集点位列表
 */
function pointPage(items: CollectPoint[]): Page<CollectPoint> {
  return { items, total: items.length, page: 1, size: 50 }
}

/**
 * 构造测试用点位历史聚合响应对象。
 * @param over 需要覆盖的聚合响应字段
 */
function aggregate(
  over: Partial<CollectHistoryAggregate> = {},
): CollectHistoryAggregate {
  return {
    items: [
      {
        node_key: 's1:p1',
        bucket_start: '2026-08-24T00:00:00.000Z',
        value: 21,
        sample_count: 300,
      },
    ],
    interval: '10m',
    aggregate: 'avg',
    timezone: 'Asia/Shanghai',
    is_truncated: false,
    ...over,
  }
}

/**
 * 按表单标签查找对应下拉触发器。
 * @param wrapper 页面组件包装器
 * @param label 字段标签文本
 */
function triggerOf(wrapper: VueWrapper, label: string) {
  const field = wrapper
    .findAll('.dt-field')
    .find((one) => one.text().includes(label))
  return field?.find('.dt-select__trigger')
}

/**
 * 构造测试用台账序列响应对象。
 * @param over 需要覆盖的序列响应字段
 */
function series(over: Partial<DatasetSeries> = {}): DatasetSeries {
  return { series: { power: [] }, is_truncated: false, limit: 5000, ...over }
}

/**
 * 写入指定权限集合的登录用户状态。
 * @param codes 权限码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = { permissions: codes } as never
}

beforeEach(() => {
  setActivePinia(createPinia())
  query.value = {}
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue(
    tablePage([summary('t1'), summary('t2', '水耗台账')]),
  )
  vi.spyOn(dataset, 'getDatasetTable').mockResolvedValue(detail('t1'))
  vi.spyOn(dataset, 'getDatasetSeries').mockResolvedValue(series())
  vi.spyOn(dataset, 'listDatasetRecords').mockResolvedValue({
    items: [],
    next: null,
    has_more: false,
  })
  vi.spyOn(collect, 'listSources').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  vi.spyOn(collect, 'listPoints').mockResolvedValue(pointPage([point()]))
  vi.spyOn(histories, 'fetchPointAggregate').mockResolvedValue(aggregate())
  vi.spyOn(histories, 'fetchLatestPointArchive').mockResolvedValue(null)
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/** 挂载趋势分析页并等待初始异步请求完成。 */
async function open() {
  const wrapper = mount(TrendPage, { global: { stubs: STUBS } })
  await flushPromises()
  return wrapper
}

/** 验证两个数据源各自按对应查看权限控制可见与请求行为。 */
describe('两个数据源各按各的读码', () => {
  /** 验证同时具备两种读码时可切换两个数据源。 */
  it('两个码都有时给出两面可切', async () => {
    signIn([PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView])
    const wrapper = await open()
    expect(wrapper.text()).toContain('点位历史')
    expect(wrapper.text()).toContain('数据台账')
  })

  /** 验证仅有采集读码时不请求台账接口且隐藏切换控件。 */
  it('⚠ 只有采集读码时不去打台账的接口，也不摆一个点不进去的页签', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    expect(vi.mocked(dataset.listDatasetTables)).not.toHaveBeenCalled()
    expect(dataset.listDatasetRecords).not.toHaveBeenCalled()
    expect(wrapper.find('[role="group"]').exists()).toBe(false)
  })

  /** 验证仅有台账读码时默认进入台账视图且不请求点位接口。 */
  it('⚠ 只有台账读码时直接落在台账那一面，不去打点位的接口', async () => {
    signIn([PERMISSION_CODES.datasetView])
    await open()
    expect(vi.mocked(collect.listPoints)).not.toHaveBeenCalled()
    expect(collect.listSources).not.toHaveBeenCalled()
    expect(dataset.listDatasetRecords).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dataset.listDatasetTables)).toHaveBeenCalledTimes(1)
  })

  /** 验证无任何数据源读码时展示空权限提示。 */
  it('一个码都没有时说清缺什么，而不是白页', async () => {
    signIn([])
    const wrapper = await open()
    expect(wrapper.text()).toContain('暂无可访问的数据源')
  })
})

/** 验证切换数据源页签时加载目标数据源内容。 */
describe('换数据源', () => {
  /** 验证切换到数据台账页签后触发台账列表请求。 */
  it('点另一个页签就换到那一面，并把那一面要的东西拉起来', async () => {
    signIn([PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView])
    const wrapper = await open()
    expect(vi.mocked(dataset.listDatasetTables)).not.toHaveBeenCalled()
    await wrapper
      .findAll('[role="group"] button')
      .find((one) => one.text().includes('数据台账'))
      ?.trigger('click')
    await flushPromises()
    expect(vi.mocked(dataset.listDatasetTables)).toHaveBeenCalledTimes(1)
  })
})

/** 验证携带台账查询参数的深链预选与回落逻辑。 */
describe('深链', () => {
  /** 验证深链指定台账时直接进入台账视图并加载该表。 */
  it('带着台账进来时直接落在台账那一面，并预选那一张', async () => {
    signIn([PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView])
    query.value = { source: 'dataset', tableId: 't2' }
    vi.mocked(dataset.getDatasetTable).mockResolvedValue(detail('t2'))
    await open()
    expect(vi.mocked(dataset.getDatasetTable)).toHaveBeenCalledWith('t2')
  })

  /** 验证深链台账不存在时仅提示警告并在重选后消除。 */
  it('⚠ 链接里的台账没了时只说一句，既不静默改选第一张也不判成加载失败', async () => {
    signIn([PERMISSION_CODES.datasetView])
    query.value = { source: 'dataset', tableId: 'gone' }
    const wrapper = await open()
    expect(vi.mocked(dataset.getDatasetTable)).not.toHaveBeenCalled()
    expect(wrapper.get('header').text()).toContain('不存在或已删除')
    expect(wrapper.get('main').text()).not.toContain('不存在或已删除')
    expect(wrapper.text()).not.toContain('加载失败')
    await triggerOf(wrapper, '数据台账')?.trigger('click')
    await flushPromises()
    document.querySelector<HTMLElement>('.dt-select-menu__item')?.click()
    await flushPromises()
    expect(wrapper.find('header [aria-label^="查看本页警告"]').exists()).toBe(
      false,
    )
  })

  /** 验证无深链进入台账视图时默认加载第一张台账。 */
  it('没带深链时落到第一张台账，进来就有东西看', async () => {
    signIn([PERMISSION_CODES.datasetView])
    await open()
    expect(vi.mocked(dataset.getDatasetTable)).toHaveBeenCalledWith('t1')
  })

  /** 验证无台账权限的台账深链回落到可见的点位视图。 */
  it('深链要台账那一面但账号没有台账读码时，回落到看得见的那一面', async () => {
    signIn([PERMISSION_CODES.collectView])
    query.value = { source: 'dataset', tableId: 't1' }
    await open()
    expect(vi.mocked(dataset.listDatasetTables)).not.toHaveBeenCalled()
    expect(vi.mocked(collect.listPoints)).toHaveBeenCalledTimes(1)
  })
})

/** 验证从点位详情深链进入趋势页并追加比较点位的行为。 */
describe('从点位详情进入比较', () => {
  const link = {
    source: 'point',
    pointId: 'p2',
    nodeKey: 's2:p1',
    from: '2026-08-24T02:15:00.000Z',
    to: '2026-08-24T02:30:00.000Z',
    interval: '1m',
    aggregate: 'max',
  }

  /** 验证深链点位已删除时给出提示且仍可手工选择查询。 */
  it('链接中的对象已删除时说明原因，手工选择后仍可查询', async () => {
    signIn([PERMISSION_CODES.collectView])
    query.value = link
    const wrapper = await open()
    expect(wrapper.text()).toContain('点位已不存在')
    expect(histories.fetchPointAggregate).not.toHaveBeenCalled()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button[aria-label="查询"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('点位已不存在')
    expect(histories.fetchPointAggregate).toHaveBeenCalledWith(
      expect.objectContaining({ nodeKeys: ['s1:p1'] }),
      expect.any(AbortSignal),
    )
  })

  /** 验证快速切换深链时丢弃旧点位确认的过期响应。 */
  it('快速切换到同一路由的新链接丢弃旧点位确认结果', async () => {
    signIn([PERMISSION_CODES.collectView])
    query.value = link
    let finish: (() => void) | undefined
    vi.mocked(collect.listPoints).mockImplementation((args) => {
      if (args?.sourceId === 's2')
        return new Promise((resolve) => {
          finish = () =>
            resolve(
              pointPage([
                point({ id: 'p2', source_id: 's2', node_key: 's2:p1' }),
              ]),
            )
        })
      return Promise.resolve(pointPage([point()]))
    })
    const wrapper = await open()
    expect(finish).toBeDefined()
    query.value = { ...link, pointId: 'p1', nodeKey: 's1:p1' }
    await flushPromises()
    finish?.()
    await flushPromises()
    expect(histories.fetchPointAggregate).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-test="chart"]').text()).toBe('s1:p1')
  })

  /** 验证按稳定键打开深链点位并在追加点位时保留原查询参数。 */
  it('按稳定身份打开已停止归档的同名点，追加第二个点时保留原窗口、桶宽和统计方式', async () => {
    signIn([PERMISSION_CODES.collectView])
    const sourcePoint = point({
      id: 'p2',
      source_id: 's2',
      node_key: 's2:p1',
      archive_enabled: false,
    })
    const other = point()
    query.value = link
    vi.mocked(collect.listPoints).mockImplementation((args) =>
      Promise.resolve(
        pointPage(args?.sourceId === 's2' ? [sourcePoint] : [other]),
      ),
    )
    const wrapper = await open()
    const expected = {
      nodeKeys: ['s2:p1'],
      fromMs: Date.parse('2026-08-24T02:15:00.000Z'),
      toMs: Date.parse('2026-08-24T02:30:00.000Z'),
      interval: '1m',
      aggregate: 'max',
    }
    expect(histories.fetchPointAggregate).toHaveBeenCalledWith(
      expected,
      expect.any(AbortSignal),
    )
    const choices = wrapper.findAll('input[type="checkbox"]')
    expect(choices).toHaveLength(2)
    expect(choices[0]?.element).toHaveProperty('checked', true)
    await choices[1]?.setValue(true)
    await wrapper.get('button[aria-label="查询"]').trigger('click')
    await flushPromises()
    expect(histories.fetchPointAggregate).toHaveBeenLastCalledWith(
      { ...expected, nodeKeys: ['s2:p1', 's1:p1'] },
      expect.any(AbortSignal),
    )
  })
})

/** 验证点位历史视图的清单展示、筛选、查询、失败与截断提示。 */
describe('点位历史那一面', () => {
  /** 验证数据源名称加载失败时顶部提示且点位仍可勾选。 */
  it('数据源名称不可用时在顶栏提示，点位清单仍可选', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(collect.listSources).mockRejectedValue(new Error('读取超时'))
    const wrapper = await open()
    expect(wrapper.get('header').text()).toContain('数据源名称暂不可用')
    expect(wrapper.get('main').text()).not.toContain('重名点')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    expect(wrapper.text()).toContain('查询 1 条')
  })

  /** 验证默认仅显示已启用归档的点位。 */
  it('默认筛选当前已启用归档的点位', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(collect.listPoints).mockResolvedValue(
      pointPage([point({ archive_enabled: false })]),
    )
    const wrapper = await open()
    expect(wrapper.text()).not.toContain('未记录历史')
  })

  /** 验证关闭归档筛选后展示停用归档点位并标明状态。 */
  it('关掉「仅显示已启用归档的点位」就能看见它们，而且当场标出来', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(collect.listPoints).mockResolvedValue(
      pointPage([point({ archive_enabled: false })]),
    )
    const wrapper = await open()
    await wrapper.get('[role="switch"]').trigger('click')
    expect(wrapper.text()).toContain('未记录历史')
  })

  /** 验证点位超过单页上限时显示总数与当前展示条数。 */
  it('⚠ 一页列不下时把总数说出来，别让人以为看到的就是全部', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(collect.listPoints).mockResolvedValue({
      items: [point()],
      total: 137,
      page: 1,
      size: 50,
    })
    const wrapper = await open()
    expect(wrapper.text()).toContain('共 137 个点位')
    expect(wrapper.text()).toContain('当前显示前 50 个')
  })

  /** 验证未勾选任何点位时不发起查询且不渲染图表。 */
  it('一条都没勾时不发请求，也不画一张会被读成「没数据」的空图', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    expect(vi.mocked(histories.fetchPointAggregate)).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
  })

  /** 验证勾选点位后查询渲染对应曲线。 */
  it('勾一个点位再查询就画得出曲线', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    expect(wrapper.text()).toContain('查询 1 条')
    expect(wrapper.text()).toContain('已绘制 0')
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-test="chart"]').text()).toBe('s1:p1')
  })

  /** 验证查询失败时隐藏图表并展示错误信息。 */
  it('⚠ 取数失败时不画图：空图与「这段时间没采到数」长得一模一样', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(histories.fetchPointAggregate).mockRejectedValue(
      new BizError(40000, '归档库连不上', 503, 'trace'),
    )
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('归档库连不上')
  })

  /** 验证结果截断时提示后续记录未展示。 */
  it('⚠ 触顶时说的是**更晚**那一段没画——与台账那一面正好相反', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ is_truncated: true }),
    )
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('后续记录')
    expect(wrapper.text()).not.toContain('更早')
  })

  /** 验证查询返回零数据点时展示无数据空态、最近归档时间与快捷切换时段入口。 */
  it('查询到 0 条数据时展示无数据空态并支持一键切换 30 天或末条归档窗口', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [] }),
    )
    vi.mocked(histories.fetchLatestPointArchive).mockResolvedValue({
      node_key: 's1:p1',
      ts: '2026-08-20T08:00:00.000Z',
      value: 23.5,
      quality: 'good',
    })
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button[aria-label="查询"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('所选时段暂无历史数据')
    expect(wrapper.text()).toContain('所选点位最近归档：')
    expect(wrapper.find('[data-test="trend-7d"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="trend-30d"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="trend-last"]').exists()).toBe(true)

    await wrapper.get('[data-test="trend-30d"]').trigger('click')
    await flushPromises()
    expect(histories.fetchPointAggregate).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="trend-30d"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="trend-7d"]').exists()).toBe(false)

    await wrapper.get('[data-test="trend-last"]').trigger('click')
    await flushPromises()
    expect(histories.fetchPointAggregate).toHaveBeenCalledTimes(3)
    const lastCall = vi
      .mocked(histories.fetchPointAggregate)
      .mock.calls.at(-1)?.[0]
    expect(lastCall?.toMs).toBe(Date.parse('2026-08-20T08:01:00.000Z'))
  })

  /** 验证点位从未归档或探查失败时展示清晰说明且不报错。 */
  it('点位暂无历史归档或探查最近归档失败时给出对应空态提示', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [] }),
    )
    vi.mocked(histories.fetchLatestPointArchive).mockResolvedValueOnce(null)
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('button[aria-label="查询"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('所选点位暂无历史归档记录')
    expect(wrapper.find('[data-test="trend-last"]').exists()).toBe(false)

    vi.mocked(histories.fetchLatestPointArchive).mockRejectedValueOnce(
      new Error('查询超时'),
    )
    await wrapper.get('[data-test="trend-7d"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('暂时无法读取最近归档时间')
  })
})

/** 验证台账视图切换目标数据表的行为。 */
describe('台账那一面的选表', () => {
  /** 验证切换台账后请求新台账的列详情。 */
  it('换一张表就取它的列，图跟着整块重建', async () => {
    signIn([PERMISSION_CODES.datasetView])
    const wrapper = await open()
    await triggerOf(wrapper, '数据台账')?.trigger('click')
    await flushPromises()
    const items = document.querySelectorAll('.dt-select-menu__item')
    items[items.length - 1]?.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flushPromises()
    expect(vi.mocked(dataset.getDatasetTable)).toHaveBeenLastCalledWith('t2')
  })
})

/** 验证台账视图列表与详情加载失败时的恢复与提示。 */
describe('台账那一面的失败', () => {
  /** 验证某表详情加载失败后仍可切换加载其他表。 */
  it('⚠ 一张表取列失败后选表框还在，换一张就画得出来', async () => {
    signIn([PERMISSION_CODES.datasetView])
    vi.mocked(dataset.getDatasetTable)
      .mockRejectedValueOnce(new Error('取不到'))
      .mockResolvedValue(detail('t2'))
    const wrapper = await open()
    const trigger = triggerOf(wrapper, '数据台账')
    if (trigger === undefined) throw new Error('取列失败后选表框不见了')
    await trigger.trigger('click')
    await flushPromises()
    const items = document.querySelectorAll('.dt-select-menu__item')
    items[items.length - 1]?.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flushPromises()
    expect(vi.mocked(dataset.getDatasetTable)).toHaveBeenLastCalledWith('t2')
    expect(wrapper.text()).not.toContain('取不到')
  })

  /** 验证台账列表请求失败时不误报深链台账已删除。 */
  it('⚠ 台账清单取不到时不把深链说成「已被删除」', async () => {
    signIn([PERMISSION_CODES.datasetView])
    query.value = { source: 'dataset', tableId: 't2' }
    vi.mocked(dataset.listDatasetTables).mockRejectedValue(
      new Error('网关超时'),
    )
    const wrapper = await open()
    expect(wrapper.text()).not.toContain('不存在或已删除')
  })
})

/** 验证聚合间隔的自动档位展示与手动选择请求行为。 */
describe('聚合间隔', () => {
  /** 验证默认自动档位在下拉标签中展示实际计算间隔。 */
  it('默认走自动档，标签里写明它这次落在哪一格', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    expect(triggerOf(wrapper, '聚合间隔')?.text()).toContain('10 分钟')
  })

  /** 验证手动选择聚合间隔后按指定间隔发起查询。 */
  it('手选一档就按它去问，不再跟着窗口走', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    await triggerOf(wrapper, '聚合间隔')?.trigger('click')
    await flushPromises()
    const wanted = [...document.querySelectorAll('.dt-select-menu__item')].find(
      (one) => one.textContent?.includes('1 小时'),
    )
    wanted?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    expect(
      vi.mocked(histories.fetchPointAggregate).mock.calls.at(-1)?.[0].interval,
    ).toBe('1h')
  })
})

/** 验证查询条件变更后顶栏过期警告的显示与清除。 */
describe('图已过期的提示', () => {
  /** 验证变更聚合间隔后在顶栏展示警告并在重查后清除。 */
  it('切换聚合间隔时只在顶栏提示，重查后移除警告', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('查询'))
      ?.trigger('click')
    await flushPromises()
    await triggerOf(wrapper, '聚合间隔')?.trigger('click')
    await flushPromises()
    const wanted = [...document.querySelectorAll('.dt-select-menu__item')].find(
      (one) => one.textContent?.includes('1 小时'),
    )
    wanted?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.get('main').text()).not.toContain('刷新曲线')
    expect(wrapper.get('header').text()).toContain('查询条件已更改')
    expect(
      wrapper.get('header [aria-label="查看本页警告，共 1 条"]').text(),
    ).toBe('1')
    await wrapper.get('button[aria-label="查询"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('header [aria-label^="查看本页警告"]').exists()).toBe(
      false,
    )
    expect(wrapper.text()).not.toContain('查询条件已更改')
  })
})

/** 验证自定义时间范围校验提示不撑高工具条。 */
describe('工具条对齐', () => {
  /** 验证时间范围非法提示不在字段下方内联渲染。 */
  it('⚠ 范围不合法时那句话不许挤进工具条：一格长高整条就错位', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    await triggerOf(wrapper, '时间范围')?.trigger('click')
    await flushPromises()
    const custom = [...document.querySelectorAll('.dt-select-menu__item')].find(
      (one) => one.textContent?.includes('自定义'),
    )
    custom?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).toContain('请选择开始时间和结束时间')
    expect(wrapper.find('.dt-field__error').exists()).toBe(false)
  })
})

/** 验证点位列表关键字搜索行为。 */
describe('点位那一面的搜索', () => {
  /** 验证点击搜索按钮按输入关键字重新查询点位。 */
  it('点搜索按当前关键字重搜一遍', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()
    await wrapper.get('input[type="text"]').setValue('温度')
    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('搜索'))
      ?.trigger('click')
    await flushPromises()
    expect(vi.mocked(collect.listPoints).mock.calls.at(-1)?.[0]?.q).toBe('温度')
  })
})

/**
 * 构造测试用采集数据源对象。
 * @param over 需要覆盖的数据源字段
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

/** 验证同名点位按数据源可读名称区分且不暴露内部键。 */
it('同名点按可读的数据源名称区分，图例不暴露长键', async () => {
  signIn([PERMISSION_CODES.collectView])
  vi.mocked(collect.listSources).mockResolvedValue({
    items: [source(), source({ id: 's2', name: '二号车间 PLC' })],
    total: 2,
    page: 1,
    size: 200,
  })
  vi.mocked(collect.listPoints).mockResolvedValue(
    pointPage([
      point(),
      point({ id: 'p2', source_id: 's2', node_key: 's2:p1' }),
    ]),
  )
  const wrapper = await open()
  expect(wrapper.text()).toContain('一号车间 PLC')
  expect(wrapper.text()).toContain('二号车间 PLC')
  expect(wrapper.text()).not.toContain('s1:p1')
})

/** 验证数据源筛选、搜索输入组、已选标签与原值开关交互。 */
describe('数据源筛选与选点交互打磨', () => {
  /** 验证切换数据源筛选下拉立即按对应数据源重搜点位。 */
  it('多个数据源时展示数据源筛选，切换数据源立刻重搜对应点位', async () => {
    signIn([PERMISSION_CODES.collectView])
    vi.mocked(collect.listSources).mockResolvedValue({
      items: [source(), source({ id: 's2', name: '二号车间 PLC' })],
      total: 2,
      page: 1,
      size: 200,
    })
    const wrapper = await open()

    await triggerOf(wrapper, '数据源筛选')?.trigger('click')
    await flushPromises()
    const item = [...document.querySelectorAll('.dt-select-menu__item')].find(
      (one) => one.textContent?.includes('二号车间 PLC'),
    )
    item?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(vi.mocked(collect.listPoints).mock.calls.at(-1)?.[0]?.sourceId).toBe(
      's2',
    )
  })

  /** 验证回车搜索、已选标签移除与原值显示切换行为。 */
  it('点位搜索框与搜索键在同一不换行输入组内，已选标签可一键取消，原值开关位于图表头部', async () => {
    signIn([PERMISSION_CODES.collectView])
    const wrapper = await open()

    const group = wrapper.get('[data-test="trend-point-search-group"]')
    const input = group.get('input[type="text"]')
    expect(group.find('button[aria-label="搜索"]').exists()).toBe(true)
    await input.setValue('压力')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(vi.mocked(collect.listPoints).mock.calls.at(-1)?.[0]?.q).toBe('压力')

    await wrapper.get('input[type="checkbox"]').setValue(true)
    const chips = wrapper.get('[data-test="trend-selected-chips"]')
    expect(chips.text()).toContain('车间温度')

    await chips.get('button').trigger('click')
    expect(wrapper.find('[data-test="trend-selected-chips"]').exists()).toBe(
      false,
    )

    const rawToggle = wrapper.get('[data-test="trend-raw-toggle"]')
    expect(rawToggle.attributes('aria-pressed')).toBe('false')
    await rawToggle.trigger('click')
    expect(rawToggle.attributes('aria-pressed')).toBe('true')
    expect(rawToggle.text()).toContain('恢复显示精度')
  })
})
