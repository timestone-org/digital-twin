/**
 * @fileoverview 房间侧边栏的筛选框显隐、车间分组头、选中交互与空态测试。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { Room } from '@dt/contracts'

import RoomSidebar from '@/pages/Hvac/Models/components/RoomSidebar.vue'
import { buildRoomListing } from '@/pages/Hvac/Models/scripts/roomGroups'
import { STAMP } from '@/testing/modelFixtures'

const WEST = { id: 'w2', name: '西车间' } // 测试用西车间信息

/**
 * 构造房间测试夹具数据。
 * @param id 房间标识
 * @param name 房间名称
 * @param workshop 所属车间信息
 */
function room(
  id: string,
  name: string,
  workshop = { id: 'w1', name: '东车间' },
): Room {
  return {
    id,
    name,
    workshop,
    ac_unit_count: 1,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 按指定房间列表和当前选中项挂载侧边栏组件。
 * @param rooms 房间列表
 * @param selected 当前选中的房间标识
 */
function mountWith(rooms: Room[], selected: string) {
  const listing = buildRoomListing(rooms, [])
  return mount(RoomSidebar, {
    props: {
      entries: listing.entries,
      hiddenCount: listing.hiddenCount,
      selected,
    },
    attachTo: document.body,
  })
}

/** 构造达到筛选框显示阈值的房间集合。 */
function nineRooms(): Room[] {
  return Array.from({ length: 9 }, (_, at) => room(`r${at}`, `房间${at}`))
}

enableAutoUnmount(afterEach)

/** 筛选框显隐与过滤行为测试。 */
describe('筛选框', () => {
  /** 验证房间数量未达阈值时不显示搜索框。 */
  it('房间不多时不渲染搜索框——三五个房间给个搜索框只是噪声', () => {
    const wrapper = mountWith([room('r1', '甲房'), room('r2', '乙房')], 'r1')
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
  })

  /** 验证超过阈值时显示搜索框并实时过滤房间列表。 */
  it('超过阈值才出现，输入后实时过滤', async () => {
    const wrapper = mountWith(nineRooms(), 'r0')
    const box = wrapper.find('input[type="search"]')
    expect(box.exists()).toBe(true)
    await box.setValue('房间3')
    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.text()).toContain('房间3')
  })

  /** 验证筛选排除当前选中房间时展示提示文案。 */
  it('⚠ 过滤掉当前选中的房间时要说一句，别让人以为它没了', async () => {
    const wrapper = mountWith(nineRooms(), 'r0')
    await wrapper.find('input[type="search"]').setValue('房间3')
    expect(wrapper.text()).toContain('当前选中的房间不在筛选结果里')
  })

  /** 验证无匹配房间时展示空匹配提示。 */
  it('一个都没匹配上时说清楚', async () => {
    const wrapper = mountWith(nineRooms(), 'r0')
    await wrapper.find('input[type="search"]').setValue('不存在的')
    expect(wrapper.text()).toContain('没有匹配「不存在的」的房间')
  })

  /** 验证支持按车间名称筛选房间。 */
  it('按车间名也能筛到', async () => {
    const rooms = [...nineRooms(), room('rw', '西一线', WEST)]
    const wrapper = mountWith(rooms, 'r0')
    await wrapper.find('input[type="search"]').setValue('西车间')
    expect(wrapper.findAll('li')).toHaveLength(1)
  })
})

/** 车间分组头显示逻辑测试。 */
describe('分组头', () => {
  /** 验证单个车间时不显示分组头。 */
  it('只有一个车间时不渲染分组头，省掉一行噪声', () => {
    const wrapper = mountWith([room('r1', '甲房'), room('r2', '乙房')], 'r1')
    expect(wrapper.find('h3').exists()).toBe(false)
  })

  /** 验证多个车间时分别展示对应分组头。 */
  it('两个车间时各自出头', () => {
    const wrapper = mountWith(
      [room('r1', '甲房'), room('r2', '西一线', WEST)],
      'r1',
    )
    expect(wrapper.findAll('h3').map((node) => node.text())).toEqual([
      '东车间',
      '西车间',
    ])
  })
})

/** 房间选中事件与空态展示测试。 */
describe('选中与空态', () => {
  /** 验证点击房间发出选中事件且重复点击不会取消选中。 */
  it('点一行抛出房间 id；⚠ 再点一次不取消——主从布局必须始终有选中项', async () => {
    const wrapper = mountWith([room('r1', '甲房'), room('r2', '乙房')], 'r1')
    const buttons = wrapper.findAll('li button')
    await buttons[0]?.trigger('click')
    await buttons[1]?.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['r1'], ['r2']])
  })

  /** 验证无可用房间时展示空态提示。 */
  it('一个房间都没有时给空态而不是一片空白', () => {
    const wrapper = mountWith([], '')
    expect(wrapper.text()).toContain('暂未配置房间')
  })
})
