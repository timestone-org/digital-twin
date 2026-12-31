/** @fileoverview 计划开机组合选择器组件的加载、排序提交与异常处理单元测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TransportError } from '@/api/client'
import * as locationCatalog from '@/features/hvac/locationCatalog'
import PlanCombination from '@/features/hvac/PlanCombination.vue'

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证 PlanCombination 组件的交互与状态流转。 */
describe('PlanCombination', () => {
  /** 验证展开加载机组、多选排序后发出 add 事件并恢复收起态。 */
  it('展开读取房间机组、勾选排序后发出 add 事件并重置收起', async () => {
    vi.spyOn(locationCatalog, 'listRoomUnits').mockResolvedValue([
      {
        id: 'u-2',
        serial: 'K02',
        name: '二号机组',
        room: { id: 'r-1', name: '1号房' },
        workshop: { id: 'w-1', name: '东车间' },
        created_at: '',
        updated_at: '',
      },
      {
        id: 'u-1',
        serial: 'K01',
        name: 'K01',
        room: { id: 'r-1', name: '1号房' },
        workshop: { id: 'w-1', name: '东车间' },
        created_at: '',
        updated_at: '',
      },
    ])

    const wrapper = mount(PlanCombination, { props: { roomId: 'r-1' } })
    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('K02 · 二号机组')
    expect(wrapper.text()).toContain('K01')

    const boxes = wrapper.findAll('input[type="checkbox"]')
    await boxes[0]?.setValue(true)
    await boxes[1]?.setValue(true)
    await boxes[0]?.setValue(false)
    await boxes[0]?.setValue(true)

    const addBtn = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('加入组合'))
    await addBtn?.trigger('click')
    expect(wrapper.emitted('add')?.[0]).toEqual([['K01', 'K02']])
    expect(wrapper.find('fieldset').exists()).toBe(false)
  })

  /** 验证空房间提示、加载失败重试与手动收起行为。 */
  it('覆盖空房间、加载失败重试与手动收起路径', async () => {
    const spy = vi
      .spyOn(locationCatalog, 'listRoomUnits')
      .mockRejectedValueOnce(new TransportError(504, '接口超时'))
      .mockResolvedValueOnce([])

    const wrapper = mount(PlanCombination, { props: { roomId: 'r-2' } })
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('接口超时')

    const retry = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('重试'))
    await retry?.trigger('click')
    await flushPromises()
    expect(spy).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('当前房间暂无空调。')

    const collapse = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('收起'))
    await collapse?.trigger('click')
    expect(wrapper.find('fieldset').exists()).toBe(false)
  })
})
