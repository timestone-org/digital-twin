/** @fileoverview 房间按行分配到独立列，分栏变化后重新紧排。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import RoomBoard from '@/pages/Hvac/Spaces/components/RoomBoard.vue'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('每列从上往下独立排列，分栏改变和重新加载后不丢房间', async () => {
  // happy-dom 不做网格布局，模拟分栏改变后的实际列宽。
  const targets = new Set<Element>()
  let resize: (() => void) | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class extends ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback)
        resize = () => callback([], this)
      }

      override observe(element: Element) {
        targets.add(element)
      }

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
