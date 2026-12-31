/** @fileoverview 验证内容自适应浮层的主轴定位、翻转、对齐、视口钳制与箭头回指契约。 */
import { describe, expect, it } from 'vitest'

import { computeAnchoredPosition } from '../../src/overlay/placement'
import type { AnchoredPositionInput } from '../../src/overlay/placement'

const VIEWPORT = { viewportWidth: 1000, viewportHeight: 800 } // 基准视口
const CENTERED = { top: 400, bottom: 420, left: 450, right: 550 } // 居中触发器

/**
 * 基于默认视口与触发器参数计算锚点浮层位置。
 * @param overrides 覆盖默认定位输入的选项
 */
function place(overrides: Partial<AnchoredPositionInput> = {}) {
  return computeAnchoredPosition({
    trigger: CENTERED,
    overlay: { width: 200, height: 100 },
    side: 'bottom',
    ...VIEWPORT,
    ...overrides,
  })
}

/**
 * 将像素样式字符串解析为数值。
 * @param value 待解析的像素样式值
 */
function px(value: string | undefined): number {
  return Number.parseFloat(value ?? '')
}

/** 验证四个主轴方向的偏移与间距行为。 */
describe('主轴', () => {
  /** 验证下方定位落在触发器下缘并保留间距。 */
  it('bottom 落在触发器下方，留出 gutter', () => {
    expect(px(place({ side: 'bottom', gutter: 8 }).style.top)).toBe(428)
  })

  /** 验证上方定位扣除浮层自身高度与间距。 */
  it('top 落在触发器上方，要扣掉浮层自身高度', () => {
    expect(px(place({ side: 'top', gutter: 8 }).style.top)).toBe(292)
  })

  /** 验证右侧定位落在触发器右缘并保留间距。 */
  it('right 落在触发器右侧', () => {
    expect(px(place({ side: 'right', gutter: 8 }).style.left)).toBe(558)
  })

  /** 验证左侧定位扣除浮层自身宽度与间距。 */
  it('left 落在触发器左侧，要扣掉浮层自身宽度', () => {
    expect(px(place({ side: 'left', gutter: 8 }).style.left)).toBe(242)
  })

  /** 验证未传间距时仍保留默认间隔。 */
  it('缺省 gutter 也留了间距，不贴死在触发器上', () => {
    expect(px(place({ side: 'bottom' }).style.top)).toBeGreaterThan(420)
  })
})

/** 验证浮层空间不足时的自动翻转契约。 */
describe('翻转', () => {
  /** 验证当前方向空间充足时保持原方向。 */
  it('空间够时不翻', () => {
    expect(place({ side: 'bottom' }).side).toBe('bottom')
  })

  /** 验证下方不足且上方更宽裕时翻转至上方。 */
  it('下方放不下且上方更宽裕时翻到上面', () => {
    const result = place({
      trigger: { top: 700, bottom: 720, left: 450, right: 550 },
      side: 'bottom',
    })
    expect(result.side).toBe('top')
  })

  /** 验证上方不足且下方更宽裕时翻转至下方。 */
  it('上方放不下且下方更宽裕时翻到下面', () => {
    const result = place({
      trigger: { top: 20, bottom: 40, left: 450, right: 550 },
      side: 'top',
    })
    expect(result.side).toBe('bottom')
  })

  /** 验证两侧空间均不足时保持原方向。 */
  it('⚠ 两边都放不下时不翻：翻过去只是换个地方被裁', () => {
    const result = place({
      trigger: { top: 380, bottom: 420, left: 450, right: 550 },
      overlay: { width: 200, height: 900 },
      side: 'bottom',
    })
    expect(result.side).toBe('bottom')
  })

  /** 验证右侧不足且左侧更宽裕时翻转至左侧。 */
  it('横向同理：右边放不下且左边更宽裕时翻到左边', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 900, right: 960 },
      side: 'right',
    })
    expect(result.side).toBe('left')
  })

  /** 验证浮层尺寸为零时不触发翻转。 */
  it('⚠ 首帧量不到尺寸时不翻，避免浮层出现的瞬间跳一下', () => {
    const result = place({
      trigger: { top: 780, bottom: 800, left: 450, right: 550 },
      overlay: { width: 0, height: 0 },
      side: 'bottom',
    })
    expect(result.side).toBe('bottom')
  })
})

/** 验证交叉轴对齐方式的定位结果。 */
describe('自由轴对齐', () => {
  /** 验证默认居中对齐于触发器。 */
  it('缺省居中于触发器', () => {
    expect(px(place().style.left)).toBe(400)
  })

  /** 验证 start 对齐时与触发器左缘齐平。 */
  it('start 与触发器左边对齐', () => {
    expect(px(place({ align: 'start' }).style.left)).toBe(450)
  })

  /** 验证 end 对齐时与触发器右缘齐平。 */
  it('end 与触发器右边对齐', () => {
    expect(px(place({ align: 'end' }).style.left)).toBe(350)
  })

  /** 验证侧向浮层按纵轴起始边对齐。 */
  it('竖直方向的浮层按上下对齐', () => {
    expect(px(place({ side: 'right', align: 'start' }).style.top)).toBe(400)
  })
})

/** 验证浮层在视口边缘处的钳制契约。 */
describe('夹进视口', () => {
  /** 验证触发器贴左时浮层左坐标不小于安全边距。 */
  it('触发器贴左边时浮层不越出左边界', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 0, right: 40 },
    })
    expect(px(result.style.left)).toBe(8)
  })

  /** 验证触发器贴右时浮层不超出右边界。 */
  it('触发器贴右边时浮层不越出右边界', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 960, right: 1000 },
    })
    expect(px(result.style.left)).toBe(792)
  })

  /** 验证浮层宽于视口时仍保留左侧安全边距。 */
  it('⚠ 视口比浮层还窄时保左上角，不推成负坐标', () => {
    const result = place({
      overlay: { width: 2000, height: 100 },
      viewportWidth: 300,
    })
    expect(px(result.style.left)).toBe(8)
  })
})

/** 验证浮层箭头相对于触发器中心的偏移契约。 */
describe('箭头回指', () => {
  /** 验证居中对齐时箭头位于浮层中点。 */
  it('居中时箭头落在浮层正中', () => {
    expect(place().arrowOffset).toBe(100)
  })

  /** 验证浮层被钳制到边沿时箭头仍指向触发器中心。 */
  it('⚠ 浮层被夹到边上后，箭头跟着触发器中心走而不是继续居中', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 0, right: 40 },
    })
    expect(result.arrowOffset).toBe(12)
  })

  /** 验证箭头偏移不低于左端安全距离。 */
  it('箭头离两端至少留出安全距离，不顶到圆角上', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 0, right: 4 },
    })
    expect(result.arrowOffset).toBeGreaterThanOrEqual(10)
  })

  /** 验证触发器偏右时箭头停留在右端安全距离内。 */
  it('浮层被夹住而触发器仍在更右侧时，箭头停在右端安全线上', () => {
    const result = place({
      trigger: { top: 400, bottom: 420, left: 996, right: 1000 },
      align: 'start',
    })
    expect(result.arrowOffset).toBe(190)
  })
})
