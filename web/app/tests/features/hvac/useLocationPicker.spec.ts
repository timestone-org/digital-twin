/** @fileoverview 车间与房间级联选择组合式函数的状态联动与错误处理单元测试。 */
import { defineComponent, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page, Room, Workshop } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import {
  useLocationPicker,
  type LocationPicker,
} from '@/features/hvac/useLocationPicker'

/**
 * 构造测试用车间数据。
 * @param id 车间标识
 * @param name 车间名称
 */
function workshop(id: string, name: string): Workshop {
  return {
    id,
    name,
    room_count: 1,
    ac_unit_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

/**
 * 构造测试用房间数据。
 * @param id 房间标识
 * @param workshopId 所属车间标识
 */
function room(id: string, workshopId: string): Room {
  return {
    id,
    name: `房 ${id}`,
    workshop: { id: workshopId, name: `车间 ${workshopId}` },
    ac_unit_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

/**
 * 将列表包装为单页响应结构。
 * @param items 当前页数据项
 */
function onePage<T>(items: T[]): Page<T> {
  return { items, page: 1, size: 200, total: items.length }
}

/**
 * 在宿主组件中挂载并返回位置选择器实例。
 * @param placeholder 下拉选项的占位文案
 */
function mountPicker(placeholder?: string): LocationPicker {
  let picker: LocationPicker | null = null
  const Host = defineComponent({
    /** 初始化并暴露待测位置选择器实例。 */
    setup() {
      picker = useLocationPicker(placeholder)
      return () => null
    },
  })
  mount(Host)
  if (picker === null) throw new Error('picker 未初始化')
  return picker
}

beforeEach(() => {
  vi.spyOn(hvac, 'listWorkshops').mockResolvedValue(
    onePage([workshop('w1', '一车间'), workshop('w2', '二车间')]),
  )
  vi.spyOn(hvac, 'listRooms').mockImplementation((query = {}) =>
    Promise.resolve(
      onePage(
        query.workshop_id === 'w1'
          ? [room('r1', 'w1'), room('r2', 'w1')]
          : [room('r9', 'w2')],
      ),
    ),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证 useLocationPicker 的级联加载、状态同步与异常边界。 */
describe('useLocationPicker', () => {
  /** 验证选定车间后才加载对应房间列表。 */
  it('选了车间才去拉它的房间', async () => {
    const picker = mountPicker()
    await picker.loadWorkshops()
    expect(picker.workshops.value).toHaveLength(2)
    expect(hvac.listRooms).not.toHaveBeenCalled()

    picker.workshopId.value = 'w1'
    await nextTick()
    await flushPromises()
    expect(picker.rooms.value.map((item) => item.id)).toEqual(['r1', 'r2'])
  })

  /** 验证切换车间时清除不属于新车间的已选房间。 */
  it('换车间会作废不属于新车间的房间', async () => {
    const picker = mountPicker()
    picker.select('w1', 'r1')
    await nextTick()
    await flushPromises()
    expect(picker.roomId.value).toBe('r1')

    picker.workshopId.value = 'w2'
    await nextTick()
    await flushPromises()
    expect(picker.roomId.value).toBe('')
  })

  /** 验证初始化同时指定车间与房间时两者均保留。 */
  it('铺表单时给的车间与房间一起活下来', async () => {
    const picker = mountPicker()
    picker.select('w1', 'r2')
    await nextTick()
    await flushPromises()
    expect(picker.workshopId.value).toBe('w1')
    expect(picker.roomId.value).toBe('r2')
  })

  /** 验证清空车间时同步清空房间列表与已选房间。 */
  it('把车间清空时房间跟着清空', async () => {
    const picker = mountPicker()
    picker.select('w1', 'r1')
    await nextTick()
    await flushPromises()

    picker.select('')
    await nextTick()
    await flushPromises()
    expect(picker.roomId.value).toBe('')
    expect(picker.rooms.value).toEqual([])
  })

  /** 验证传入占位文案时选择器头部追加全部选项。 */
  it('给了占位文案就在两个选择器前各多一项「全部」', async () => {
    const picker = mountPicker('全部')
    await picker.loadWorkshops()
    expect(picker.workshopOptions.value[0]).toEqual({
      value: '',
      label: '全部',
    })
  })

  /** 验证车间列表加载失败时记录可读错误并保持列表为空。 */
  it('车间取回失败时留一句能给用户看的话', async () => {
    vi.mocked(hvac.listWorkshops).mockRejectedValue(new Error('boom'))
    const picker = mountPicker()
    await picker.loadWorkshops()
    expect(picker.error.value).not.toBeNull()
    expect(picker.workshops.value).toEqual([])
  })

  /** 验证房间列表加载失败时清空列表、重置选中项并记录错误。 */
  it('房间取回失败时清空列表并作废已选房间', async () => {
    const picker = mountPicker()
    picker.select('w1', 'r1')
    await nextTick()
    await flushPromises()

    vi.mocked(hvac.listRooms).mockRejectedValue(new Error('boom'))
    picker.workshopId.value = 'w2'
    await nextTick()
    await flushPromises()
    expect(picker.rooms.value).toEqual([])
    expect(picker.roomId.value).toBe('')
    expect(picker.error.value).not.toBeNull()
  })

  /** 验证车间总数超过单页上限时设置部分加载标记。 */
  it('车间数超出单次取回上限时标记出来', async () => {
    vi.mocked(hvac.listWorkshops).mockResolvedValue({
      items: [workshop('w1', '一车间')],
      page: 1,
      size: 200,
      total: 260,
    })
    const picker = mountPicker()
    await picker.loadWorkshops()
    expect(picker.isWorkshopListPartial.value).toBe(true)
  })
})
