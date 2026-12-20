/** @fileoverview 点位引用展示字段契约测试，覆盖已绑名称展示、查询失败回退、非 UUID 前缀、空值与切换点位。 */
import type { CollectPoint, CollectSource } from '@dt/contracts'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as collect from '@/api/collect'
import PointRefField from '@/components/binding/PointRefField.vue'

const SOURCE_ID = '01a1bfe5-0000-7000-8000-000000000001' // 示例数据源标识
const NODE_KEY = `${SOURCE_ID}:running` // 示例点位身份键

/**
 * 构造采集点位测试数据。
 * @param over 需要覆盖的点位字段
 */
function point(over: Partial<CollectPoint> = {}): CollectPoint {
  return {
    id: 'p1',
    source_id: SOURCE_ID,
    node_key: NODE_KEY,
    code: 'running',
    name: 'Running',
    address: 'ns=2;s=Running',
    data_type: 'bool',
    unit: null,
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: false,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

beforeEach(() => {
  vi.spyOn(collect, 'listPoints').mockResolvedValue({
    items: [point({ id: 'p0', node_key: `${SOURCE_ID}:running2` }), point()],
    page: 1,
    size: 200,
    total: 2,
  })
  vi.spyOn(collect, 'getSource').mockResolvedValue({
    id: SOURCE_ID,
    name: '审计模拟工厂',
  } as CollectSource)
})

/** 点位引用展示行为契约。 */
describe('PointRefField · 点位显示', () => {
  /** 验证已绑点位展示名称与数据源并在悬停保留完整标识。 */
  it('已绑点位显示点位名与数据源，全串放进悬停', async () => {
    const wrapper = mount(PointRefField, { props: { nodeKey: NODE_KEY } })
    await flushPromises()

    const value = wrapper.get('.dt-point-ref__value')
    expect(value.text()).toBe('Running · 审计模拟工厂')
    expect(value.attributes('title')).toBe(NODE_KEY)
    expect(collect.listPoints).toHaveBeenCalledWith(
      { sourceId: SOURCE_ID, q: 'running', page: 1, size: 200 },
      expect.any(AbortSignal),
    )
  })

  /** 验证查询失败时隐藏 UUID 前缀并仅展示点位编码。 */
  it('查不到这个点位时隐藏 36 位 UUID 数据源前缀只显示编码，完整身份留在悬停里', async () => {
    vi.mocked(collect.listPoints).mockRejectedValueOnce(new Error('断网'))
    const wrapper = mount(PointRefField, { props: { nodeKey: NODE_KEY } })
    await flushPromises()

    const value = wrapper.get('.dt-point-ref__value')
    expect(value.text()).toBe('running')
    expect(value.attributes('title')).toBe(NODE_KEY)
  })

  /** 验证非 UUID 前缀或无冒号身份串保持原样展示。 */
  it('非 UUID 数据源前缀与无冒号身份串保持完整展示', async () => {
    vi.mocked(collect.listPoints).mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(PointRefField, {
      props: { nodeKey: 'plc1:temp_in' },
    })
    await flushPromises()

    expect(wrapper.get('.dt-point-ref__value').text()).toBe('plc1:temp_in')
  })

  /** 验证未选择点位时不发起查询请求。 */
  it('没挑点位时不发请求', async () => {
    const wrapper = mount(PointRefField, { props: { nodeKey: '' } })
    await flushPromises()

    expect(wrapper.text()).toContain('尚未选择点位')
    expect(collect.listPoints).not.toHaveBeenCalled()
  })

  /** 验证切换点位时清除上一个点位的展示名称。 */
  it('换点位时丢掉上一个点位的名字', async () => {
    const wrapper = mount(PointRefField, { props: { nodeKey: NODE_KEY } })
    await flushPromises()
    vi.mocked(collect.listPoints).mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    await wrapper.setProps({ nodeKey: `${SOURCE_ID}:other` })
    await flushPromises()

    const value = wrapper.get('.dt-point-ref__value')
    expect(value.text()).toBe('other')
    expect(value.attributes('title')).toBe(`${SOURCE_ID}:other`)
  })
})
