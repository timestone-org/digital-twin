/**
 * @fileoverview 验证栅格导引线背景样式在不同缩放倍率下保持约一屏幕像素的线宽。
 */
import { describe, expect, it } from 'vitest'

import { gridBackgroundStyle } from '@/pages/DashboardEditor/scripts/canvasViewport'

const DESIGN = { width: 1920, height: 1080 } // 测试画布设计尺寸
const GRID = { cols: 24, rows: 30, marginX: 0, marginY: 0 } // 测试栅格行列配置
const SNAP = { mode: 'grid' as const, step: 8, enabled: true, guides: true } // 测试吸附配置

/** 验证栅格导引线线宽随缩放倍率补偿。 */
describe('栅格导引线', () => {
  /** 验证缩小视口后导引线按比例加宽以保持约一屏幕像素。 */
  it('缩放后线宽仍约一个屏幕像素', () => {
    const style = gridBackgroundStyle(DESIGN, GRID, SNAP, 1 / 3)

    expect(String(style.backgroundImage)).toContain('0 3px')
  })

  /** 验证原尺寸视口下导引线保持一像素宽。 */
  it('原尺寸下仍是 1 像素线', () => {
    const style = gridBackgroundStyle(DESIGN, GRID, SNAP, 1)

    expect(String(style.backgroundImage)).toContain('0 1px')
  })
})
