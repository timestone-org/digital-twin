/**
 * @fileoverview 视口坐标换算、缩放、平移、适应取景与舞台样式计算的单元测试。
 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_IDENTITY_VIEW,
  TWIN_2D_MAX_ZOOM,
  TWIN_2D_MIN_ZOOM,
  TWIN_2D_ZOOM_STEP,
  clampZoom,
  designPointAt,
  fitView,
  localPoint,
  panBy,
  stageStyle,
  toDesignPoint,
  toLocalPoint,
  zoomByFactor,
  zoomByWheel,
  zoomTo,
} from '@/pages/Twin2dEditor/scripts/viewportOps'
import type { Twin2dViewport } from '@/pages/Twin2dEditor/scripts/viewportOps'

const CANVAS = { width: 1000, height: 500 } // 示例设计画布尺寸
const VIEW: Twin2dViewport = { scale: 2, tx: -100, ty: -50 } // 示例非单位视口状态

/** 验证屏幕与设计坐标的双向换算及非法值兜底。 */
describe('坐标换算', () => {
  /** 验证客户端坐标减去宿主原点后得到宿主内坐标。 */
  it('指针坐标先减掉宿主原点才是宿主内坐标', () => {
    expect(
      localPoint({ left: 10, top: 20 }, { clientX: 30, clientY: 50 }),
    ).toEqual({ x: 20, y: 30 })
  })

  /** 验证屏幕与设计坐标变换互为逆运算。 */
  it('屏幕与设计两个方向是一对逆变换', () => {
    const design = { x: 123, y: 45 }

    expect(toDesignPoint(VIEW, toLocalPoint(VIEW, design))).toEqual(design)
  })

  /** 验证一步坐标换算与两步换算结果一致。 */
  it('一步到位的换算与分两步走结果相同', () => {
    const rect = { left: 10, top: 20 }
    const at = { clientX: 110, clientY: 70 }

    expect(designPointAt(VIEW, rect, at)).toEqual(
      toDesignPoint(VIEW, localPoint(rect, at)),
    )
  })

  /** 验证零倍率视口按单位倍率处理以避免无穷大。 */
  it('倍率为 0 的视口按 1 算，不出 Infinity', () => {
    expect(toDesignPoint({ scale: 0, tx: 0, ty: 0 }, { x: 5, y: 7 })).toEqual({
      x: 5,
      y: 7,
    })
  })

  /** 验证指针坐标含 NaN 时按零处理。 */
  it('指针坐标缺失时按 0 算，不把 NaN 传下去', () => {
    const at = localPoint({ left: 10, top: 20 }, { clientX: NaN, clientY: 4 })

    expect(at).toEqual({ x: -10, y: -16 })
  })
})

/** 验证缩放钳制、锚点不动性与非有限倍率兜底。 */
describe('缩放', () => {
  /** 验证缩放倍率被限制在上下限范围内且 NaN 回退为单位倍率。 */
  it('倍率夹在上下限之间', () => {
    expect(clampZoom(1000)).toBe(TWIN_2D_MAX_ZOOM)
    expect(clampZoom(0.0001)).toBe(TWIN_2D_MIN_ZOOM)
    expect(clampZoom(NaN)).toBe(1)
  })

  /** 验证缩放前后锚点对应的设计坐标保持不变。 */
  it('指针底下的设计坐标在缩放前后一动不动', () => {
    const anchor = { x: 240, y: 160 }
    const before = toDesignPoint(TWIN_2D_IDENTITY_VIEW, anchor)

    const next = zoomTo(TWIN_2D_IDENTITY_VIEW, 3, anchor)

    expect(next.scale).toBe(3)
    expect(toDesignPoint(next, anchor)).toEqual(before)
  })

  /** 验证滚轮负向滚动放大、正向滚动缩小。 */
  it('滚轮向上是放大、向下是缩小', () => {
    const anchor = { x: 0, y: 0 }

    expect(zoomByWheel(TWIN_2D_IDENTITY_VIEW, -100, anchor).scale).toBeCloseTo(
      TWIN_2D_ZOOM_STEP,
    )
    expect(zoomByWheel(TWIN_2D_IDENTITY_VIEW, 100, anchor).scale).toBeCloseTo(
      1 / TWIN_2D_ZOOM_STEP,
    )
  })

  /** 验证单次极大滚轮增量的缩放步数受上限限制。 */
  it('触控板甩出的巨大增量最多顶三档', () => {
    const scaled = zoomByWheel(TWIN_2D_IDENTITY_VIEW, -99999, { x: 0, y: 0 })

    expect(scaled.scale).toBeCloseTo(TWIN_2D_ZOOM_STEP ** 3)
  })

  /** 验证工具栏倍增缩放以视口中心为固定锚点。 */
  it('工具栏那一档锚在视口正中，中心底下的设计坐标不动', () => {
    const box = { width: 400, height: 300 }
    const center = { x: 200, y: 150 }
    const before = toDesignPoint(TWIN_2D_IDENTITY_VIEW, center)

    const next = zoomByFactor(TWIN_2D_IDENTITY_VIEW, box, 2)

    expect(next.scale).toBe(2)
    expect(toDesignPoint(next, center)).toEqual(before)
  })

  /** 验证非有限缩放因子不会改变当前倍率。 */
  it('倍率给了非有限值时按不变一档算', () => {
    expect(zoomByFactor(VIEW, { width: 400, height: 300 }, NaN).scale).toBe(2)
  })
})

/** 验证视口平移及非有限位移兜底。 */
describe('平移', () => {
  /** 验证平移仅更新偏移量而不改变缩放倍率。 */
  it('按屏幕位移挪，倍率不变', () => {
    expect(panBy(VIEW, 10, -3)).toEqual({ scale: 2, tx: -90, ty: -53 })
  })

  /** 验证位移含非有限值时保持视口不变。 */
  it('位移是非有限值时原地不动', () => {
    expect(panBy(VIEW, NaN, NaN)).toEqual(VIEW)
  })
})

/** 验证适应取景计算的等比居中、留白与零尺寸兜底。 */
describe('适应取景', () => {
  /** 验证画布等比缩放并居中显示在容器中。 */
  it('整张画布等比缩进容器并居中', () => {
    const fit = fitView(CANVAS, { width: 400, height: 400 }, 0)

    expect(fit).toEqual({ scale: 0.4, tx: 0, ty: 100 })
  })

  /** 验证留白比例会相应缩小适配倍率。 */
  it('留白按比例吃掉一圈', () => {
    const fit = fitView(CANVAS, { width: 400, height: 400 }, 0.5)

    expect(fit.scale).toBeCloseTo(0.2)
  })

  /** 验证过大留白比例被钳制到安全上限。 */
  it('留白比例越界时夹到一半', () => {
    const fit = fitView(CANVAS, { width: 400, height: 400 }, 9)

    expect(fit.scale).toBeCloseTo(0.2)
  })

  /** 验证零尺寸容器返回单位视口。 */
  it('容器宽高为 0 时回单位视口而不是 NaN', () => {
    const fit = fitView(CANVAS, { width: 0, height: 0 })

    expect(fit).toEqual({ scale: 1, tx: 0, ty: 0 })
  })

  /** 验证零尺寸画布返回单位视口。 */
  it('画布宽高为 0 时同样回单位视口', () => {
    const fit = fitView({ width: 0, height: 0 }, { width: 400, height: 400 })

    expect(fit).toEqual({ scale: 1, tx: 0, ty: 0 })
  })

  /** 验证容器尺寸包含 NaN 时仍输出有限数值。 */
  it('容器尺寸不是数时也不产出 NaN', () => {
    const fit = fitView(CANVAS, { width: NaN, height: 400 })

    expect(Number.isFinite(fit.scale) && Number.isFinite(fit.tx)).toBe(true)
  })
})

/** 验证舞台 CSS 变换样式生成结果。 */
describe('舞台样式', () => {
  /** 验证变换字符串按平移与缩放顺序输出并与换算口径一致。 */
  it('变换串与坐标换算是同一条式子：先缩放后平移', () => {
    expect(stageStyle(VIEW, CANVAS)).toEqual({
      width: '1000px',
      height: '500px',
      transform: 'translate(-100px, -50px) scale(2)',
      transformOrigin: '0 0',
    })
  })
})
