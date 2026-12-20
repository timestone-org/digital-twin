/** @fileoverview CanvasGrid 组件的底图、图案底、网格线与设计框遮罩契约测试。 */
import {
  Twin2dStage,
  __resetTwin2dAssets,
  configureTwin2dAssets,
  normalizeCanvas,
  twin2dImageUrl,
} from '@dt/twin2d'
import type { Twin2dCanvas } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import CanvasGrid from '@/pages/Twin2dEditor/components/CanvasGrid.vue'
import type { Twin2dViewport } from '@/pages/Twin2dEditor/scripts/viewportOps'

// 非方形测试画布配置
const CANVAS = normalizeCanvas({
  width: 400,
  height: 200,
  grid: 20,
  showGrid: true,
})

const VIEW: Twin2dViewport = { scale: 2, tx: -100, ty: -50 } // 含缩放与平移的测试视口

/**
 * 挂载画布网格组件。
 * @param view 当前视口变换参数
 * @param canvas 画布配置对象
 */
function mountGrid(view: Twin2dViewport, canvas: Twin2dCanvas = CANVAS) {
  return mount(CanvasGrid, { props: { canvas, view } })
}

/** 网格组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountGrid>

/**
 * 读取指定测试标识元素的内联样式字符串。
 * @param wrapper 组件挂载包装器
 * @param test 目标元素的 data-test 标识
 */
function styleOf(wrapper: Wrapper, test: string): string {
  return wrapper.get(`[data-test="${test}"]`).attributes('style') ?? ''
}

/**
 * 获取运行态舞台对应图层的内联样式。
 * @param canvas 画布配置对象
 * @param layer 目标图层名称
 */
function stageLayerStyle(canvas: Twin2dCanvas, layer: string): string {
  const wrapper = mount(Twin2dStage, {
    props: {
      canvas,
      nodes: [],
      edges: [],
      marks: [],
      nodeStyles: [],
      edgeStyles: [],
      containerSize: { w: 800, h: 400 },
      live: { resolveImage: twin2dImageUrl },
    },
  })
  const style = wrapper.get(`[data-layer="${layer}"]`).attributes('style') ?? ''
  wrapper.unmount()
  return style
}

afterEach(() => {
  __resetTwin2dAssets()
})

/** 验证底图与图案底的样式生成、对齐及层序契约。 */
describe('底图与图案底', () => {
  /** 验证底图路径与铺法写入内联样式。 */
  it('底图落进底层的内联样式里，铺法跟着配置走', () => {
    const canvas = normalizeCanvas({
      background: '/oss/plant.png',
      backgroundFit: 'contain',
    })

    expect(styleOf(mountGrid(VIEW, canvas), 'grid-background')).toContain(
      '--t2-bg: url("/oss/plant.png") center center / contain no-repeat',
    )
  })

  /** 验证素材引用通过注入的解析函数转换为 URL。 */
  it('素材引用走应用壳注入的那条解析', () => {
    configureTwin2dAssets({
      resolveIcon: (ref) => `/oss/icons/${ref.slice('asset:'.length)}`,
      resolveImage: (ref) => `/oss/${ref.slice('asset:'.length)}`,
    })
    const canvas = normalizeCanvas({ background: 'asset:7f3a' })

    expect(styleOf(mountGrid(VIEW, canvas), 'grid-background')).toContain(
      'url("/oss/7f3a")',
    )
  })

  /** 验证未注入素材解析器时素材底图不输出样式。 */
  it('没注入解析时素材引用一层都不画', () => {
    const canvas = normalizeCanvas({ background: 'asset:7f3a' })

    expect(styleOf(mountGrid(VIEW, canvas), 'grid-background')).toBe('')
  })

  /** 验证图案底配置生成对应的背景样式。 */
  it('图案底按配置出那一层的取值', () => {
    const canvas = normalizeCanvas({ pattern: 'dots', patternGap: 18 })

    const style = styleOf(mountGrid(VIEW, canvas), 'grid-pattern')
    expect(style).toContain('--t2-pattern: radial-gradient(')
    expect(style).toContain('background-size: 18px 18px')
  })

  /** 验证未配置底图与图案时对应图层无内联样式。 */
  it('底图留空、图案 none 时两层各自一条声明都不产', () => {
    const wrapper = mountGrid(VIEW)

    expect(styleOf(wrapper, 'grid-background')).toBe('')
    expect(styleOf(wrapper, 'grid-pattern')).toBe('')
  })

  /** 验证底图与图案底样式与运行态舞台完全一致。 */
  it('两层的取值与运行态舞台上那两层逐字相同', () => {
    const canvas = normalizeCanvas({
      background: 'linear-gradient(180deg, #04121f, #071a2c)',
      pattern: 'weave',
      patternGap: 26,
    })
    const wrapper = mountGrid(VIEW, canvas)

    expect(styleOf(wrapper, 'grid-background')).toBe(
      stageLayerStyle(canvas, 'background'),
    )
    expect(styleOf(wrapper, 'grid-pattern')).toBe(
      stageLayerStyle(canvas, 'pattern'),
    )
  })

  /** 验证底图与图案底按设计像素尺寸并应用视口缩放。 */
  it('底两层是设计像素加一个缩放，不是屏幕像素', () => {
    const style = styleOf(mountGrid(VIEW), 'grid-backdrop')

    expect(style).toContain('width: 400px')
    expect(style).toContain('height: 200px')
    expect(style).toContain('transform: scale(2)')
    expect(style).toContain('left: -100px')
  })

  /** 验证网格线图层叠加在背景层之上。 */
  it('网格线压在底两层之上', () => {
    const wrapper = mountGrid(VIEW)
    const order = [...wrapper.get('[data-test="grid"]').element.children].map(
      (el) => el.getAttribute('data-test'),
    )

    expect(order).toEqual(['grid-backdrop', 'grid-lines', 'grid-frame'])
  })

  /** 验证画布尺寸为非数值时底图容器收敛为零尺寸。 */
  it('画布宽高不是数时底两层收成零宽零高，而不是 NaN', () => {
    const broken: Twin2dCanvas = { ...CANVAS, width: Number.NaN }

    const style = styleOf(mountGrid(VIEW, broken), 'grid-backdrop')

    expect(style).toContain('width: 0px')
    expect(style).not.toContain('NaN')
  })
})

/** 验证网格线随视口变换与显隐开关的行为。 */
describe('网格线', () => {
  /** 验证网格间距与起点随缩放和平移同步更新。 */
  it('格距按当前倍率换算，起点跟着平移走', () => {
    const style = styleOf(mountGrid(VIEW), 'grid-lines')

    expect(style).toContain('--t2-grid-step: 40px')
    expect(style).toContain('--t2-grid-x: -100px')
    expect(style).toContain('--t2-grid-y: -50px')
  })

  /** 验证内联样式不包含硬编码网格线颜色。 */
  it('线色不进内联样式，只由样式表里那一个 token 出', () => {
    const style = styleOf(mountGrid(VIEW), 'grid-lines')

    expect(style).not.toContain('rgb')
    expect(style).not.toContain('#')
  })

  /** 验证关闭网格显示后仅保留设计框遮罩。 */
  it('画布关了网格就只剩设计框那一圈', () => {
    const wrapper = mountGrid(VIEW, normalizeCanvas({ showGrid: false }))

    expect(wrapper.find('[data-test="grid-lines"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="grid-frame"]').exists()).toBe(true)
  })

  /** 验证缩放过小导致格距不足时隐藏网格线层。 */
  it('缩到格距不足几个像素时整层不画', () => {
    const dense = mountGrid({ scale: 0.15, tx: 0, ty: 0 })
    const sparse = mountGrid({ scale: 0.25, tx: 0, ty: 0 })

    expect(dense.find('[data-test="grid-lines"]').exists()).toBe(false)
    expect(sparse.find('[data-test="grid-lines"]').exists()).toBe(true)
  })
})

/** 验证设计框遮罩随视口变换的尺寸与定位。 */
describe('设计框遮罩', () => {
  /** 验证遮罩矩形按视口变换计算屏幕坐标与尺寸。 */
  it('按视口把画布那块矩形摆到屏幕上', () => {
    const style = styleOf(mountGrid(VIEW), 'grid-frame')

    expect(style).toContain('left: -100px')
    expect(style).toContain('top: -50px')
    expect(style).toContain('width: 800px')
    expect(style).toContain('height: 400px')
  })

  /** 验证缩小视口时遮罩矩形同步等比缩小。 */
  it('缩小之后矩形跟着缩，不是恒定的设计尺寸', () => {
    const style = styleOf(
      mountGrid({ scale: 0.5, tx: 10, ty: 20 }),
      'grid-frame',
    )

    expect(style).toContain('width: 200px')
    expect(style).toContain('height: 100px')
    expect(style).toContain('left: 10px')
  })
})

/** 验证异常视口或画布数值不产生 NaN 样式。 */
describe('不产 NaN', () => {
  /** 验证视口包含 NaN 时网格与遮罩退回有限数值。 */
  it('视口带非有限值时两层都退到有限取值', () => {
    const wrapper = mountGrid({ scale: Number.NaN, tx: Number.NaN, ty: 0 })

    expect(styleOf(wrapper, 'grid-frame')).not.toContain('NaN')
    expect(styleOf(wrapper, 'grid-lines')).not.toContain('NaN')
  })

  /** 验证画布宽高异常时遮罩矩形仅异常维度归零。 */
  it('画布宽高不是数时矩形收成零宽零高，而不是整块消失', () => {
    const broken: Twin2dCanvas = { ...CANVAS, width: Number.NaN }

    const style = styleOf(mountGrid(VIEW, broken), 'grid-frame')

    expect(style).toContain('width: 0px')
    expect(style).toContain('height: 400px')
  })
})

/** 验证网格层作为纯装饰层不拦截指针事件。 */
describe('纯装饰', () => {
  /** 验证根节点禁用指针事件响应。 */
  it('整层不吃指针，画布上的点击照旧落到底下的层上', () => {
    const wrapper = mountGrid(VIEW)

    expect(styleOf(wrapper, 'grid')).toContain('pointer-events: none')
  })
})
