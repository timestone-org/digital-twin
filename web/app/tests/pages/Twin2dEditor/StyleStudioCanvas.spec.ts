/**
 * @fileoverview 样式工作台交互画布组件测试，覆盖图元与引脚直操、缩放、模拟态与矢量取点交互。
 */
import { normalizeNodeStyles } from '@dt/twin2d'
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import StyleStudioCanvas from '@/pages/Twin2dEditor/components/StyleStudioCanvas.vue'

/**
 * 构造包含常用图元、引脚与槽位的示例节点样式。
 * @param raw 需要合并覆盖的样式字段
 */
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

/**
 * 构造带默认指针参数的测试指针事件。
 * @param type 事件类型名称
 * @param opts 指针坐标与按键修饰选项
 */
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

/**
 * 为节点外框与子图元设置固定边界矩形，便于稳定测试拖拽与叠加层。
 * @param wrapper 已挂载的组件包装器
 */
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

/** 验证样式工作台画布的基础渲染与各类直接操作交互。 */
describe('StyleStudioCanvas 直操画布', () => {
  /** 验证节点、轮廓、尺寸胶囊渲染以及缩放按钮与滚轮控制。 */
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

  /** 验证拖拽绝对定位图元时在松手后统一提交新坐标。 */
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

  /** 验证流式图元展示顺序控制与显式转为自由定位入口。 */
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

  /** 验证九宫锚点切换、内缩边拖拽与外框尺寸手柄调节。 */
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

  /** 验证引脚沿轮廓拖拽贴边与点选新增引脚后自动切回选择工具。 */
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

  /** 验证底部快捷工具栏、工具切换、画布缩放平移与模拟状态控制。 */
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

    const otherPrim = wrapper.get('[data-prim-id="anc1"]').element
    otherPrim.dispatchEvent(
      pointerEvent('pointermove', { clientX: 25, clientY: 25 }),
    )
    await nextTick()
    const host = wrapper.get('[data-test="studio-node-host"]').element
    host.dispatchEvent(pointerEvent('pointerleave'))
    await nextTick()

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

  /** 验证按槽模拟面板的各类输入、置空、派生联动、重置与录制框态。 */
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

  /** 验证矢量多边形顶点编辑与画布取点模式的落点、撤点及完成事件。 */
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

  /** 验证外层大盒覆盖内层小图元时的小目标优先点选、边缘选中、把柄与边框直拖及 Alt 透视穿透。 */
  it('外层大盒盖住内层小图元时支持小目标优先拖动、边缘选外层、把柄与边框直拖及 Alt 透视穿透', async () => {
    const overlapStyle = buildStyle({
      size: { w: 200, h: 120 },
      prims: [
        {
          id: 'small-inner',
          kind: 'box',
          at: { kind: 'abs', left: 70, top: 40 },
          size: { w: 40, h: 30 },
          z: 0,
        },
        {
          id: 'big-outer',
          kind: 'box',
          at: { kind: 'abs', left: 0, top: 0 },
          size: { w: 200, h: 120 },
          z: 5,
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: overlapStyle,
        selectedPrim: '',
        selectedPort: '',
      },
      global: { stubs: { Teleport: true } },
    })

    const host = wrapper.get('[data-test="studio-node-host"]')
      .element as HTMLElement
    host.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)
    const innerEl = wrapper.get('[data-prim-id="small-inner"]')
      .element as HTMLElement
    const outerEl = wrapper.get('[data-prim-id="big-outer"]')
      .element as HTMLElement
    innerEl.getBoundingClientRect = () => new DOMRect(70, 40, 40, 30)
    outerEl.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)

    outerEl.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 90, clientY: 55 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 110, clientY: 65, altKey: true }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 110, clientY: 65, altKey: true }),
    )
    await nextTick()
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['small-inner'])
    const movedInner = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(
      movedInner.prims.find((p) => p.id === 'small-inner')?.at,
    ).toMatchObject({ kind: 'abs', left: 90, top: 50 })

    outerEl.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 2, clientY: 55 }),
    )
    window.dispatchEvent(pointerEvent('pointerup', { clientX: 2, clientY: 55 }))
    await nextTick()
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])

    await wrapper.setProps({ selectedPrim: 'small-inner' })
    await nextTick()
    expect(
      wrapper.get('[data-test="studio-prim-selection"]').classes(),
    ).toContain('t2so-sel--occluded')
    expect(wrapper.find('[data-test="studio-cycle-overlap"]').exists()).toBe(
      true,
    )

    const grip = wrapper.get('[data-test="studio-selection-drag-grip"]').element
    grip.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 80, clientY: 35 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 95, clientY: 45, altKey: true }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 95, clientY: 45, altKey: true }),
    )
    await nextTick()
    const draggedByGrip = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(
      draggedByGrip.prims.find((p) => p.id === 'small-inner')?.at,
    ).toMatchObject({ left: 85, top: 50 })

    const topEdge = wrapper.get('[data-test="studio-edge-grab-top"]').element
    topEdge.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 80, clientY: 40 }),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', { clientX: 80, clientY: 52, altKey: true }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 80, clientY: 52, altKey: true }),
    )
    await nextTick()
    const draggedByEdge = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    expect(
      draggedByEdge.prims.find((p) => p.id === 'small-inner')?.at,
    ).toMatchObject({ left: 70, top: 52 })

    await wrapper.get('[data-test="studio-cycle-overlap"]').trigger('click')
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])

    await wrapper.get('[data-test="studio-toggle-lock"]').trigger('click')
    expect(wrapper.emitted('toggleLock')?.at(-1)).toEqual(['small-inner'])
  })

  /** 验证重叠区 Alt 悬停透视、同点单击穿透与 Alt+点击穿透选层。 */
  it('重叠区支持 Alt 悬停透视、同点再点穿透与 Alt+点击一步穿透', async () => {
    const overlapStyle = buildStyle({
      size: { w: 200, h: 120 },
      prims: [
        {
          id: 'small-inner',
          kind: 'box',
          at: { kind: 'abs', left: 70, top: 40 },
          size: { w: 40, h: 30 },
          z: 0,
        },
        {
          id: 'big-outer',
          kind: 'box',
          at: { kind: 'abs', left: 0, top: 0 },
          size: { w: 200, h: 120 },
          z: 5,
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: overlapStyle,
        selectedPrim: 'small-inner',
        selectedPort: '',
      },
      global: { stubs: { Teleport: true } },
    })

    const host = wrapper.get('[data-test="studio-node-host"]')
      .element as HTMLElement
    host.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)
    const innerEl = wrapper.get('[data-prim-id="small-inner"]')
      .element as HTMLElement
    const outerEl = wrapper.get('[data-prim-id="big-outer"]')
      .element as HTMLElement
    innerEl.getBoundingClientRect = () => new DOMRect(70, 40, 40, 30)
    outerEl.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' }))
    host.dispatchEvent(
      pointerEvent('pointermove', { clientX: 90, clientY: 55 }),
    )
    await nextTick()
    const xray = wrapper.find('[data-test="studio-hover-preview"]')
    expect(xray.exists()).toBe(true)
    expect(xray.classes()).toContain('t2so-hover--xray')
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))

    outerEl.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 90, clientY: 55 }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 90, clientY: 55 }),
    )
    await nextTick()
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])

    outerEl.dispatchEvent(
      pointerEvent('pointerdown', { clientX: 90, clientY: 55, altKey: true }),
    )
    window.dispatchEvent(
      pointerEvent('pointerup', { clientX: 90, clientY: 55, altKey: true }),
    )
    await nextTick()
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])
  })

  /** 验证右键重叠图层菜单的选层透视、解锁透传、锁定态外观与快捷动作。 */
  it('右键重叠图层菜单支持悬停透视、选层解锁与常用快捷动作', async () => {
    const overlapStyle = buildStyle({
      size: { w: 200, h: 120 },
      prims: [
        {
          id: 'small-inner',
          kind: 'box',
          at: { kind: 'abs', left: 70, top: 40 },
          size: { w: 40, h: 30 },
          z: 0,
        },
        {
          id: 'big-outer',
          kind: 'box',
          at: { kind: 'abs', left: 0, top: 0 },
          size: { w: 200, h: 120 },
          z: 5,
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: overlapStyle,
        selectedPrim: 'small-inner',
        selectedPort: '',
      },
      global: { stubs: { Teleport: true } },
    })

    const host = wrapper.get('[data-test="studio-node-host"]')
      .element as HTMLElement
    host.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)
    const innerEl = wrapper.get('[data-prim-id="small-inner"]')
      .element as HTMLElement
    const outerEl = wrapper.get('[data-prim-id="big-outer"]')
      .element as HTMLElement
    innerEl.getBoundingClientRect = () => new DOMRect(70, 40, 40, 30)
    outerEl.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)

    /** 在重叠坐标打开画布右键菜单。 */
    const openMenu = async (): Promise<void> => {
      host.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 90,
          clientY: 55,
        }),
      )
      await nextTick()
    }

    await openMenu()
    expect(wrapper.find('[data-test="studio-context-menu"]').exists()).toBe(
      true,
    )
    const overlapItems = wrapper.findAll(
      '[data-test="studio-ctx-overlap-item"]',
    )
    expect(overlapItems).toHaveLength(2)
    await overlapItems[1]?.trigger('mouseenter')
    await nextTick()
    expect(wrapper.find('[data-test="studio-hover-preview"]').exists()).toBe(
      true,
    )
    await overlapItems[1]?.trigger('click')
    await nextTick()
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])
    expect(wrapper.find('[data-test="studio-context-menu"]').exists()).toBe(
      false,
    )

    const actions = [
      ['toggle-hidden', 'toggleHiddenPrim'],
      ['toggle-lock', 'toggleLock'],
      ['order-forward', 'orderPrim'],
      ['order-backward', 'orderPrim'],
      ['copy', 'copyPrim'],
      ['remove', 'removePrim'],
    ] as const
    for (const [action, expectedEmit] of actions) {
      await openMenu()
      await wrapper
        .get(`[data-test="studio-ctx-action-${action}"]`)
        .trigger('click')
      expect(wrapper.emitted(expectedEmit)?.length ?? 0).toBeGreaterThan(0)
    }

    await wrapper.setProps({
      selectedPrim: 'small-inner',
      lockedPrims: new Set(['big-outer']),
    })
    await nextTick()
    await openMenu()
    const lockedRow = wrapper
      .findAll('[data-test="studio-ctx-overlap-item"]')
      .find((item) => item.attributes('data-prim-id') === 'big-outer')
    await lockedRow?.trigger('click')
    expect(wrapper.emitted('toggleLock')?.at(-1)).toEqual(['big-outer'])
    expect(wrapper.emitted('pickPrim')?.at(-1)).toEqual(['big-outer'])

    await wrapper.setProps({
      selectedPrim: 'big-outer',
      lockedPrims: new Set(['big-outer']),
    })
    await nextTick()
    expect(
      wrapper.get('[data-test="studio-prim-selection"]').classes(),
    ).toContain('t2so-sel--locked')
    expect(wrapper.find('[data-test="studio-edge-grab-top"]').exists()).toBe(
      false,
    )
  })

  /** 验证嵌套定位包含块内的 flow 图元转为自由定位时自动扣除包含块偏移。 */
  it('嵌套在 fill 盒内的 flow 图元通过右键转为自由定位时自动扣除包含块偏移', async () => {
    const nestedStyle = buildStyle({
      size: { w: 200, h: 120 },
      prims: [
        {
          id: 'frame',
          kind: 'box',
          at: { kind: 'fill', inset: [10, 0, 0, 12] },
          children: [
            {
              id: 'nested-txt',
              kind: 'txt',
              at: { kind: 'flow' },
              src: { kind: 'lit', text: '读数' },
            },
          ],
        },
      ],
    })
    const wrapper = mount(StyleStudioCanvas, {
      props: {
        nodeStyle: nestedStyle,
        selectedPrim: 'nested-txt',
        selectedPort: '',
      },
      global: { stubs: { Teleport: true } },
    })
    const host = wrapper.get('[data-test="studio-node-host"]')
      .element as HTMLElement
    host.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120)
    const frameEl = wrapper.get('[data-prim-id="frame"]').element as HTMLElement
    const txtEl = wrapper.get('[data-prim-id="nested-txt"]')
      .element as HTMLElement
    frameEl.getBoundingClientRect = () => new DOMRect(12, 10, 188, 110)
    txtEl.getBoundingClientRect = () => new DOMRect(52, 35, 40, 20)

    host.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 60,
        clientY: 42,
      }),
    )
    await nextTick()
    await wrapper
      .get('[data-test="studio-ctx-action-convert-abs"]')
      .trigger('click')
    const committed = wrapper
      .emitted('commitStyle')
      ?.at(-1)?.[0] as Twin2dNodeStyle
    const frame = committed.prims[0]
    const child = frame?.kind === 'box' ? frame.children[0] : undefined
    expect(child?.at).toMatchObject({ kind: 'abs', left: 40, top: 25 })
  })
})
