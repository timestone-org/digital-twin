/** @fileoverview 数据源列表头上的计数与分页器说的是同一个总数。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { CollectSource } from '@dt/contracts'
import { DtTag } from '@dt/ui'
import SourceListPanel from '@/pages/Collect/components/SourceListPanel.vue'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

/**
 * 构造指定序号的测试数据源对象。
 * @param index 数据源序号
 */
function source(index: number): CollectSource {
  return {
    id: `s${index}`,
    name: `源 ${index}`,
    code: `src_${index}`,
    description: null,
    protocol: 'opcua',
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 0,
    runtime: {
      state: 'online',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: null,
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/** 验证列表头部计数徽标显示总条数而非当前页条数。 */
it('计数徽标给总数，不是本页条数', () => {
  const wrapper = mount(SourceListPanel, {
    props: {
      protocol: 'opcua',
      sources: Array.from({ length: 100 }, (_, index) => source(index)),
      total: 230,
      size: 100,
      page: 1,
      loading: false,
      error: null,
      activeId: null,
    },
  })
  expect(wrapper.findAllComponents(DtTag)[0]?.text()).toBe('230')
})

/** 验证数据源卡片中名称独占首行、状态徽标位于独立行，避免窄栏下挤压截断名称。 */
it('数据源名称与状态徽标分行排布，窄栏下名称不被停用双徽标挤压', () => {
  const disabledSource: CollectSource = {
    ...source(1),
    name: '阜阳烟厂 · KEPSERVER',
    is_enabled: false,
    runtime: {
      state: 'offline',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: null,
      updated_at: '2026-08-01T00:00:00.000Z',
    },
  }
  const wrapper = mount(SourceListPanel, {
    props: {
      protocol: 'opcua',
      sources: [disabledSource],
      total: 1,
      size: 100,
      page: 1,
      loading: false,
      error: null,
      activeId: disabledSource.id,
    },
  })
  const nameRow = wrapper.get('[data-test="source-name-row"]')
  const statusRow = wrapper.get('[data-test="source-status-row"]')
  expect(nameRow.text()).toContain('阜阳烟厂 · KEPSERVER')
  expect(nameRow.findAllComponents(DtTag)).toHaveLength(0)
  expect(statusRow.text()).toContain('已停用')
  expect(statusRow.text()).toContain('上次已断开')
})
