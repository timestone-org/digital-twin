/**
 * @fileoverview 编辑器热键微调步长、再制操作与 Esc 响应优先级测试。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, computed } from 'vue'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import {
  normalizeEditorGrid,
  normalizeSnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import {
  createArrangeActions,
  type ArrangeActions,
} from '@/pages/DashboardEditor/scripts/editorArrange'
import { useEditorHotkeys } from '@/pages/DashboardEditor/scripts/useEditorHotkeys'

// 测试用演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用节点载荷。
 *
 * @param id 节点标识。
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 100,
    y: 100,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 测试装配上下文对象。 */
interface Harness {
  editor: DashboardEditor
  arrange: ArrangeActions
  helpOpen: ReturnType<typeof ref<boolean>>
  escapeFirst: ReturnType<typeof vi.fn>
  wrapper: ReturnType<typeof mount>
}

/**
 * 挂载热键测试宿主并返回编辑器与操作句柄。
 *
 * @param escapeConsumed 前置 Esc 处理回调是否消费按键。
 * @param tapArrange 装配前用于替换或监听排列动作的回调。
 */
function setup(
  escapeConsumed = false,
  tapArrange?: (arrange: ArrangeActions) => void,
): Harness {
  let editor!: DashboardEditor
  let arrange!: ArrangeActions
  let helpOpen!: ReturnType<typeof ref<boolean>>
  const escapeFirst = vi.fn(() => escapeConsumed)
  const host = defineComponent({
    /** 初始化编辑器状态、排列动作与热键监听。 */
    setup() {
      editor = useDashboardEditor(() => MANIFEST)
      editor.reset([node('a')])
      arrange = createArrangeActions({
        editor,
        getManifest: () => MANIFEST,
        design: () => ({ width: 1920, height: 1080 }),
        steps: () => ({ x: 8, y: 8 }),
        dashboardId: () => 'd1',
        chrome: {
          rules: computed(() => []),
          setInteractions: vi.fn(),
          setSnap: vi.fn(),
          setGrid: vi.fn(),
        },
        notify: vi.fn(),
      })
      tapArrange?.(arrange)
      helpOpen = useEditorHotkeys({
        editor,
        arrange,
        save: vi.fn(),
        removeSelected: vi.fn(),
        design: () => ({ width: 1920, height: 1080 }),
        snap: () => normalizeSnapConfig({ mode: 'px', step: 8 }),
        grid: () => normalizeEditorGrid(),
        zoom: ref<CanvasZoom>(1),
        escapeFirst,
      }).helpOpen
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { editor, arrange, helpOpen, escapeFirst, wrapper }
}

/**
 * 在 window 上派发键盘按下事件。
 *
 * @param key 按键名称。
 * @param over 需要覆盖的事件属性。
 */
function press(key: string, over: Partial<KeyboardEventInit> = {}): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, ...over }))
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证方向键三档微调的实际移动步长。 */
describe('方向键三档', () => {
  /** 验证默认按吸附步进、Alt 按 1px、Shift 按十倍步进微调。 */
  it('默认按吸附步进、Alt 恒 1px、Shift 10 倍步进', () => {
    const ctx = setup()
    const nudge = vi.spyOn(ctx.arrange, 'nudgeSelected')
    ctx.editor.select('a')

    press('ArrowRight')
    press('ArrowRight', { altKey: true })
    press('ArrowDown', { shiftKey: true })

    expect(nudge.mock.calls).toEqual([
      [8, 0],
      [1, 0],
      [0, 80],
    ])
    ctx.wrapper.unmount()
  })
})

/** 验证再制快捷键调用的动作出口。 */
describe('再制手势', () => {
  /** 验证再制快捷键与右键菜单共享同一再制动作出口。 */
  it('⌘D 与右键菜单落到同一个再制出口', () => {
    let duplicate!: ReturnType<typeof vi.spyOn>
    const ctx = setup(false, (arrange) => {
      duplicate = vi.spyOn(arrange, 'duplicateSelected')
    })
    ctx.editor.select('a')

    press('d', { metaKey: true })

    expect(duplicate).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })
})

/** 验证 Esc 按键在帮助弹窗、前置回调与清空选中间的优先级。 */
describe('Esc 优先链', () => {
  /** 验证帮助弹窗开启时优先关闭帮助且保持选中状态。 */
  it('帮助开着先关帮助，选中与前置出口都不动', () => {
    const ctx = setup()
    ctx.editor.select('a')
    ctx.helpOpen.value = true

    press('Escape')

    expect(ctx.helpOpen.value).toBe(false)
    expect(ctx.escapeFirst).not.toHaveBeenCalled()
    expect(ctx.editor.selectedId.value).toBe('a')
    ctx.wrapper.unmount()
  })

  /** 验证前置回调消费 Esc 时不清空当前选中节点。 */
  it('前置出口消费掉这一下时不清选中', () => {
    const ctx = setup(true)
    ctx.editor.select('a')

    press('Escape')

    expect(ctx.escapeFirst).toHaveBeenCalledTimes(1)
    expect(ctx.editor.selectedId.value).toBe('a')
    ctx.wrapper.unmount()
  })

  /** 验证无更高优先级消费者时清空当前选中节点。 */
  it('没人消费时才落到清选中', () => {
    const ctx = setup(false)
    ctx.editor.select('a')

    press('Escape')

    expect(ctx.editor.selectedId.value).toBeNull()
    ctx.wrapper.unmount()
  })
})
