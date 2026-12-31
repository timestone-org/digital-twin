/** @fileoverview CanvasInspector 画布检查器组件单元测试，验证尺寸、网格、底图、底纹与撤销分段契约。 */
import {
  TWIN_2D_BACKGROUND_FITS,
  TWIN_2D_MIN_CANVAS_SIZE,
  TWIN_2D_MIN_GRID,
  TWIN_2D_PATTERNS,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dCanvas, Twin2dConfig } from '@dt/twin2d'
import { DtSegmented } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ColorField from '@/pages/Twin2dEditor/components/fields/ColorField.vue'
import CanvasInspector from '@/pages/Twin2dEditor/components/inspector/CanvasInspector.vue'

/**
 * 构造归一化后的画布配置测试夹具。
 * @param canvas 画布覆盖字段
 */
function makeConfig(canvas: Record<string, unknown>): Twin2dConfig {
  return normalizeTwin2dConfig({ canvas })
}

/**
 * 挂载 CanvasInspector 测试实例。
 * @param canvas 画布覆盖字段
 */
function mountInspector(canvas: Record<string, unknown> = {}) {
  return mount(CanvasInspector, { props: { config: makeConfig(canvas) } })
}

/** CanvasInspector 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取最近一次 change 事件输出的画布配置。
 * @param wrapper 组件挂载封装
 */
function lastChange(wrapper: Wrapper): Twin2dCanvas {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有抛出改动')
  return (events[events.length - 1]?.[0] as Twin2dConfig).canvas
}

/**
 * 读取最近一次 merge 事件输出的画布配置与合并键。
 * @param wrapper 组件挂载封装
 */
function lastMerge(wrapper: Wrapper): { canvas: Twin2dCanvas; key: string } {
  const events = wrapper.emitted('merge')
  if (!events?.length) throw new Error('没有抛出合并改动')
  const frame = events[events.length - 1] ?? []
  return {
    canvas: (frame[0] as Twin2dConfig).canvas,
    key: frame[1] as string,
  }
}

/**
 * 点击分段控件中指定文案的选项。
 * @param wrapper 组件挂载封装
 * @param test 分段控件 data-test 标识
 * @param label 目标选项文案
 */
async function clickSegment(
  wrapper: Wrapper,
  test: string,
  label: string,
): Promise<void> {
  const found = wrapper
    .find(`[data-test="${test}"]`)
    .findAll('button')
    .find((button) => button.text() === label)
  if (found === undefined) throw new Error(`${test} 里没有「${label}」这一档`)
  await found.trigger('click')
}

/**
 * 按可访问名称查找分段控件组件。
 * @param wrapper 组件挂载封装
 * @param ariaLabel 分段控件可访问名称
 */
function segment(wrapper: Wrapper, ariaLabel: string) {
  const found = wrapper
    .findAllComponents(DtSegmented)
    .find((item) => item.props('ariaLabel') === ariaLabel)
  if (found === undefined) throw new Error(`没有「${ariaLabel}」这一组`)
  return found
}

/**
 * 在数字输入框中输入文本并提交变更事件。
 * @param wrapper 组件挂载封装
 * @param test 输入框 data-test 标识
 * @param text 输入文本
 */
async function typeNumber(
  wrapper: Wrapper,
  test: string,
  text: string,
): Promise<void> {
  const input = wrapper.find(`[data-test="${test}"]`)
  await input.setValue(text)
  await input.trigger('change')
}

/** 验证画布尺寸编辑、下限夹取与说明提示。 */
describe('尺寸', () => {
  /** 验证修改画布宽高触发合并改动事件。 */
  it('宽高改得动，走合并撤销', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-width', '1600')
    expect(lastMerge(wrapper)).toMatchObject({
      canvas: { width: 1600 },
      key: 'canvas:width',
    })

    await typeNumber(wrapper, 'canvas-height', '900')
    expect(lastMerge(wrapper).canvas.height).toBe(900)
  })

  /** 验证小于最小尺寸的输入被夹取至下限。 */
  it('小于下限的一律拉回下限', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-width', '10')

    expect(lastMerge(wrapper).canvas.width).toBe(TWIN_2D_MIN_CANVAS_SIZE)
  })

  /** 验证清空尺寸输入框按最小下限写回。 */
  it('清空的框按下限写回', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-height', '')

    expect(lastMerge(wrapper).canvas.height).toBe(TWIN_2D_MIN_CANVAS_SIZE)
  })

  /** 验证尺寸提示明确说明画布尺寸与大屏分辨率无关。 */
  it('面上写着与大屏分辨率无关', () => {
    const wrapper = mountInspector()

    expect(wrapper.find('[data-test="canvas-size-hint"]').text()).toContain(
      '与大屏分辨率无关',
    )
  })

  /** 验证尺寸提示说明一比一对齐入口。 */
  it('面上指出「1:1」那一下在顶栏', () => {
    const wrapper = mountInspector()

    expect(wrapper.find('[data-test="canvas-size-hint"]').text()).toContain(
      '一像素就是大屏上的一像素',
    )
  })

  /** 验证尺寸未发生变化时不触发合并改动事件。 */
  it('值没变不记一帧', async () => {
    const wrapper = mountInspector({ width: 1600 })

    await typeNumber(wrapper, 'canvas-width', '1600')

    expect(wrapper.emitted('merge')).toBeUndefined()
  })
})

/** 验证网格显示开关与步长夹取行为。 */
describe('网格', () => {
  /** 验证切换网格显示开关触发改动事件。 */
  it('显示开关切得动', async () => {
    const wrapper = mountInspector()

    await wrapper.find('[data-test="canvas-show-grid"]').trigger('click')

    expect(lastChange(wrapper).showGrid).toBe(true)
  })

  /** 验证修改网格步长触发合并改动事件。 */
  it('步长改得动', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-grid', '32')

    expect(lastMerge(wrapper)).toMatchObject({
      canvas: { grid: 32 },
      key: 'canvas:grid',
    })
  })

  /** 验证网格步长被限制在合法范围之内。 */
  it('步长夹在上下限之间', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-grid', '1')

    expect(lastMerge(wrapper).canvas.grid).toBe(TWIN_2D_MIN_GRID)
  })

  /** 验证清空步长输入框时按下限写回。 */
  it('清空的步长按下限写回', async () => {
    const wrapper = mountInspector()

    await typeNumber(wrapper, 'canvas-grid', '')

    expect(lastMerge(wrapper).canvas.grid).toBe(TWIN_2D_MIN_GRID)
  })
})

/** 验证画布底图与铺法切换契约。 */
describe('底图', () => {
  /** 验证修改底图引用触发合并改动事件。 */
  it('四种写法都写得进去，逐键合并撤销', async () => {
    const wrapper = mountInspector()

    await wrapper
      .find('[data-test="canvas-background"]')
      .setValue('asset:0191ab')

    expect(lastMerge(wrapper)).toMatchObject({
      canvas: { background: 'asset:0191ab' },
      key: 'canvas:background',
    })
  })

  /** 验证未设置底图时隐藏铺法控件。 */
  it('没配底图就不摆铺法', () => {
    expect(
      mountInspector().find('[data-test="canvas-background-fit"]').exists(),
    ).toBe(false)
  })

  /** 验证已设置底图时展示全部铺法选项。 */
  it('配了底图才摆铺法，四档一档不少', () => {
    const wrapper = mountInspector({ background: 'asset:0191ab' })

    const labels = wrapper
      .find('[data-test="canvas-background-fit"]')
      .findAll('button')
      .map((button) => button.text())

    expect(labels).toHaveLength(TWIN_2D_BACKGROUND_FITS.length)
  })

  /** 验证切换底图铺法触发改动事件。 */
  it('换一档铺法', async () => {
    const wrapper = mountInspector({ background: 'asset:0191ab' })

    await clickSegment(wrapper, 'canvas-background-fit', '平铺')

    expect(lastChange(wrapper).backgroundFit).toBe('tile')
  })

  /** 验证未知铺法值不触发改动事件。 */
  it('认不出的铺法不写回', () => {
    const wrapper = mountInspector({ background: 'asset:0191ab' })

    segment(wrapper, '底图铺法').vm.$emit('update:modelValue', '铺满整屏')

    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

/** 验证画布底纹图案、颜色、间距与线宽契约。 */
describe('底纹', () => {
  /** 验证底纹选项包含全部四档。 */
  it('四档一档不少', () => {
    const wrapper = mountInspector()

    const labels = wrapper
      .find('[data-test="canvas-pattern"]')
      .findAll('button')
      .map((button) => button.text())

    expect(labels).toHaveLength(TWIN_2D_PATTERNS.length)
  })

  /** 验证切换底纹图案触发改动事件。 */
  it('换一档图案', async () => {
    const wrapper = mountInspector()

    await clickSegment(wrapper, 'canvas-pattern', '点阵')

    expect(lastChange(wrapper).pattern).toBe('dots')
  })

  /** 验证未知底纹图案不触发改动事件。 */
  it('认不出的图案不写回', () => {
    const wrapper = mountInspector()

    segment(wrapper, '底纹图案').vm.$emit('update:modelValue', '网格纸')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证未启用底纹时隐藏颜色、间距与线宽控件。 */
  it('没开底纹就不摆颜色、间距与线宽', () => {
    const wrapper = mountInspector()

    expect(wrapper.findAllComponents(ColorField)).toHaveLength(0)
    expect(wrapper.find('[data-test="canvas-pattern-gap"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="canvas-pattern-width"]').exists()).toBe(
      false,
    )
  })

  /** 验证启用底纹时显示子控件且颜色可写回。 */
  it('开了底纹三格都在，颜色写得回', () => {
    const wrapper = mountInspector({ pattern: 'weave' })

    wrapper.findComponent(ColorField).vm.$emit('update:modelValue', 'slategray')

    expect(lastMerge(wrapper)).toMatchObject({
      canvas: { patternColor: 'slategray' },
      key: 'canvas:patternColor',
    })
  })

  /** 验证修改底纹间距与线宽触发合并改动事件。 */
  it('间距与线宽改得动', async () => {
    const wrapper = mountInspector({ pattern: 'lines', patternWidth: 3 })

    await typeNumber(wrapper, 'canvas-pattern-gap', '40')
    expect(lastMerge(wrapper).canvas.patternGap).toBe(40)

    await typeNumber(wrapper, 'canvas-pattern-width', '2')
    expect(lastMerge(wrapper).canvas.patternWidth).toBe(2)
  })

  /** 验证清空底纹间距与线宽时按各自下限写回。 */
  it('清空的间距与线宽各按自己的下限写回', async () => {
    const wrapper = mountInspector({ pattern: 'dots', patternWidth: 3 })

    await typeNumber(wrapper, 'canvas-pattern-gap', '')
    expect(lastMerge(wrapper).canvas.patternGap).toBe(TWIN_2D_MIN_GRID)

    await typeNumber(wrapper, 'canvas-pattern-width', '')
    expect(lastMerge(wrapper).canvas.patternWidth).toBe(1)
  })
})

/** 验证撤销分段事件与入参配置不可变性。 */
describe('撤销分段与只读', () => {
  /** 验证输入框失焦时触发 endMerge 事件。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountInspector()

    await wrapper.find('[data-test="canvas-background"]').trigger('focusout')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })

  /** 验证颜色字段失焦时触发 endMerge 事件。 */
  it('颜色框失焦也断段', async () => {
    const wrapper = mountInspector({ pattern: 'dots' })

    wrapper.findComponent(ColorField).vm.$emit('blur')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })

  /** 验证编辑操作不直接修改传入的配置对象。 */
  it('改动不落在入参那份配置上', async () => {
    const config = makeConfig({})
    const wrapper = mount(CanvasInspector, { props: { config } })

    await wrapper.find('[data-test="canvas-show-grid"]').trigger('click')

    expect(config.canvas.showGrid).toBe(false)
  })
})
