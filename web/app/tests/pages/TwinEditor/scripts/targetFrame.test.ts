/** @fileoverview 验证目标视口尺寸校验、比例样式变量生成与预览框等比缩放计算。 */
import { describe, expect, it } from 'vitest'

import {
  isUsableTargetSize,
  previewBoxOf,
  targetFrameVars,
} from '@/pages/TwinEditor/scripts/targetFrame'

/** 验证目标尺寸有效性判断的边界条件。 */
describe('isUsableTargetSize', () => {
  /** 验证宽高均为正数时判定尺寸可用。 */
  it('两条边都为正才算数', () => {
    expect(isUsableTargetSize({ width: 1280, height: 720 })).toBe(true)
  })

  /** 验证缺失或非正尺寸判定为不可用。 */
  it.each([
    ['没给', undefined],
    ['宽是 0', { width: 0, height: 720 }],
    ['高是负数', { width: 1280, height: -1 }],
  ])('%s 时当没给', (_name, size) => {
    expect(isUsableTargetSize(size)).toBe(false)
  })
})

/** 验证目标比例样式变量的生成规则。 */
describe('targetFrameVars', () => {
  /** 验证有效宽高输出对应的样式变量映射。 */
  it('把宽高原样交给样式表', () => {
    expect(targetFrameVars({ width: 1280, height: 720 })).toEqual({
      '--twin-frame-w': '1280',
      '--twin-frame-h': '720',
    })
  })

  /** 验证无效或缺失尺寸时不返回比例样式变量。 */
  it('尺寸不合法就不锁比例，交给样式表铺满', () => {
    expect(targetFrameVars({ width: 0, height: 600 })).toBeUndefined()
    expect(targetFrameVars(undefined)).toBeUndefined()
  })
})

const LIMIT = { width: 320, height: 220 } // 预览框最大包围尺寸

/** 验证预览框在限制范围内保持目标宽高比的缩放计算。 */
describe('previewBoxOf', () => {
  /** 验证横宽目标按受限最紧的边等比缩放。 */
  it('按更紧的那条边缩，比例不变', () => {
    expect(previewBoxOf({ width: 1280, height: 720 }, LIMIT)).toEqual({
      width: 320,
      height: 180,
      scale: 0.25,
    })
  })

  /** 验证竖长目标按高度上限等比缩放。 */
  it('竖长的格子按高度缩，不是按宽度', () => {
    expect(previewBoxOf({ width: 400, height: 800 }, LIMIT)).toEqual({
      width: 110,
      height: 220,
      scale: 0.275,
    })
  })

  /** 验证目标小于限制框时等比放大至贴合上限。 */
  it('格子比上限框还小就放大', () => {
    expect(previewBoxOf({ width: 160, height: 110 }, LIMIT)).toEqual({
      width: 320,
      height: 220,
      scale: 2,
    })
  })
})
