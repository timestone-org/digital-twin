/** @fileoverview 已建点位索引的分页、降级与取消。 */
import { defineComponent } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { CollectPoint } from '@dt/contracts'
import * as collectApi from '@/api/collect'
import { useBrowseTaken } from '@/pages/Collect/scripts/useBrowseTaken'

/**
 * 构造测试用点位对象。
 * @param code 点位编码
 */
function point(code: string): CollectPoint {
  return {
    id: code,
    source_id: 's1',
    node_key: `s1:${code}`,
    code,
    name: code,
    address: `ns=2;s=${code}`,
    data_type: 'float',
    unit: null,
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
  }
}

/** 挂载使用已建点位索引的测试组件。 */
function render() {
  return mount(
    defineComponent({
      /** 加载并返回已建点位地址与编码集合。 */
      setup() {
        const taken = useBrowseTaken(() => 's1')
        void taken.load()
        return taken
      },
      template:
        '<p>{{ [...addresses].join(",") }}|{{ [...codes].join(",") }}</p>',
    }),
  )
}

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

/** 验证已建点位索引的分页加载、失败降级与卸载取消行为。 */
describe('已建点位索引', () => {
  /** 验证读完全部分页后才输出完整地址与编码集合。 */
  it('读完所有分页后才发布完整地址与编码集合', async () => {
    vi.spyOn(collectApi, 'listPoints')
      .mockResolvedValueOnce({
        items: [point('a')],
        page: 1,
        size: 100,
        total: 2,
      })
      .mockResolvedValueOnce({
        items: [point('b')],
        page: 2,
        size: 100,
        total: 2,
      })
    const wrapper = render()
    await flushPromises()
    expect(wrapper.text()).toBe('ns=2;s=a,ns=2;s=b|a,b')
    expect(collectApi.listPoints).toHaveBeenLastCalledWith(
      { sourceId: 's1', page: 2, size: 100 },
      expect.any(AbortSignal),
    )
  })

  /** 验证加载失败时保持空索引而不阻断浏览。 */
  it('读取失败留下空索引，浏览本身仍可继续', async () => {
    vi.spyOn(collectApi, 'listPoints').mockRejectedValue(new Error('读取失败'))
    const wrapper = render()
    await flushPromises()
    expect(wrapper.text()).toBe('|')
  })

  /** 验证卸载组件时会中止未完成的点位查询请求。 */
  it('卸载后中止未完成的已有点位请求', () => {
    let requested: AbortSignal | undefined
    vi.spyOn(collectApi, 'listPoints').mockImplementation((_query, signal) => {
      requested = signal
      return new Promise(() => {})
    })
    const wrapper = render()
    expect(requested?.aborted).toBe(false)
    wrapper.unmount()
    expect(requested?.aborted).toBe(true)
  })
})
