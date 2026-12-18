/**
 * @fileoverview 样式工作台专属快捷键 `styleStudioShortcuts` 单测。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import {
  studioHotkeyOf,
  useStyleStudioHotkeys,
} from '@/pages/Twin2dEditor/scripts/styleStudioShortcuts'

function keyEvent(
  key: string,
  opts: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...opts,
  })
}

describe('studioHotkeyOf 纯按键映射', () => {
  it('识别全部单键快捷键并在表单获焦或带修饰键时让位', () => {
    expect(studioHotkeyOf(keyEvent('+'), false)).toBe('zoomIn')
    expect(studioHotkeyOf(keyEvent('='), false)).toBe('zoomIn')
    expect(studioHotkeyOf(keyEvent('-'), false)).toBe('zoomOut')
    expect(studioHotkeyOf(keyEvent('0'), false)).toBe('zoomReset')
    expect(studioHotkeyOf(keyEvent('['), false)).toBe('layerBackward')
    expect(studioHotkeyOf(keyEvent(']'), false)).toBe('layerForward')
    expect(studioHotkeyOf(keyEvent('h'), false)).toBe('toggleHidden')
    expect(studioHotkeyOf(keyEvent('G'), false)).toBe('toggleGrid')
    expect(studioHotkeyOf(keyEvent('o'), false)).toBe('toggleOutline')
    expect(studioHotkeyOf(keyEvent('p'), false)).toBe('toggleAddPort')
    expect(studioHotkeyOf(keyEvent('v'), false)).toBe('selectTool')
    expect(studioHotkeyOf(keyEvent('Enter'), false)).toBe('finishPick')
    expect(studioHotkeyOf(keyEvent('?'), false)).toBe('toggleHelp')

    expect(studioHotkeyOf(keyEvent('g'), true)).toBeNull()
    expect(studioHotkeyOf(keyEvent('g', { ctrlKey: true }), false)).toBeNull()
    expect(studioHotkeyOf(keyEvent('g', { metaKey: true }), false)).toBeNull()
    expect(studioHotkeyOf(keyEvent('g', { altKey: true }), false)).toBeNull()
    expect(studioHotkeyOf(keyEvent('q'), false)).toBeNull()
  })
})

describe('useStyleStudioHotkeys 监听与卸载清理', () => {
  it('挂载后分派快捷键，suspended 期间只保留 ? 开关，卸载后摘除监听', () => {
    const calls = {
      zoomIn: vi.fn(),
      toggleGrid: vi.fn(),
      toggleHelp: vi.fn(),
      finishPick: vi.fn(() => true),
    }
    let suspended = false

    const Host = defineComponent({
      setup() {
        useStyleStudioHotkeys({
          suspended: () => suspended,
          onZoomIn: calls.zoomIn,
          onToggleGrid: calls.toggleGrid,
          onToggleHelp: calls.toggleHelp,
          onFinishPick: calls.finishPick,
        })
        return () => null
      },
    })

    const wrapper = mount(Host)
    window.dispatchEvent(keyEvent('+'))
    window.dispatchEvent(keyEvent('g'))
    window.dispatchEvent(keyEvent('Enter'))
    expect(calls.zoomIn).toHaveBeenCalledTimes(1)
    expect(calls.toggleGrid).toHaveBeenCalledTimes(1)
    expect(calls.finishPick).toHaveBeenCalledTimes(1)

    suspended = true
    window.dispatchEvent(keyEvent('g'))
    window.dispatchEvent(keyEvent('?'))
    expect(calls.toggleGrid).toHaveBeenCalledTimes(1)
    expect(calls.toggleHelp).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    suspended = false
    window.dispatchEvent(keyEvent('+'))
    expect(calls.zoomIn).toHaveBeenCalledTimes(1)
  })
})
