/** @fileoverview 验证菜单浮层定位、翻向、宽度钳制与缩放换算契约。 */
import { describe, expect, it } from 'vitest'

import { computeMenuPosition, measureMenu } from '../../src/overlay/placement'

const VIEWPORT = { viewportWidth: 1000, viewportHeight: 800 } // 基准视口
const TRIGGER = { top: 100, bottom: 140, left: 200, width: 160 } // 基准触发器

/** 验证菜单浮层定位计算在常规、钳制与缩放场景下的契约。 */
describe('computeMenuPosition', () => {
  /** 验证下方空间充足时向下展开。 */
  it('下方够用时向下展开', () => {
    const result = computeMenuPosition({
      trigger: TRIGGER,
      menuHeight: 200,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.placement).toBe('bottom')
    expect(result.style.top).toBe('146px')
  })

  /** 验证下方不足且上方更宽裕时向上展开。 */
  it('下方放不下且上方更宽裕时翻到上方', () => {
    const result = computeMenuPosition({
      trigger: { top: 700, bottom: 740, left: 200, width: 160 },
      menuHeight: 200,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.placement).toBe('top')
    expect(result.style.bottom).toBe('106px')
  })

  /** 验证两侧空间均不足时选择较大一侧。 */
  it('两边都放不下时选空间更大的一侧', () => {
    const result = computeMenuPosition({
      trigger: { top: 500, bottom: 540, left: 200, width: 160 },
      menuHeight: 999,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.placement).toBe('top')
  })

  /** 验证两侧空间相等时保持原方向。 */
  it('两侧空间相等时不翻——相等还翻会在临界点上来回抖', () => {
    const result = computeMenuPosition({
      trigger: { top: 380, bottom: 420, left: 200, width: 160 },
      menuHeight: 999,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.placement).toBe('bottom')
  })

  /** 验证菜单高度为零时不触发翻向。 */
  it('高度为 0（尚未量到）时不翻向', () => {
    const result = computeMenuPosition({
      trigger: { top: 780, bottom: 799, left: 200, width: 160 },
      menuHeight: 0,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.placement).toBe('bottom')
  })

  /** 验证默认宽度跟随触发器宽度。 */
  it('宽度跟随 trigger', () => {
    const result = computeMenuPosition({
      trigger: TRIGGER,
      menuHeight: 100,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.style.width).toBe('160px')
  })

  /** 验证贴近右边缘时向左收拢在视口内。 */
  it('贴右边时向左收，不越出视口', () => {
    const result = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 960, width: 160 },
      menuHeight: 100,
      placement: 'bottom',
      ...VIEWPORT,
    })
    expect(result.style.left).toBe('840px')
  })

  /** 验证视口窄于浮层时左坐标钳制为零。 */
  it('视口比浮层还窄时贴左边，不给负值', () => {
    const result = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 10, width: 400 },
      menuHeight: 100,
      placement: 'bottom',
      viewportWidth: 300,
      viewportHeight: 800,
    })
    expect(result.style.left).toBe('0px')
  })

  /** 验证固定宽度模式独立于触发器并限制在视口内。 */
  it('menuWidth 为固定像素时独立于 trigger 宽度并钳制在视口内', () => {
    const wider = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 200, width: 140 },
      menuHeight: 100,
      placement: 'bottom',
      menuWidth: 240,
      ...VIEWPORT,
    })
    expect(wider.style.width).toBe('240px')
    expect(wider.style.left).toBe('200px')

    const nearRight = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 840, width: 140 },
      menuHeight: 100,
      placement: 'bottom',
      menuWidth: 240,
      ...VIEWPORT,
    })
    expect(nearRight.style.width).toBe('240px')
    expect(nearRight.style.left).toBe('752px')
  })

  /** 验证自适应宽度模式采用内容宽度且不窄于触发器。 */
  it('menuWidth 为 auto 时用 max-content 扩宽且不窄于 trigger', () => {
    const result = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 820, width: 140 },
      menuHeight: 100,
      placement: 'bottom',
      menuWidth: 'auto',
      menuMeasuredWidth: 260,
      ...VIEWPORT,
    })
    expect(result.style.width).toBe('max-content')
    expect(result.style.minWidth).toBe('140px')
    expect(result.style.maxWidth).toBe('984px')
    expect(result.style.left).toBe('732px')
  })

  /** 验证无效宽度值回退为跟随触发器宽度。 */
  it('无效数字 menuWidth 回退到跟随 trigger', () => {
    const result = computeMenuPosition({
      trigger: TRIGGER,
      menuHeight: 100,
      placement: 'bottom',
      menuWidth: -20,
      ...VIEWPORT,
    })
    expect(result.style.width).toBe('160px')
  })

  /** 验证缩放场景下保持局部宽度并输出缩放比例与变换原点。 */
  it('祖先存在 CSS 缩放时保持局部宽度并输出 scale 与原点', () => {
    const fixed = computeMenuPosition({
      trigger: { top: 100, bottom: 164, left: 1632, width: 336 },
      menuHeight: 120,
      placement: 'bottom',
      menuWidth: 210,
      scale: 2,
      viewportWidth: 3840,
      viewportHeight: 2160,
    })
    expect(fixed.placement).toBe('bottom')
    expect(fixed.style.width).toBe('210px')
    expect(fixed.style.left).toBe('1632px')
    expect(fixed.style.top).toBe('176px')
    expect(fixed.style.scale).toBe('2')
    expect(fixed.style.transformOrigin).toBe('top left')

    const autoScaled = computeMenuPosition({
      trigger: { top: 100, bottom: 164, left: 3600, width: 336 },
      menuHeight: 120,
      placement: 'bottom',
      menuWidth: 'auto',
      menuMeasuredWidth: 220,
      scale: 2,
      viewportWidth: 3840,
      viewportHeight: 2160,
    })
    expect(autoScaled.style.minWidth).toBe('168px')
    expect(autoScaled.style.width).toBe('max-content')
    expect(autoScaled.style.maxWidth).toBe('1912px')
    expect(autoScaled.style.left).toBe('3392px')
    expect(autoScaled.style.scale).toBe('2')

    const followTrigger = computeMenuPosition({
      trigger: { top: 100, bottom: 140, left: 200, width: 112 },
      menuHeight: 120,
      placement: 'bottom',
      scale: 0.5,
      viewportWidth: 1000,
      viewportHeight: 800,
    })
    expect(followTrigger.style.width).toBe('224px')
    expect(followTrigger.style.scale).toBe('0.5')
  })

  /** 验证缩放场景下按视觉高度翻向并切换变换原点。 */
  it('缩放后按视觉高度翻转到上方并切到 bottom left 原点', () => {
    const flipped = computeMenuPosition({
      trigger: { top: 500, bottom: 720, left: 200, width: 336 },
      menuHeight: 100,
      placement: 'bottom',
      menuWidth: 210,
      scale: 2,
      viewportWidth: 3840,
      viewportHeight: 800,
    })
    expect(flipped.placement).toBe('top')
    expect(flipped.style.bottom).toBe('312px')
    expect(flipped.style.scale).toBe('2')
    expect(flipped.style.transformOrigin).toBe('bottom left')
  })

  /** 验证无效缩放比例回退为 1 且不输出变换样式。 */
  it('无效 scale 值回退到 1，不写多余变换属性', () => {
    const zeroScale = computeMenuPosition({
      trigger: TRIGGER,
      menuHeight: 100,
      placement: 'bottom',
      scale: 0,
      ...VIEWPORT,
    })
    const negativeScale = computeMenuPosition({
      trigger: TRIGGER,
      menuHeight: 100,
      placement: 'bottom',
      scale: -2,
      ...VIEWPORT,
    })
    expect(zeroScale.style.scale).toBeUndefined()
    expect(zeroScale.style.transformOrigin).toBeUndefined()
    expect(negativeScale.style.scale).toBeUndefined()
  })
})

/**
 * 构造带自定义布局宽度与包围盒的模拟触发器元素。
 * @param offsetWidth 模拟的布局宽度
 * @param rect 模拟的渲染包围盒
 */
function mockTriggerRoot(
  offsetWidth: number,
  rect: {
    top: number
    bottom: number
    left: number
    right: number
    width: number
    height: number
  },
): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'offsetWidth', { value: offsetWidth })
  el.getBoundingClientRect = () => ({
    ...rect,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  })
  return el
}

/** 验证菜单测量函数的缩放探测与空节点行为。 */
describe('measureMenu', () => {
  /** 验证缩放触发器输出 scale 样式而未缩放或空节点省略变换属性。 */
  it('触发器受缩放时写入对应 scale，未缩放或未挂载时省略', () => {
    expect(
      measureMenu({ root: null, menuHeight: 0, placement: 'bottom' }),
    ).toEqual({})

    const scaled = measureMenu({
      root: mockTriggerRoot(168, {
        top: 1574,
        bottom: 1638,
        left: 1632,
        right: 1968,
        width: 336,
        height: 64,
      }),
      menuHeight: 200,
      placement: 'top',
      menuWidth: 210,
      menuMeasuredWidth: 210,
    })
    expect(scaled.width).toBe('210px')
    expect(scaled.scale).toBe('2')
    expect(scaled.transformOrigin).toBe('bottom left')

    const plainRoot = mockTriggerRoot(168, {
      top: 100,
      bottom: 140,
      left: 200,
      right: 368,
      width: 168,
      height: 40,
    })
    expect(
      measureMenu({ root: plainRoot, menuHeight: 100, placement: 'bottom' })
        .scale,
    ).toBeUndefined()

    const collapsedRoot = mockTriggerRoot(0, {
      top: 100,
      bottom: 140,
      left: 200,
      right: 200,
      width: 0,
      height: 40,
    })
    expect(
      measureMenu({
        root: collapsedRoot,
        menuHeight: 100,
        placement: 'bottom',
      }).scale,
    ).toBeUndefined()
  })
})
