/** @fileoverview 无 AI 环境下点位选择弹窗的关键词检索、结果扩展与绑定契约测试。 */
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { PointMatchOut } from '@dt/contracts'
import * as client from '@/api/client'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'

vi.mock(import('@/config/app'), async (original) => ({
  ...(await original()),
  AI_ENABLED: false,
}))

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 构造单条点位检索候选测试数据。
 * @param id 点位标识
 */
function match(id: string): PointMatchOut {
  return {
    id,
    code: id,
    name: '送风温度',
    description: '北车间温控',
    source_id: 'plant',
    source_name: '一号线',
    source_protocol: 'opcua',
    node_key: 'plant:' + id,
    is_enabled: true,
    is_exact: true,
    unit: '℃',
    score: 1,
  }
}

/** 验证无 AI 时隐藏智能选项并仅使用关键词检索完成绑定。 */
it('不出现智能选项，仅向平台请求关键词候选并按稳定身份回填', async () => {
  const matches = Array.from({ length: 20 }, (_, i) =>
    match('item-' + String(i)),
  )
  const selected = {
    ...match('temp'),
    address: 'ns=2;s=temp',
    data_type: 'float',
  }
  const request = vi
    .spyOn(client, 'requestData')
    .mockImplementation((path, options) => {
      if (path === '/collect-sources')
        return Promise.resolve({ items: [], page: 1, size: 200, total: 0 })
      if (path === '/collect-points')
        return Promise.resolve({
          items: [selected],
          page: 1,
          size: 50,
          total: 1,
        })
      if (path === '/collect-point-matches')
        return Promise.resolve({
          mode: 'keyword',
          pending_count: 0,
          note: null,
          items:
            options?.query?.limit === 20
              ? matches
              : [...matches, match('temp')],
        })
      throw new Error('意外请求 ' + path)
    })
  const w = mount(PointPickerDialog, {
    props: { modelValue: false, fieldKey: 'value' },
    global: { stubs: { Teleport: true } },
  })
  try {
    await w.setProps({ modelValue: true })
    await flushPromises()
    expect(w.text()).not.toMatch(/智能检索|语义检索|知识库|嵌入模型/)
    const input = w.get('input[aria-label="搜索点位"]')
    expect(input.attributes('placeholder')).toContain('编码')
    await input.setValue('北车间')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(w.findAll('.dt-pick__item')).toHaveLength(20)
    const more = w.findAll('button').find((b) => b.text() === '显示更多')
    expect(more).toBeDefined()
    await more?.trigger('click')
    await flushPromises()
    expect(request).toHaveBeenLastCalledWith(
      '/collect-point-matches',
      expect.objectContaining({
        query: expect.objectContaining({
          q: '北车间',
          limit: 40,
          semantic: false,
        }),
      }),
    )
    expect(w.text()).not.toMatch(/智能检索|语义检索|知识库|嵌入模型/)
    await w.findAll('.dt-pick__item').at(-1)?.trigger('click')
    await flushPromises()
    expect(w.emitted('pick')?.[0]?.[0]).toMatchObject({
      node_key: 'plant:temp',
    })
    expect(request.mock.calls.map(([p]) => p)).toEqual(
      expect.arrayContaining([
        '/collect-sources',
        '/collect-points',
        '/collect-point-matches',
      ]),
    )
  } finally {
    w.unmount()
  }
})
