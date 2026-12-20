/**
 * @fileoverview 页内全宽连线样式工作台组件测试，覆盖空态、覆盖恢复、舞台预览与快捷键交互。
 */
import { TWIN_2D_EDGE_PRESETS, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import Twin2dEdgeStyleStudio from '@/pages/Twin2dEditor/components/Twin2dEdgeStyleStudio.vue'

/** 构造包含内置覆盖与自建连线样式的测试配置。 */
function makeConfig(): Twin2dConfig {
  const builtin = TWIN_2D_EDGE_PRESETS[0]
  if (builtin === undefined) throw new Error('连线预置为空')
  return normalizeTwin2dConfig({
    edgeStyles: [
      { ...builtin, name: '自定义覆盖管线' },
      { id: 'custom-pipe', name: '自建蒸汽管', accent: '#ff5c7a' },
    ],
    nodes: [
      { id: 'n1', styleId: 'circuit-resistor', x: 0, y: 0 },
      { id: 'n2', styleId: 'circuit-ground', x: 100, y: 0 },
    ],
    edges: [
      {
        id: 'e1',
        styleId: 'custom-pipe',
        from: { nodeId: 'n1' },
        to: { nodeId: 'n2' },
      },
    ],
  })
}

/**
 * 挂载连线样式工作台组件。
 * @param styleId 当前编辑的连线样式 ID
 * @param config 测试用 2D 孪生配置
 */
function mountStudio(styleId = 'custom-pipe', config = makeConfig()) {
  return mount(Twin2dEdgeStyleStudio, {
    props: { config, styleId },
    global: { stubs: { Teleport: true } },
  })
}

/** 验证连线样式工作台的空态、覆盖恢复与预览舞台交互。 */
describe('Twin2dEdgeStyleStudio 页内全宽连线样式工作台', () => {
  /** 验证样式不存在时展示空态并支持返回退出。 */
  it('样式不存在时显示空态，点返回按钮退出工作台', async () => {
    const wrapper = mountStudio('missing-edge-style')

    expect(wrapper.find('[data-test="edge-studio-empty"]').exists()).toBe(true)
    await wrapper.get('[data-test="edge-studio-close"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证覆盖内置样式的恢复、背景切换与快捷键弹窗。 */
  it('覆盖内置样式支持恢复内置，支持网格/棋盘底切换与快捷键弹窗', async () => {
    const builtinId = TWIN_2D_EDGE_PRESETS[0]?.id ?? ''
    const wrapper = mountStudio(builtinId)

    expect(wrapper.get('[data-test="edge-style-studio-bar"]').text()).toContain(
      '覆盖内置',
    )
    await wrapper.get('[data-test="edge-studio-restore"]').trigger('click')
    const restored = wrapper.emitted('change')?.at(-1)?.[0] as Twin2dConfig
    expect(restored.edgeStyles.some((s) => s.id === builtinId)).toBe(false)

    await wrapper.get('[data-test="edge-studio-toggle-grid"]').trigger('click')
    expect(
      wrapper.get('[data-test="edge-studio-canvas"]').classes(),
    ).not.toContain('t2ec-root--grid')

    await wrapper
      .get('[data-test="edge-studio-toggle-checker"]')
      .trigger('click')
    expect(wrapper.get('[data-test="edge-studio-canvas"]').classes()).toContain(
      't2ec-root--checker',
    )

    await wrapper.get('[data-test="studio-shortcut-help-btn"]').trigger('click')
    expect(wrapper.find('[data-test="studio-shortcut-help"]').exists()).toBe(
      true,
    )
    await wrapper
      .get('[data-test="studio-shortcut-help-close"]')
      .trigger('click')
  })

  /** 验证预览舞台拓扑切换、缩放、模拟控制、端点拖拽与快捷键联动。 */
  it('预览舞台支持拓扑预设、缩放/滚轮、模拟开关、拖拽两端节点与右侧检查器联动', async () => {
    const wrapper = mountStudio()

    expect(wrapper.get('[data-test="edge-zoom-val"]').text()).toBe('125%')
    await wrapper.get('[data-test="edge-zoom-in"]').trigger('click')
    expect(wrapper.get('[data-test="edge-zoom-val"]').text()).toBe('150%')
    await wrapper.get('[data-test="edge-zoom-out"]').trigger('click')
    expect(wrapper.get('[data-test="edge-zoom-val"]').text()).toBe('125%')

    wrapper
      .get('[data-test="edge-studio-canvas"]')
      .element.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, cancelable: true }),
      )
    await nextTick()
    expect(wrapper.get('[data-test="edge-zoom-val"]').text()).toBe('150%')
    await wrapper.get('[data-test="edge-zoom-reset"]').trigger('click')
    expect(wrapper.get('[data-test="edge-zoom-val"]').text()).toBe('125%')

    await wrapper.get('[data-test="edge-layout-horizontal"]').trigger('click')
    await wrapper.get('[data-test="edge-layout-loop"]').trigger('click')
    await wrapper.get('[data-test="edge-sim-active"]').trigger('click')
    await wrapper.get('[data-test="edge-sim-flow"]').trigger('click')
    await wrapper.get('[data-test="edge-sim-reverse"]').trigger('click')
    wrapper
      .findAllComponents(DtSelect)
      .find((c) => c.attributes('data-test') === 'edge-sim-speed')
      ?.vm.$emit('update:modelValue', '2')
    await wrapper.get('input[data-test="edge-sim-label"]').setValue('88 kW')
    await nextTick()

    const stageEl = wrapper.get('.t2ec-stage').element as HTMLElement
    stageEl.getBoundingClientRect = () => new DOMRect(0, 0, 420, 240)
    const srcNode = wrapper.get('[data-test="edge-studio-node-src"]')
      .element as HTMLElement
    const leftBefore = srcNode.style.left
    srcNode.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 70,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        clientX: 150,
        clientY: 110,
      }),
    )
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        clientX: 150,
        clientY: 110,
      }),
    )
    await nextTick()
    expect(srcNode.style.left).not.toBe(leftBefore)
    expect(srcNode.style.left).not.toContain('NaN')

    for (const [key, extra] of [
      ['z', { ctrlKey: true }],
      ['z', { ctrlKey: true, shiftKey: true }],
      ['s', { ctrlKey: true }],
      ['+', {}],
      ['-', {}],
      ['0', {}],
      ['g', {}],
      ['?', {}],
    ] as const) {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      )
    }
    await nextTick()
    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
  })
})
