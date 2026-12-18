/**
 * @fileoverview 样式工作台交互画布（`StyleStudioCanvas` + `StyleStudioOverlay` +
 * `StyleStudioSimBar` + `useStyleStudioCanvas`）的 L2 组件测试：
 * 验证点选、模式感知拖拽、流式显式转换、九宫锚点、内缩拖拽、外框调尺寸、
 * 引脚拖拽与点选新增、以及缩放/模拟条交互。
 */
import { normalizeNodeStyles } from '@dt/twin2d'
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import StyleStudioCanvas from '@/pages/Twin2dEditor/components/StyleStudioCanvas.vue'

function buildStyle(raw: Record<string, unknown> = {}): Twin2dNodeStyle {
  const first = normalizeNodeStyles([
    {
      id: 'demo',
      name: '示例设备',
      size: { w: 120, h: 80 },
      ports: [
        {
          id: 'p1',
          name: '进水',
          side: 'left',
          at: { kind: 'perim', t: 0.875 },
        },
      ],
      slots: [{ key: 'temp', label: '温度', unit: '°C' }],
      prims: [
        { id: 'bg', kind: 'box', at: { kind: 'fill', inset: [4, 4, 4, 4] } },
        {
          id: 'abs1',
          kind: 'box',
          at: { kind: 'abs', left: 20, top: 20 },
          size: { w: 30, h: 20 },
        },
        {
          id: 'anc1',
          kind: 'txt',
          at: { kind: 'anchor', anchor: 'c', dx: 0, dy: 0 },
          src: { kind: 'lit', text: 'A' },
        },
        {
          id: 'flw1',
          kind: 'txt',
          at: { kind: 'flow' },
          src: { kind: 'lit', text: '流' },
        },
      ],
      ...raw,
    },
  ])[0]
  if (first === undefined) throw new Error('示例样式构造失败')
  return first
}

function pointerEvent(
  type: string,
  opts: {
    clientX?: number
    clientY?: number
    button?: number
    altKey?: boolean
  } = {},
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    button: opts.button ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    altKey: opts.altKey ?? false,
  })
}

/** 为节点外框与子图元打上 1:1 像素边界盒，使手势与叠加层量测可预测。 */
function stubRects(wrapper: ReturnType<typeof mount>): void {
  const host = wrapper.get('[data-test="studio-node-host"]')
    .element as HTMLElement
  host.getBoundingClientRect = () => new DOMRect(0, 0, 120, 80)
  for (const el of host.querySelectorAll<HTMLElement>('[data-prim-id]')) {
    el.getBoundingClientRect = () => new DOMRect(20, 20, 30, 20)
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('StyleStudioCanvas 直操画布', () => {
  it('渲染节点、轮廓、尺寸胶囊并响应缩放按钮与滚轮', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: '',
        selectedPort: '',
      },
    })

    expect(wrapper.get('[data-test="studio-size-pill"]').text()).toBe(
      '120 × 80 px',
    )
    expect(wrapper.find('[data-test="studio-outline-svg"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="studio-zoom-val"]').text()).toBe('175%')

    await wrapper.get('[data-test="studio-zoom-in"]').trigger('click')
    expect(wrapper.get('[data-test="studio-zoom-val"]').text()).toBe('200%')

    await wrapper.get('[data-test="studio-zoom-out"]').trigger('click')
    expect(wrapper.get('[data-test="studio-zoom-val"]').text()).toBe('175%')

    wrapper
      .get('[data-test="style-studio-canvas"]')
      .element.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, cancelable: true }),
      )
    await nextTick()
    expect(wrapper.get('[data-test="studio-zoom-val"]').text()).toBe('200%')

    await wrapper.get('[data-test="studio-zoom-reset"]').trigger('click')
    expect(wrapper.get('[data-test="studio-zoom-val"]').text()).toBe('175%')
  })

  it('点选 abs 图元后拖动产生草稿，松手单帧提交新坐标', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: 'abs1',
        selectedPort: '',
      },
    })
    stubRects(wrapper)

    const target = wrapper.get('[data-prim-id="abs1"]').element
    target.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 25, clientY: 25 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 45, clientY: 35, altKey: true }),
    )
    await nextTick()
    expect(wrapper.emitted('commitStyle')).toBeUndefined()

    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 45, clientY: 35, altKey: true }),
    )
    await nextTick()

    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['abs1'])
    const committed = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    const abs = committed.prims.find((p) => p.id === 'abs1')
    expect(abs?.at).toMatchObject({ kind: 'abs', left: 40, top: 30 })
  })

  it('选中 flow 图元时展示顺序调整与显式转为自由定位按钮，不静默破坏流式布局', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: 'flw1',
        selectedPort: '',
      },
    })
    stubRects(wrapper)
    await wrapper.setProps({ selectedPrim: '' })
    await wrapper.setProps({ selectedPrim: 'flw1' })
    await nextTick()

    expect(wrapper.find('[data-test="studio-flow-bar"]').exists()).toBe(true)
    await wrapper.get('[data-test="studio-flow-prev"]').trigger('click')
    expect(wrapper.emitted('orderPrim')?.at(-1)).toEqual(['flw1', 'backward'])

    await wrapper.get('[data-test="studio-convert-abs"]').trigger('click')
    const committed = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    const flw = committed.prims.find((p) => p.id === 'flw1')
    expect(flw?.at.kind).toBe('abs')
  })

  it('选中 anchor 图元可点击九宫锚点；选中 fill 图元可拖内缩边；可拖图元与外框尺寸手柄', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: 'anc1',
        selectedPort: '',
      },
    })
    stubRects(wrapper)
    await wrapper.setProps({ selectedPrim: '' })
    await wrapper.setProps({ selectedPrim: 'anc1' })
    await nextTick()

    await wrapper.get('[data-test="studio-anchor-tr"]').trigger('pointerdown')
    const afterAnchor = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(afterAnchor.prims.find((p) => p.id === 'anc1')?.at).toEqual({
      kind: 'anchor',
      anchor: 'tr',
      dx: 0,
      dy: 0,
    })

    await wrapper.setProps({ selectedPrim: 'bg' })
    await nextTick()
    const topBar = wrapper.get('[data-test="studio-fill-edge-top"]').element
    topBar.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 60, clientY: 4 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 60, clientY: 14 }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 60, clientY: 14 }),
    )
    await nextTick()
    const afterFill = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(afterFill.prims.find((p) => p.id === 'bg')?.at).toEqual({
      kind: 'fill',
      inset: [14, 4, 4, 4],
    })

    const nodeSe = wrapper.get('[data-test="studio-node-resize-se"]').element
    nodeSe.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 120, clientY: 80 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 140, clientY: 100 }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 140, clientY: 100 }),
    )
    await nextTick()
    const afterResize = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(afterResize.size).toEqual({ w: 140, h: 100 })
  })

  it('拖拽引脚手柄沿轮廓贴边；点击「添加引脚」后在画布落点新建引脚并切回选择工具', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: '',
        selectedPort: '',
        tool: 'select',
      },
    })
    stubRects(wrapper)

    const portBtn = wrapper.get('[data-test="studio-port-p1"]').element
    portBtn.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 0, clientY: 40 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 120, clientY: 40 }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 120, clientY: 40 }),
    )
    await nextTick()

    expect(wrapper.emitted('pickPort')?.at(-1)).toEqual(['p1'])
    const movedStyle = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(movedStyle.ports[0]?.side).toBe('right')

    await wrapper.setProps({ tool: 'add-port' })
    const host = wrapper.get('[data-test="studio-node-host"]').element
    host.dispatchEvent(pointerEvent('pointerdown', { clientX: 60, clientY: 0 }))
    await nextTick()

    const addedStyle = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(addedStyle.ports).toHaveLength(2)
    expect(addedStyle.ports[1]?.side).toBe('top')
    expect(wrapper.emitted('setTool')?.at(-1)).toEqual(['select'])
  })

  it('底部快捷工具栏可插入图元、切换选择/添加引脚工具并交互模拟态/状态/读数', async () => {
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: buildStyle(),
        selectedPrim: 'abs1',
        selectedPort: '',
      },
    })
    stubRects(wrapper)
    await wrapper.setProps({ selectedPrim: '' })
    await wrapper.setProps({ selectedPrim: 'abs1' })
    await nextTick()

    // 悬停非选中图元与离开
    const otherPrim = wrapper.get('[data-prim-id="anc1"]').element
    otherPrim.dispatchEvent(
      pointerEvent('pointermove', { clientX: 25, clientY: 25 }),
    )
    await nextTick()
    const host = wrapper.get('[data-test="studio-node-host"]').element
    host.dispatchEvent(pointerEvent('pointerleave'))
    await nextTick()

    // 拖动图元尺寸手柄缩放
    const primSe = wrapper.get('[data-test="studio-prim-resize-se"]').element
    primSe.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 50, clientY: 40 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 60, clientY: 50 }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 60, clientY: 50 }),
    )
    await nextTick()
    const resized = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(resized.prims.find((p) => p.id === 'abs1')?.size).toEqual({
      w: 40,
      h: 30,
    })

    // 点选画布空白区返回样式根；中键拖动画布平移并在 Escape 时回滚
    const stage = wrapper.get('[data-test="style-studio-canvas"]').element
    stage.dispatchEvent(pointerEvent('pointerdown', { button: 0 }))
    expect(wrapper.emitted('selectRoot')).toHaveLength(1)

    stage.dispatchEvent(
      pointerEvent('pointerdown', { button: 1, clientX: 10, clientY: 10 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { button: 1, clientX: 40, clientY: 30 }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    await nextTick()

    // 底部快捷工具栏：插入图元、切换工具、模拟态/状态/读数
    await wrapper.get('[data-test="studio-dock-add-box"]').trigger('click')
    expect(wrapper.emitted('addPrim')?.at(-1)).toEqual(['box'])

    await wrapper.get('[data-test="studio-tool-add-port"]').trigger('click')
    expect(wrapper.emitted('setTool')?.at(-1)).toEqual(['add-port'])

    await wrapper.get('[data-test="studio-tool-select"]').trigger('click')
    expect(wrapper.emitted('setTool')?.at(-1)).toEqual(['select'])

    await wrapper.get('[data-test="studio-sim-state-hover"]').trigger('click')
    expect(
      wrapper
        .get('[data-test="studio-sim-state-hover"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    await wrapper.get('[data-test="studio-sim-state-hover"]').trigger('click')
    expect(
      wrapper
        .get('[data-test="studio-sim-state-hover"]')
        .attributes('aria-pressed'),
    ).toBe('false')

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'alarm')
    await nextTick()
    const sampleEl = wrapper.get('input[data-test="studio-sim-sample"]')
    await sampleEl.setValue('88')
    await nextTick()
  })

  it('支持按槽模拟面板（数值滑杆、枚举/布尔、单槽置空、派生槽联动与全部重置）及录制框态', async () => {
    const style = buildStyle({
      slots: [
        { key: 'temp', label: '温度', unit: '°C', dataType: 'number' },
        {
          key: 'mode',
          label: '模式',
          dataType: 'enum',
          enumMap: { '1': '制冷', '2': '制热' },
        },
        { key: 'run', label: '启停', dataType: 'boolean' },
        {
          key: 'double_temp',
          label: '双倍温',
          kind: 'derived',
          dataType: 'number',
          unit: '°C',
          expr: { kind: 'scale', of: { kind: 'slot', slot: 'temp' }, by: 2 },
        },
      ],
      prims: [
        {
          id: 't-temp',
          kind: 'txt',
          src: { kind: 'slot', slot: 'temp' },
        },
        {
          id: 't-double',
          kind: 'txt',
          src: { kind: 'slot', slot: 'double_temp' },
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: style,
        selectedPrim: '',
        selectedPort: '',
        recordingLabel: '报警',
        recordingPreview: { status: 'alarm', states: [] },
      },
    })

    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).toContain('t2sc-root--recording')
    expect(wrapper.get('[data-test="studio-canvas-hint"]').text()).toContain(
      '录制中「报警」',
    )

    await wrapper.get('[data-test="studio-slot-sim-toggle"]').trigger('click')
    expect(wrapper.find('[data-test="studio-slot-sim-panel"]').exists()).toBe(
      true,
    )

    await wrapper.get('[data-test="slot-sim-range-temp"]').setValue('60')
    await nextTick()
    expect(
      wrapper.get('[data-test="slot-sim-derived-double_temp"]').text(),
    ).toContain('120')

    const selects = wrapper.findAllComponents(DtSelect)
    selects
      .find((c) => c.attributes('data-test') === 'slot-sim-select-mode')
      ?.vm.$emit('update:modelValue', '2')
    selects
      .find((c) => c.attributes('data-test') === 'slot-sim-bool-run')
      ?.vm.$emit('update:modelValue', '0')
    await nextTick()

    await wrapper.get('[data-test="slot-sim-null-temp"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-test="slot-sim-null-temp"]').text()).toContain(
      '已置空',
    )
    await wrapper.get('[data-test="slot-sim-null-temp"]').trigger('click')
    await nextTick()

    await wrapper.get('[data-test="slot-sim-reset"]').trigger('click')
    await wrapper.get('[data-test="slot-sim-close"]').trigger('click')
    expect(wrapper.find('[data-test="studio-slot-sim-panel"]').exists()).toBe(
      false,
    )

    await wrapper.setProps({ recordingLabel: '', recordingPreview: null })
    await nextTick()
    expect(
      wrapper.get('[data-test="style-studio-canvas"]').classes(),
    ).not.toContain('t2sc-root--recording')
  })

  it('选中 vec poly 图元时支持画布顶点拖拽与右键删除，取点模式支持左键落点、右键撤点与双击完成', async () => {
    const style = buildStyle({
      prims: [
        {
          id: 'poly1',
          kind: 'vec',
          coord: 'unit',
          at: { kind: 'abs', left: 20, top: 20 },
          size: { w: 40, h: 40 },
          shape: {
            kind: 'poly',
            points: [
              [0, 1],
              [0.5, 0],
              [1, 1],
            ],
            closed: true,
          },
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: style,
        selectedPrim: 'poly1',
        selectedPort: '',
      },
    })
    stubRects(wrapper)
    await wrapper.setProps({ selectedPrim: '' })
    await wrapper.setProps({ selectedPrim: 'poly1' })
    await nextTick()

    const v0 = wrapper.get('[data-test="studio-vec-vertex-0"]').element
    v0.dispatchEvent(pointerEvent('pointerdown', { clientX: 20, clientY: 40 }))
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 35, clientY: 30, altKey: true }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 35, clientY: 30, altKey: true }),
    )
    await nextTick()
    const moved = wrapper.emitted('commitStyle')?.at(-1)?.[0] as Twin2dNodeStyle
    expect(moved.prims[0]?.kind).toBe('vec')

    await wrapper
      .get('[data-test="studio-vec-vertex-1"]')
      .trigger('contextmenu')
    const afterRemove = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    const vecAfter = afterRemove.prims[0]
    expect(
      vecAfter?.kind === 'vec' &&
        vecAfter.shape.kind === 'poly' &&
        vecAfter.shape.points.length,
    ).toBe(2)

    await wrapper.setProps({
      tool: 'pick-vec',
      pickingTarget: 'poly',
      pickedPoints: [
        [0, 0],
        [0.5, 0.5],
      ],
    })
    await nextTick()
    expect(wrapper.find('[data-test="studio-pick-dot-0"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="studio-pick-preview"]').exists()).toBe(
      true,
    )

    const stage = wrapper.get('[data-test="style-studio-canvas"]').element
    stage.dispatchEvent(
      pointerEvent('pointerdown', { button: 0, clientX: 30, clientY: 30 }),
    )
    stage.dispatchEvent(
      pointerEvent('pointerdown', { button: 2, clientX: 30, clientY: 30 }),
    )
    await wrapper.get('[data-test="style-studio-canvas"]').trigger('dblclick')
    expect(wrapper.emitted('pickVecPoint')).toHaveLength(1)
    expect(wrapper.emitted('undoVecPoint')).toHaveLength(1)
    expect(wrapper.emitted('endVecPick')).toHaveLength(1)
  })
})
