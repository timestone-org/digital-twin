/** @fileoverview 点位选择弹窗契约测试，覆盖打开关闭、数据源筛选、分页总数、选中、智能检索与副标题展示。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { Page, PointMatchesOut } from '@dt/contracts'

import * as collectApi from '@/api/collect'
import * as searchApi from '@/api/collectSearch'
import * as client from '@/api/client'
import { DtModal, DtSwitch } from '@dt/ui'
import type { CollectPoint, CollectSource } from '@dt/contracts'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'

/**
 * 构造采集点位测试数据。
 * @param code 点位编码
 * @param sourceId 所属数据源标识
 */
function point(code: string, sourceId = 's1'): CollectPoint {
  return {
    id: code,
    source_id: sourceId,
    node_key: `${sourceId}:${code}`,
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
 * 构造采集数据源测试数据。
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

/**
 * 构造分页响应测试数据。
 * @param items 当前页数据项
 * @param total 总条数
 */
function page<T>(items: T[], total = items.length): Page<T> {
  return { items, total, page: 1, size: 50 }
}

/**
 * 挂载点位选择弹窗组件。
 * @param open 弹窗初始打开状态
 */
function mountDialog(open: boolean) {
  return mount(PointPickerDialog, {
    props: { modelValue: open, fieldKey: 'value' },
    global: { stubs: { Teleport: true } },
  })
}

/** 打开弹窗并等待初始数据加载完成。 */
async function opened() {
  const wrapper = mountDialog(false)
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([point('temp')]))
  vi.spyOn(collectApi, 'listSources').mockResolvedValue(
    page([source(), source({ id: 's2', name: '二号线', code: 'plant2' })]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 弹窗打开与关闭契约。 */
describe('打开与关闭', () => {
  /** 验证弹窗关闭时不发起点位和数据源请求。 */
  it('关着的时候不去搜', () => {
    mountDialog(false)

    expect(collectApi.listPoints).not.toHaveBeenCalled()
    expect(collectApi.listSources).not.toHaveBeenCalled()
  })

  /** 验证弹窗打开时查询并展示点位结果。 */
  it('打开时搜一次并列出结果', async () => {
    const wrapper = await opened()

    expect(collectApi.listPoints).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('点位 temp')
  })

  /** 验证未叠加时使用常规弹窗层级。 */
  it('不叠在别的弹窗上时就用普通层级', async () => {
    const wrapper = await opened()

    expect(wrapper.find('.dt-modal--modal').exists()).toBe(true)
  })

  /** 验证弹窗副标题包含目标槽位键。 */
  it('弹窗标题里带上正在绑的槽键', async () => {
    const wrapper = await opened()

    expect(wrapper.text()).toContain('value')
  })

  /** 验证无匹配结果时显示空态提示。 */
  it('一个都没搜到时给空态而不是空白', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([]))
    const wrapper = await opened()

    expect(wrapper.text()).toContain('没有匹配的点位')
  })

  /** 验证点位查询失败时显示错误提示。 */
  it('搜失败时把原因显示出来', async () => {
    vi.spyOn(collectApi, 'listPoints').mockRejectedValue(new Error('炸了'))
    const wrapper = await opened()

    expect(wrapper.text()).toContain('请求失败')
  })
})

/** 按数据源筛选点位契约。 */
describe('按数据源筛', () => {
  /**
   * 展开数据源下拉框并选中指定下标选项。
   * @param wrapper 弹窗挂载包装器
   * @param index 目标选项下标
   */
  async function chooseSource(
    wrapper: Awaited<ReturnType<typeof opened>>,
    index: number,
  ): Promise<void> {
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()
    const options = wrapper.findAll('.dt-select-menu__item')
    options[index]?.element.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flushPromises()
  }

  /** 验证打开时加载数据源清单并展示协议信息。 */
  it('打开时把数据源清单一起拉来，档位上带它跑的协议', async () => {
    const wrapper = await opened()
    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()

    expect(collectApi.listSources).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('一号车间 PLC · OPC UA')
  })

  /** 验证切换数据源后携带数据源标识重新查询点位。 */
  it('换一个数据源就重搜，且这一次带上了它的 id', async () => {
    const wrapper = await opened()

    await chooseSource(wrapper, 2)

    expect(
      vi.mocked(collectApi.listPoints).mock.calls.at(-1)?.[0],
    ).toMatchObject({ sourceId: 's2' })
  })

  /** 验证切回全部数据源时省略数据源筛选参数。 */
  it('挑回「全部数据源」时不带 source_id，而不是带一个空串', async () => {
    const wrapper = await opened()

    await chooseSource(wrapper, 2)
    await chooseSource(wrapper, 0)

    expect(
      vi.mocked(collectApi.listPoints).mock.calls.at(-1)?.[0]?.sourceId,
    ).toBeUndefined()
  })

  /** 验证点位结果行展示所属数据源名称。 */
  it('结果行上标出这个点位归哪个数据源', async () => {
    const wrapper = await opened()

    expect(wrapper.get('.dt-pick__item').text()).toContain('一号车间 PLC')
  })

  /** 验证数据源清单失败时仍支持搜索和选择点位。 */
  it('数据源清单取不到也照样挑得到点位，只是说清仍可搜索点位', async () => {
    vi.spyOn(collectApi, 'listSources').mockRejectedValue(new Error('炸了'))
    const wrapper = await opened()

    expect(wrapper.text()).toContain('仍可搜索点位')
    expect(wrapper.text()).toContain('点位 temp')
  })
})

/** 分页总数提示契约。 */
describe('列不全时把总数说出来', () => {
  /** 验证总数超过当前页条数时显示总点位数。 */
  it('总数比这一页多就摆出来一句', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue(
      page([point('temp')], 120),
    )
    const wrapper = await opened()

    expect(wrapper.text()).toContain('共 120 个点位')
  })

  /** 验证当前页已列全所有点位时不显示截断提示。 */
  it('列全了就不摆这一句', async () => {
    const wrapper = await opened()

    expect(wrapper.text()).not.toContain('只列出前')
  })
})

/** 点位选中与取消契约。 */
describe('选中', () => {
  /** 验证点击点位项抛出选中点位并关闭弹窗。 */
  it('点一个点位抛出它并关掉弹窗', async () => {
    const wrapper = await opened()

    await wrapper.find('.dt-pick__item').trigger('click')

    expect(wrapper.emitted('pick')?.[0]?.[0]).toMatchObject({
      node_key: 's1:temp',
    })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  /** 验证点击取消按钮关闭弹窗。 */
  it('取消键关掉弹窗', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((item) => item.text().trim() === '取消')
      ?.trigger('click')

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })
})

/** 点位智能检索与候选扩展契约。 */
describe('智能检索', () => {
  /** 构造单条智能检索候选响应。 */
  function matches(): PointMatchesOut {
    return {
      items: [
        {
          id: 'temp',
          node_key: 's1:temp',
          code: 'temp',
          name: '余热水箱测温',
          source_id: 's1',
          source_name: '能源站',
          source_protocol: 'modbus_tcp',
          description: '余热回收水箱温度',
          unit: '℃',
          is_enabled: true,
          is_exact: true,
          score: 1,
        },
      ],
      mode: 'hybrid' as const,
      pending_count: 0,
    }
  }

  /**
   * 构造指定数量的点位智能检索候选响应。
   * @param count 候选点位数量
   */
  function manyMatches(count: number): PointMatchesOut {
    const result = matches()
    const first = result.items[0]
    if (!first) throw new Error('缺少候选假件')
    result.items = Array.from({ length: count }, (_, index) => ({
      ...first,
      id: `temp-${index}`,
      node_key: `s1:temp-${index}`,
      code: `temp-${index}`,
    }))
    return result
  }

  /**
   * 输入搜索词并回车提交智能检索。
   * @param wrapper 弹窗挂载包装器
   */
  async function submitSearch(wrapper: Awaited<ReturnType<typeof opened>>) {
    await wrapper.get('input[aria-label="搜索点位"]').setValue('水箱温度')
    await wrapper
      .get('input[aria-label="搜索点位"]')
      .trigger('keydown', { key: 'Enter' })
    await flushPromises()
  }

  /**
   * 查找显示更多候选的按钮。
   * @param wrapper 弹窗挂载包装器
   */
  function moreButton(wrapper: Awaited<ReturnType<typeof opened>>) {
    return wrapper
      .findAll('button')
      .find((button) => button.text() === '显示更多')
  }

  /** 验证首批请求并展示二十个相关性候选。 */
  it('首批请求并展示20个相关性候选', async () => {
    const request = vi
      .spyOn(client, 'requestData')
      .mockResolvedValue(manyMatches(20))
    const wrapper = await opened()
    await submitSearch(wrapper)

    expect(request).toHaveBeenCalledWith(
      '/collect-point-matches',
      expect.objectContaining({
        query: { q: '水箱温度', source_id: undefined, limit: 20 },
      }),
    )
    expect(wrapper.findAll('.dt-pick__item')).toHaveLength(20)
    expect(wrapper.text()).toContain('已显示 20 个相关点位')
    expect(moreButton(wrapper)).toBeDefined()
    wrapper.unmount()
  })

  /** 验证点击显示更多可扩展候选数量并选中新增候选。 */
  it('显示更多扩展到40个，首批以外的候选可核对身份后选中', async () => {
    const request = vi
      .spyOn(client, 'requestData')
      .mockResolvedValueOnce(manyMatches(20))
      .mockResolvedValueOnce(manyMatches(40))
    const wrapper = await opened()
    await submitSearch(wrapper)
    await moreButton(wrapper)?.trigger('click')
    await flushPromises()

    expect(request).toHaveBeenLastCalledWith(
      '/collect-point-matches',
      expect.objectContaining({
        query: { q: '水箱温度', source_id: undefined, limit: 40 },
      }),
    )
    expect(wrapper.findAll('.dt-pick__item')).toHaveLength(40)
    expect(wrapper.text()).toContain('已显示 40 个相关点位')
    vi.mocked(collectApi.listPoints).mockResolvedValue(page([point('temp-39')]))
    await wrapper.findAll('.dt-pick__item').at(-1)?.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('pick')?.[0]?.[0]).toEqual(point('temp-39'))
    wrapper.unmount()
  })

  /** 验证候选数量未达分页门槛时隐藏显示更多按钮。 */
  it.each([0, 7])('只有%d个候选时不显示更多按钮', async (count) => {
    vi.spyOn(client, 'requestData').mockResolvedValue(manyMatches(count))
    const wrapper = await opened()
    await submitSearch(wrapper)
    expect(moreButton(wrapper)).toBeUndefined()
    if (count === 0) expect(wrapper.text()).toContain('没有匹配的点位')
    else expect(wrapper.findAll('.dt-pick__item')).toHaveLength(count)
    wrapper.unmount()
  })

  /** 验证扩展失败时保留既有候选并支持再次加载。 */
  it('扩展失败保留候选并显示错误，再次点击可继续加载', async () => {
    vi.spyOn(client, 'requestData')
      .mockResolvedValueOnce(manyMatches(20))
      .mockRejectedValueOnce(new Error('断网'))
      .mockResolvedValueOnce(manyMatches(40))
    const wrapper = await opened()
    await submitSearch(wrapper)
    await moreButton(wrapper)?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.findAll('.dt-pick__item')).toHaveLength(20)
    await moreButton(wrapper)?.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.dt-pick__item')).toHaveLength(40)
    expect(wrapper.text()).not.toContain('请求失败')
    wrapper.unmount()
  })

  /** 验证达到显示上限时提示缩小范围并隐藏更多按钮。 */
  it('达到100个显示上限时说明缩小范围并隐藏更多按钮', async () => {
    const request = vi.spyOn(client, 'requestData')
    for (const count of [20, 40, 60, 80, 100])
      request.mockResolvedValueOnce(manyMatches(count))
    const wrapper = await opened()
    await submitSearch(wrapper)
    for (let index = 0; index < 4; index += 1) {
      await moreButton(wrapper)?.trigger('click')
      await flushPromises()
    }
    expect(wrapper.findAll('.dt-pick__item')).toHaveLength(100)
    expect(wrapper.text()).toContain('已达显示上限')
    expect(moreButton(wrapper)).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证自然语言检索展示候选信息并回填完整点位。 */
  it('输入自然语言并回车，展示候选信息，选中后回填完整的真实点位', async () => {
    const search = vi
      .spyOn(searchApi, 'searchCollectPoints')
      .mockResolvedValue(matches())
    const wrapper = await opened()
    await wrapper
      .get('input[aria-label="搜索点位"]')
      .setValue('  余热回收水箱温度  ')
    await wrapper
      .get('input[aria-label="搜索点位"]')
      .trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(search).toHaveBeenCalledWith(
      '余热回收水箱温度',
      undefined,
      expect.any(AbortSignal),
      20,
    )
    expect(wrapper.text()).toContain('已结合语义与关键词检索')
    expect(wrapper.get('.dt-pick__item').text()).toContain('能源站')
    expect(wrapper.get('.dt-pick__item').text()).toContain('余热回收水箱温度')
    expect(wrapper.get('.dt-pick__item').text()).toContain('℃')
    expect(wrapper.get('.dt-pick__item').text()).toContain('精确匹配')
    await wrapper.get('.dt-pick__item').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('pick')?.[0]?.[0]).toEqual(point('temp'))
    wrapper.unmount()
  })

  /** 验证降级原因展示及关闭智能检索后切换回普通查询。 */
  it('点击搜索展示降级原因，关闭智能检索后恢复名称编码查询', async () => {
    vi.spyOn(searchApi, 'searchCollectPoints').mockResolvedValue({
      ...matches(),
      mode: 'keyword',
      note: '语义检索暂不可用，本次仅按关键词查找',
      pending_count: 2,
    })
    const wrapper = await opened()
    await wrapper.get('input[aria-label="搜索点位"]').setValue('水箱温度')
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '搜索')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('语义检索暂不可用')
    expect(wrapper.text()).toContain('本次按关键词检索')
    wrapper.getComponent(DtSwitch).vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(collectApi.listPoints).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '水箱温度' }),
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).not.toContain('语义检索暂不可用')
    wrapper.unmount()
  })
})

/** 弹窗副标题展示契约。 */
describe('副标题', () => {
  /** 验证提供可读标签时副标题优先使用标签。 */
  it('给了行名就用行名，不把内部字段键摆给用户看', async () => {
    const wrapper = mount(PointPickerDialog, {
      props: {
        modelValue: true,
        fieldKey: 'nodeValues[0].value',
        label: '余热源A · 输入能量',
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('description')).toBe(
      '余热源A · 输入能量',
    )
    wrapper.unmount()
  })

  /** 验证未提供可读标签时副标题回退为字段键。 */
  it('没给行名时退回字段键', async () => {
    const wrapper = await opened()

    expect(wrapper.getComponent(DtModal).props('description')).toBe('value')
    wrapper.unmount()
  })
})
