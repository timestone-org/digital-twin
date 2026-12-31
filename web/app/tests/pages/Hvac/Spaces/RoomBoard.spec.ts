/**
 * @fileoverview 房间看板分栏布局与重排行为测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import RoomBoard from '@/pages/Hvac/Spaces/components/RoomBoard.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** 验证分栏变化和重新加载后各列保持独立排列且房间不丢失。 */
it('每列从上往下独立排列，分栏改变和重新加载后不丢房间', async () => {
  const targets = new Set<Element>()
  let resize: (() => void) | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class extends ResizeObserver {
      /**
       * 创建尺寸监听桩并记录触发回调。
       * @param callback 尺寸变化回调
       */
      constructor(callback: ResizeObserverCallback) {
        super(callback)
        resize = () => callback([], this)
      }

      /**
       * 记录被监听的目标元素。
       * @param element 目标元素
       */
      override observe(element: Element) {
        targets.add(element)
      }

      /** 清空已记录的监听目标。 */
      override disconnect() {
        targets.clear()
      }
    },
  )
  const wrapper = mount(RoomBoard, {
    props: {
      rooms: ['A', 'B', 'C', 'D', 'E'].map((id) => ({
        id,
        name: id,
        workshop: { id: 'w1', name: '车间' },
        ac_unit_count: 0,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      })),
      unitsByRoom: new Map(),
      selectedIds: [],
      isSelectable: false,
      isLoading: false,
      error: null,
    },
    global: {
      stubs: {
        RoomGroup: {
          props: ['room'],
          template: '<span>{{ room.name }}</span>',
        },
      },
    },
    attachTo: document.body,
  })

  /**
   * 应用网格列定义并返回各列渲染的房间文本。
   * @param tracks 网格列宽配置
   */
  async function columns(tracks: string) {
    const grid = wrapper.get<HTMLElement>('.grid')
    grid.element.style.gridTemplateColumns = tracks
    resize?.()
    await flushPromises()
    return [...grid.element.children].map((item) => item.textContent)
  }

  try {
    expect(await columns('350px 350px')).toEqual(['ACE', 'BD'])
    expect(await columns('420px 420px 420px')).toEqual(['AD', 'BE', 'C'])
    expect(await columns('320px')).toEqual(['ABCDE'])
    await wrapper.setProps({ isLoading: true })
    expect(targets.size).toBe(0)
    await wrapper.setProps({ isLoading: false })
    expect(await columns('350px 350px')).toEqual(['ACE', 'BD'])
  } finally {
    wrapper.unmount()
  }
  expect(targets.size).toBe(0)
})
