/**
 * @fileoverview 空调原始数据页的表格展示、游标翻页、异常反馈、折线视图与竞态防护测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AcDataset, CursorPage, RawSample, RawSeries } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import AcDataPage from '@/pages/Hvac/AcData/index.vue'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/hvac/ac-units/a1/data',
    params: { acUnitId: 'a1' },
    query: {},
  }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造数据集目录项测试数据。
 * @param key 数据集标识
 * @param name 数据集显示名称
 */
function catalog(key = 'raw_minute', name = '原始数据'): AcDataset {
  return {
    key,
    name,
    description: '逐分钟记录',
    metrics: [
      {
        key: 'workshop_temp_avg',
        name: '车间温度',
        unit: '℃',
        group: 'temperature',
        is_limitable: true,
        is_charted_by_default: true,
      },
      {
        key: 'workshop_humidity_avg',
        name: '车间湿度',
        unit: '%',
        group: 'humidity',
        is_limitable: true,
        is_charted_by_default: true,
      },
      {
        key: 'fan_frequency',
        name: '送风机频率',
        unit: 'Hz',
        group: 'frequency',
        is_limitable: false,
        is_charted_by_default: false,
      },
    ],
  }
}

// 各指标均为空值的采样基础字段
const BLANK = {
  workshop_humidity_avg: null,
  ac_temp_setpoint: null,
  ac_humidity_setpoint: null,
  fresh_air_temp: null,
  fresh_air_humidity: null,
  supply_air_temp: null,
  supply_air_humidity: null,
  return_air_temp: null,
  return_air_humidity: null,
  mixed_air_temp: null,
  mixed_air_humidity: null,
  chilled_water_supply_temp: null,
  chilled_water_supply_pressure: null,
  heat_steam_temp: null,
  heat_steam_pressure: null,
  humidify_steam_temp: null,
  humidify_steam_pressure: null,
  fan_frequency: null,
}

/**
 * 构造单条原始采样记录。
 * @param ts 采样时间戳
 * @param temp 车间温度读数
 */
function sample(ts: string, temp: number | null): RawSample {
  return { ts, ...BLANK, workshop_temp_avg: temp }
}

/**
 * 构造游标分页结果。
 * @param items 当前页采样记录
 * @param next 下一页游标
 */
function page(
  items: RawSample[],
  next: string | null = null,
): CursorPage<RawSample> {
  return { items, next, has_more: next !== null }
}

/**
 * 构造聚合折线序列数据。
 * @param values 各时间点的温度读数列表
 */
function series(values: (number | null)[]): RawSeries {
  return {
    interval_minutes: 5,
    metrics: ['workshop_temp_avg'],
    points: values.map((value, index) => ({
      ts: `2026-08-12T0${index}:00:00.000Z`,
      values: { workshop_temp_avg: value },
    })),
  }
}

/**
 * 构造业务错误实例。
 * @param code 业务错误码
 * @param message 错误提示文本
 */
function bizError(code: number, message: string): BizError {
  return new BizError(code, message, 400, 'trace')
}

/** 创建可由外部手动完成的延迟任务对象。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, resolve: (value) => settle?.(value) }
}

/**
 * 按按钮文本或无障碍标签查找页面中的按钮元素。
 * @param name 按钮显示文本或标签
 */
function buttonByName(name: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (node) =>
      node.textContent?.trim() === name ||
      node.getAttribute('aria-label') === name,
  )
}

/**
 * 点击指定名称的按钮并等待界面更新。
 * @param name 按钮显示文本或标签
 */
async function click(name: string): Promise<void> {
  const target = buttonByName(name)
  if (target === undefined) throw new Error(`找不到叫「${name}」的按钮`)
  target.click()
  await flushPromises()
}

/**
 * 切换指定名称勾选框的选中状态并等待界面更新。
 * @param name 勾选框标签文本
 */
async function toggleCheckbox(name: string): Promise<void> {
  const label = [...document.querySelectorAll('label')].find((node) =>
    node.textContent?.trim().includes(name),
  )
  const box = label?.querySelector('input[type="checkbox"]')
  if (!(box instanceof HTMLInputElement)) {
    throw new Error(`找不到叫「${name}」的勾选框`)
  }
  box.checked = !box.checked
  box.dispatchEvent(new Event('change', { bubbles: true }))
  await flushPromises()
}

/** 读取当前表格全部表头文本。 */
function headers(): string[] {
  return [...document.querySelectorAll('th')].map(
    (node) => node.textContent?.trim() ?? '',
  )
}

/** 读取当前表格首行全部单元格文本。 */
function firstRowCells(): string[] {
  const row = document.querySelector('tbody tr')
  return [...(row?.querySelectorAll('td') ?? [])].map(
    (node) => node.textContent?.trim() ?? '',
  )
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  document.body.innerHTML = ''
  vi.spyOn(hvac, 'getAcUnit').mockResolvedValue({
    id: 'a1',
    serial: 'K01',
    name: '空调K01',
    room: { id: 'r1', name: '制丝生产线' },
    workshop: { id: 'w1', name: '制丝车间' },
    created_at: '2026-08-12T00:00:00.000Z',
    updated_at: '2026-08-12T00:00:00.000Z',
  })
  vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([catalog()])
  vi.spyOn(hvac, 'listRawSamples').mockResolvedValue(page([]))
  vi.spyOn(hvac, 'getRawSeries').mockResolvedValue(series([]))
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

// 折线图占位组件配置
const STUBS = { DtLineChart: { template: '<div data-test="chart" />' } }

/** 挂载空调原始数据页面组件。 */
function render() {
  return mount(AcDataPage, {
    attachTo: document.body,
    global: { stubs: STUBS },
  })
}

/** 挂载页面并等待初始请求完成。 */
async function open() {
  const wrapper = render()
  await flushPromises()
  return wrapper
}

/** 表格展示相关测试。 */
describe('表格', () => {
  /** 验证表格列按目录定义动态生成。 */
  it('列来自目录：时刻 + 每个指标一列，加一个指标不用改页面', async () => {
    vi.mocked(hvac.listRawSamples).mockResolvedValue(
      page([sample('2026-08-12T02:55:00.000Z', 21.5)]),
    )
    await open()
    expect(headers()).toEqual([
      '时刻',
      '车间温度（℃）',
      '车间湿度（%）',
      '送风机频率（Hz）',
    ])
  })

  /** 验证缺失值展示为破折号而非零。 */
  it('null 渲染成破折号，不是 0', async () => {
    vi.mocked(hvac.listRawSamples).mockResolvedValue(
      page([sample('2026-08-12T02:55:00.000Z', 21.5)]),
    )
    await open()
    const cells = firstRowCells()
    expect(cells[1]).toBe('21.5')
    expect(cells[2]).toBe('—')
    expect(cells).not.toContain('0')
  })

  /** 验证进入页面时按默认时间区间查询首页数据。 */
  it('进页面就按默认区间取一页', async () => {
    await open()
    const query = vi.mocked(hvac.listRawSamples).mock.calls[0]?.[1]
    expect(query?.from).toMatch(/Z$/)
    expect(query?.to).toMatch(/Z$/)
    expect(query?.after).toBeUndefined()
  })

  /** 验证页头标题展示当前空调编号与名称以便区分多页签。 */
  it('顶栏展示当前空调编号、名称及所属车间房间', async () => {
    const wrapper = await open()
    expect(wrapper.get('h1').text()).toContain('K01')
    expect(wrapper.get('h1').text()).toContain('空调K01')
    expect(wrapper.text()).toContain('制丝车间')
    expect(wrapper.text()).toContain('制丝生产线')
  })

  /** 验证台账加载失败时退回通用标题且加载采样期间展示读取提示。 */
  it('台账获取失败时退回通用标题，且采样加载中给出明确读取文案', async () => {
    vi.mocked(hvac.getAcUnit).mockRejectedValueOnce(new Error('not found'))
    vi.mocked(hvac.listRawSamples).mockReturnValueOnce(
      new Promise(() => undefined),
    )
    const wrapper = await open()
    expect(wrapper.get('h1').text()).toBe('空调原始数据')
    expect(wrapper.text()).toContain('正在从现场能源管理系统读取数据')
  })
})

/** 游标翻页相关测试。 */
describe('游标翻页', () => {
  /** 验证无下一页时不显示加载更多按钮。 */
  it('有下一页才出「加载更多」', async () => {
    await open()
    expect(buttonByName('加载更多')).toBeUndefined()
  })

  /** 验证加载更多携带上一页游标并追加新记录。 */
  it('加载更多把上一页的 next 原样当 after 带回去，并把结果追加而不是替换', async () => {
    vi.mocked(hvac.listRawSamples)
      .mockResolvedValueOnce(
        page([sample('2026-08-12T02:55:00.000Z', 1)], 'CURSOR-1'),
      )
      .mockResolvedValueOnce(page([sample('2026-08-12T02:56:00.000Z', 2)]))
    await open()
    await click('加载更多')
    expect(vi.mocked(hvac.listRawSamples).mock.calls[1]?.[1]?.after).toBe(
      'CURSOR-1',
    )
    expect(document.querySelectorAll('tbody tr')).toHaveLength(2)
  })

  /** 验证加载完最后一页后隐藏加载更多按钮。 */
  it('取完最后一页就收起「加载更多」', async () => {
    vi.mocked(hvac.listRawSamples)
      .mockResolvedValueOnce(
        page([sample('2026-08-12T02:55:00.000Z', 1)], 'CURSOR-1'),
      )
      .mockResolvedValueOnce(page([sample('2026-08-12T02:56:00.000Z', 2)]))
    await open()
    await click('加载更多')
    expect(buttonByName('加载更多')).toBeUndefined()
  })
})

/** 错误提示与异常处理相关测试。 */
describe('失败的三条出路', () => {
  /** 验证未绑定数据源时提示前往绑定页面。 */
  it('还没绑数据源时给的是「去绑一个」，不是泛泛的「暂无数据」', async () => {
    vi.mocked(hvac.listRawSamples).mockRejectedValue(
      bizError(ERROR_CODES.bindingNotFound, '尚未绑定'),
    )
    await open()
    expect(document.body.textContent).toContain('尚未绑定数据源')
    expect(document.body.textContent).toContain('数据与达标')
  })

  /** 验证数据源不可用时提示不可用且不保留旧数据。 */
  it('外库不可用时明说取不到，既不叫「暂无数据」也不留旧值', async () => {
    vi.mocked(hvac.listRawSamples).mockResolvedValueOnce(
      page([sample('2026-08-12T02:55:00.000Z', 21.5)]),
    )
    const wrapper = await open()
    expect(document.body.textContent).toContain('21.5')

    vi.mocked(hvac.listRawSamples).mockRejectedValue(
      bizError(ERROR_CODES.sourceUnavailable, '外部数据源不可用'),
    )
    await click('近 1 小时')
    await flushPromises()
    expect(wrapper.text()).toContain('数据源暂不可用')
    expect(wrapper.text()).not.toContain('21.5')
    expect(wrapper.text()).not.toContain('暂无数据')
  })

  /** 验证时间区间无效时在区间控件处展示告警。 */
  it('区间不合法时说在区间控件上——那是用户唯一改得动的地方', async () => {
    vi.mocked(hvac.listRawSamples).mockRejectedValue(
      bizError(ERROR_CODES.timeRangeInvalid, '查询跨度超过 31 天'),
    )
    const wrapper = await open()
    const alerts = wrapper.findAll('[role="alert"]').map((node) => node.text())
    expect(alerts.join(' ')).toContain('查询跨度超过 31 天')
  })

  /** 验证目录加载失败时显示错误提示。 */
  it('目录取不回来时页面自己说清，不是空白一片', async () => {
    vi.mocked(hvac.listAcDatasets).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.text()).toContain('请求失败')
  })
})

/** 折线视图展示与筛选相关测试。 */
describe('折线', () => {
  /** 验证切换至折线视图时查询默认指标序列。 */
  it('切到折线视图后按目录里的默认指标取序列', async () => {
    await open()
    await click('折线')
    const query = vi.mocked(hvac.getRawSeries).mock.calls[0]?.[1]
    expect(query?.metrics).toEqual([
      'workshop_temp_avg',
      'workshop_humidity_avg',
    ])
  })

  /** 验证折线视图展示数据聚合周期。 */
  it('桶宽要显示出来，否则图上的疏密无从解释', async () => {
    vi.mocked(hvac.getRawSeries).mockResolvedValue(series([1, null, 2]))
    const wrapper = await open()
    await click('折线')
    expect(wrapper.text()).toContain('5 分钟')
  })

  /** 验证序列查询失败时展示不可用原因。 */
  it('序列取不回来时说出原因，不留着空图假装没数据', async () => {
    vi.mocked(hvac.getRawSeries).mockRejectedValue(
      bizError(ERROR_CODES.sourceUnavailable, '外部数据源不可用'),
    )
    const wrapper = await open()
    await click('折线')
    expect(wrapper.text()).toContain('数据源暂不可用')
  })

  /** 验证序列尚未返回时不展示聚合周期文案。 */
  it('桶宽还没回来时不显示一句「每点聚合 0 分钟」', async () => {
    vi.mocked(hvac.getRawSeries).mockReturnValue(new Promise(() => undefined))
    const wrapper = await open()
    await click('折线')
    expect(wrapper.text()).not.toContain('每点聚合')
  })

  /** 验证取消全部指标勾选后停止请求并提示选择指标。 */
  it('取消勾选到一条不剩时不再发请求，界面提示去勾选', async () => {
    const wrapper = await open()
    await click('折线')
    const before = vi.mocked(hvac.getRawSeries).mock.calls.length
    await toggleCheckbox('车间温度')
    await toggleCheckbox('车间湿度')
    expect(wrapper.text()).toContain('选择指标后即可查看')
    expect(vi.mocked(hvac.getRawSeries).mock.calls.length).toBe(before + 1)
  })
})

/** 请求竞态防护相关测试。 */
describe('竞态', () => {
  /** 验证连续切换区间时较晚返回的表格旧响应不会覆盖最新结果。 */
  it('连着换两次区间时，先发起那次的表格数据不许盖掉后一次的', async () => {
    const slow = deferred<CursorPage<RawSample>>()
    const fast = deferred<CursorPage<RawSample>>()
    vi.mocked(hvac.listRawSamples)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const wrapper = render()
    await flushPromises()
    await click('近 1 小时')

    fast.resolve(page([sample('2026-08-12T05:00:00.000Z', 88.25)]))
    await flushPromises()
    slow.resolve(page([sample('2026-08-12T00:00:00.000Z', 11.75)]))
    await flushPromises()

    expect(firstRowCells()[1]).toBe('88.25')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
  })

  /** 验证折线请求晚到时不会覆盖最新区间序列。 */
  it('折线那条同样各算各的序号，慢的一次不许盖掉新曲线', async () => {
    const slow = deferred<RawSeries>()
    const fast = deferred<RawSeries>()
    vi.mocked(hvac.getRawSeries)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const wrapper = render()
    await flushPromises()
    await click('折线')
    await click('近 1 小时')

    fast.resolve({ ...series([1]), interval_minutes: 7 })
    await flushPromises()
    slow.resolve({ ...series([2]), interval_minutes: 60 })
    await flushPromises()

    expect(wrapper.text()).toContain('7 分钟')
    expect(wrapper.text()).not.toContain('60 分钟')
  })
})

/** 视图呈现方式与数据集选择相关测试。 */
describe('呈现方式', () => {
  /** 验证视图切换结果持久化保存。 */
  it('记在本地，下次进页面还是上次那个', async () => {
    await open()
    await click('折线')
    expect(localStorage.getItem('dt.view-mode.hvac-ac-data')).toBe('chart')
  })

  /** 验证仅存在一个数据集时不显示选择器。 */
  it('只有一个数据集时不出数据集选择器——一个选项的下拉是噪声', async () => {
    const wrapper = await open()
    expect(wrapper.text()).not.toContain('数据集')
  })

  /** 验证存在多个数据集时显示选择器。 */
  it('有第二个数据集时才出选择器，页面不用改', async () => {
    vi.mocked(hvac.listAcDatasets).mockResolvedValue([
      catalog(),
      catalog('hourly', '小时数据'),
    ])
    const wrapper = await open()
    expect(wrapper.text()).toContain('数据集')
  })
})

/** 折线视图取数与切换相关测试。 */
describe('折线视图的取数', () => {
  /** 验证折线视图切换区间时不请求表格数据且切回后补齐。 */
  it('⚠ 折线视图下换区间不去拉表格那条，切回表格才补一次', async () => {
    await open()
    await click('折线')
    vi.mocked(hvac.listRawSamples).mockClear()
    await click('近 1 小时')
    expect(hvac.listRawSamples).not.toHaveBeenCalled()
    await click('表格')
    expect(hvac.listRawSamples).toHaveBeenCalledTimes(1)
  })

  /** 验证折线请求失败时展示原因并支持重试恢复。 */
  it('⚠ 序列取数的一般失败说出原因并给重试，不冒充「暂无数据」', async () => {
    vi.mocked(hvac.getRawSeries).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    await click('折线')
    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(false)
    vi.mocked(hvac.getRawSeries).mockResolvedValue(series([1]))
    await click('重试')
    expect(wrapper.find('[data-test="chart"]').exists()).toBe(true)
  })

  /** 验证切换数据集时同步更新默认勾选指标。 */
  it('换数据集时勾选改成新数据集的默认指标', async () => {
    const hourly = catalog('hourly', '小时数据')
    const metric = hourly.metrics[2]
    if (metric === undefined) throw new Error('fixture')
    vi.mocked(hvac.listAcDatasets).mockResolvedValue([
      catalog(),
      {
        ...hourly,
        metrics: [{ ...metric, is_charted_by_default: true }],
      },
    ])
    await open()
    await click('折线')
    const trigger = [...document.querySelectorAll('label')]
      .find((node) => node.textContent?.trim().startsWith('数据集'))
      ?.getAttribute('for')
    document
      .getElementById(trigger ?? '')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    ;[...document.querySelectorAll('[role="option"]')]
      .find((node) => node.textContent?.trim() === '小时数据')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    const query = vi.mocked(hvac.getRawSeries).mock.calls.at(-1)?.[1]
    expect(query?.metrics).toEqual(['fan_frequency'])
  })
})
