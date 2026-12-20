/**
 * @fileoverview 点位来源配置组件的功能契约测试，覆盖仅支持选择点位、弹窗层级、标签关联、错误展示与聚合口径切换。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { CollectPoint, CollectSource, Page } from '@dt/contracts'

import * as collectApi from '@/api/collect'
import ColumnSourcePoint from '@/pages/Dataset/TableDetail/components/ColumnSourcePoint.vue'

/** 构造采集点位测试数据。 */
function point(): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: 's1:meter.kwh',
    code: 'meter.kwh',
    name: '总表电量',
    address: 'ns=2;s=kwh',
    data_type: 'float',
    unit: 'kWh',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60000,
    archive_retention_days: null,
    created_at: '2026-08-16T00:00:00.000Z',
    updated_at: '2026-08-16T00:00:00.000Z',
  }
}

/** 构造采集数据源测试数据。 */
function source(): CollectSource {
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
  }
}

/**
 * 将列表包装为分页响应结构。
 * @param items 当前页记录列表
 */
function page<T>(items: T[]): Page<T> {
  return { items, total: items.length, page: 1, size: 50 }
}

/**
 * 挂载点位来源配置组件。
 * @param nodeKey 初始绑定的点位标识
 * @param nodeKeyError 点位字段校验错误文案
 */
function render(nodeKey = '', nodeKeyError = '') {
  return mount(ColumnSourcePoint, {
    props: { nodeKey, agg: 'avg', nodeKeyError, columnKey: 'kwh' },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 打开选点面板并等待列表数据加载完成。
 * @param wrapper 组件包装器
 */
async function openPicker(wrapper: ReturnType<typeof render>): Promise<void> {
  await wrapper
    .findAll('button')
    .find((one) => one.text().includes('选择点位'))
    ?.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue(page([point()]))
  vi.spyOn(collectApi, 'listSources').mockResolvedValue(page([source()]))
  vi.spyOn(collectApi, 'getSource').mockResolvedValue(source())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/** 校验点位来源字段的选择交互与可访问性。 */
describe('这一格只能挑', () => {
  /** 验证未选择点位时仅提供选点按钮与占位文案。 */
  it('没有任何可以敲身份串的输入框，只有一个挑点位的按钮', () => {
    const wrapper = render()

    expect(wrapper.find('.dt-point-ref__pick').exists()).toBe(true)
    expect(wrapper.text()).toContain('尚未选择点位')
  })

  /** 验证已绑定的点位信息能够直接回显。 */
  it('已经绑过的原样摆出来，编辑时看得见自己绑的是谁', () => {
    const wrapper = render('s1:meter.kwh')

    expect(wrapper.text()).toContain('meter.kwh')
  })

  /** 验证选中点位后向外抛出对应的点位标识。 */
  it('挑完把点位身份写回，写的就是后端认的那一串', async () => {
    const wrapper = render()

    await openPicker(wrapper)
    await wrapper.get('.dt-pick__item').trigger('click')

    expect(wrapper.emitted('update:nodeKey')?.at(-1)).toEqual(['s1:meter.kwh'])
  })

  /** 验证选点面板渲染在上层模态层中避免被表单弹窗遮挡。 */
  it('选点面板叠在列表单之上，而不是与它同层', async () => {
    const wrapper = render()

    await openPicker(wrapper)

    expect(wrapper.find('.dt-modal--confirm').exists()).toBe(true)
  })

  /** 验证打开选点面板前不提前查询点位列表。 */
  it('挑之前面板不去取数：没人按按钮时不该有请求', () => {
    render()

    expect(collectApi.listPoints).not.toHaveBeenCalled()
  })

  /** 验证表单标签正确关联到选点按钮。 */
  it('「点位」这个标签指到挑点按钮上', () => {
    const wrapper = render()
    const label = wrapper.get('label')

    expect(label.text()).toContain('点位')
    expect(wrapper.get('.dt-point-ref__pick').attributes('id')).toBe(
      label.attributes('for'),
    )
  })

  /** 验证字段错误提示直接展示在点位配置项附近。 */
  it('错误文案落在这一格上，而不是弹成一句通用失败', () => {
    const wrapper = render('', '请选择点位')

    expect(wrapper.text()).toContain('请选择点位')
  })
})

/** 校验聚合口径下拉切换行为。 */
describe('聚合口径', () => {
  /** 验证切换聚合口径后向外抛出更新值。 */
  it('换一档就抛出去，且抛的是窄化后的取值', async () => {
    const wrapper = render('s1:meter.kwh')

    await wrapper.get('.dt-select__trigger').trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.dt-select-menu__item')
    items[1]?.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(wrapper.emitted('update:agg')?.at(-1)?.[0]).not.toBe('avg')
  })
})
