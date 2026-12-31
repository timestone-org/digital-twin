/**
 * @fileoverview 验证画布浮层样式定位及快捷键说明与真实绑定的一致性。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import {
  ghostStyleOf,
  guideStylesOf,
  marqueeStyleOf,
} from '@/pages/Modeling/Canvas/scripts/overlayStyles'
import { shortcutSections } from '@/pages/Modeling/Canvas/scripts/shortcutHelp'
import type { ShortcutActions } from '@/pages/Modeling/Canvas/scripts/useCanvasShortcuts'
import { useCanvasShortcuts } from '@/pages/Modeling/Canvas/scripts/useCanvasShortcuts'

const VIEWPORT = { left: 30, top: 10, zoom: 2 } // 示例画布视口参数

/** 画布浮层定位测试组。 */
describe('浮层定位', () => {
  /** 验证框选矩形按视口缩放换算且支持反向拖拽。 */
  it('框选框按当前缩放换算，起点终点反过来画也一样', () => {
    const style = marqueeStyleOf(
      VIEWPORT,
      { left: 100, top: 50 },
      { left: 0, top: 0 },
    )

    expect(style['left']).toBe('30px')
    expect(style['top']).toBe('10px')
    expect(style['width']).toBe('200px')
    expect(style['height']).toBe('100px')
  })

  /** 验证竖参考线与横参考线分别仅设置对应定位轴属性。 */
  it('竖参考线只定 left，横参考线只定 top', () => {
    const styles = guideStylesOf(VIEWPORT, [
      { axis: 'x', at: 10 },
      { axis: 'y', at: 20 },
    ])

    expect(styles[0]?.isVertical).toBe(true)
    expect(styles[0]?.style).toEqual({ left: '50px' })
    expect(styles[1]?.style).toEqual({ top: '50px' })
  })

  /** 验证落件预览框以光标位置为中心定位。 */
  it('落件预览框把光标放在框正中', () => {
    const style = ghostStyleOf(VIEWPORT, { left: 128, top: 80 })

    expect(style['left']).toBe('30px')
    expect(style['top']).toBe('10px')
  })
})

/** 快捷键说明与实际绑定一致性测试组。 */
describe('快捷键说明与真实绑定对得上', () => {
  /** 提取快捷键说明中列出的修饰键字母组合。 */
  function listedKeys(): string[] {
    const found = new Set<string>()
    for (const section of shortcutSections('⌘')) {
      for (const row of section.rows) {
        for (const hit of row.keys.matchAll(/⌘(⇧)?([A-Z])/g)) {
          found.add(`${hit[1] ?? ''}${hit[2] ?? ''}`)
        }
      }
    }
    return [...found]
  }

  /** 构造快捷键动作桩对象。 */
  function actions(): ShortcutActions {
    return {
      removeSelected: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      clearSelection: vi.fn(),
      selectAll: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      duplicate: vi.fn(),
      rename: vi.fn(),
      openConfig: vi.fn(),
      fit: vi.fn(),
      nudge: vi.fn(),
      save: vi.fn(),
      canEdit: () => true,
    }
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  /** 验证快捷键说明中的每个组合均能触发对应绑定动作。 */
  it('说明里写的每一个组合都真的绑了动作', () => {
    const hooks = actions()
    mount(
      defineComponent({
        /** 注册画布快捷键监听。 */
        setup() {
          useCanvasShortcuts(hooks)
          return () => h('div')
        },
      }),
    )
    const before = Object.values(hooks).filter(
      (item) => typeof item === 'function' && 'mock' in item,
    ).length

    for (const combo of listedKeys()) {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: combo.replace('⇧', ''),
          metaKey: true,
          shiftKey: combo.includes('⇧'),
          cancelable: true,
        }),
      )
    }

    const fired = [
      hooks.undo,
      hooks.redo,
      hooks.selectAll,
      hooks.copy,
      hooks.paste,
      hooks.duplicate,
      hooks.save,
    ].filter((item) => vi.isMockFunction(item) && item.mock.calls.length > 0)
    expect(before).toBeGreaterThan(0)
    expect(fired).toHaveLength(7)
  })

  /** 验证快捷键说明清单恰好覆盖约定的七个组合。 */
  it('说明里列的组合恰好是这七个，加了绑定别忘了写说明', () => {
    expect(listedKeys().sort()).toEqual(['A', 'C', 'D', 'S', 'V', 'Z', '⇧Z'])
  })
})
