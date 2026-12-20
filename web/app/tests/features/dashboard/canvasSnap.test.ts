/** @fileoverview 校验画布吸附配置归一化、点吸附、方向键步长、缩放吸附、智能参考线与导引背景。 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SNAP_STEP,
  EDGE_ALL,
  applyResize,
  collectGuides,
  gridGuide,
  normalizeEditorGrid,
  normalizeSnapConfig,
  smartSnap,
  snapPoint,
  snapStep,
  type EdgeMask,
} from '@/features/dashboard/canvasSnap'

const DESIGN = { width: 1920, height: 1080 } // 测试画布设计尺寸
const GRID = normalizeEditorGrid({ marginX: 8, marginY: 8 }) // 测试用编辑器栅格
const PX_SNAP = normalizeSnapConfig({ mode: 'px', step: 8 }) // 像素步进吸附配置
const GRID_SNAP = normalizeSnapConfig({ mode: 'grid' }) // 栅格吸附配置

/** 吸附与栅格配置归一化测试。 */
describe('配置归一化', () => {
  /** 验证非法或越界配置被规范回默认值与允许范围。 */
  it('脏数据全部夹回缺省', () => {
    const snap = normalizeSnapConfig({ mode: 'px', step: Number.NaN })
    expect(snap.step).toBe(DEFAULT_SNAP_STEP)
    expect(normalizeSnapConfig(null)).toEqual({
      mode: 'grid',
      step: DEFAULT_SNAP_STEP,
      enabled: true,
      guides: true,
    })
    expect(normalizeEditorGrid({ cols: 9999 }).cols).toBe(96)
    expect(normalizeEditorGrid({ rows: -3 }).rows).toBe(12)
  })
})

/** 点吸附测试。 */
describe('点吸附', () => {
  /** 验证像素模式将坐标吸附至步进整数倍。 */
  it('px 模式吸到步进的整数倍', () => {
    expect(
      snapPoint(13, 22, { design: DESIGN, grid: GRID, snap: PX_SNAP }),
    ).toEqual({ x: 16, y: 24 })
  })

  /** 验证栅格模式将坐标吸附至栅格线位置。 */
  it('grid 模式吸到 margin + k·pitch 的栅格线', () => {
    const snapped = snapPoint(90, 40, {
      design: DESIGN,
      grid: GRID,
      snap: GRID_SNAP,
    })
    expect(snapped.x).toBeCloseTo(8 + (1920 - 8) / 24, 6)
    expect(snapped.y).toBeCloseTo(8 + (1080 - 8) / 30, 6)
  })

  /** 验证自由移动或关闭吸附时坐标原样返回。 */
  it('Alt 逃逸与总开关关闭都原样返回', () => {
    expect(
      snapPoint(13, 22, {
        design: DESIGN,
        grid: GRID,
        snap: PX_SNAP,
        free: true,
      }),
    ).toEqual({
      x: 13,
      y: 22,
    })
    const off = normalizeSnapConfig({ enabled: false })
    expect(
      snapPoint(13, 22, { design: DESIGN, grid: GRID, snap: off }),
    ).toEqual({ x: 13, y: 22 })
  })
})

/** 方向键移动步长测试。 */
describe('方向键步长', () => {
  /** 验证不同吸附模式下返回对应的格距、步进或单像素步长。 */
  it('三种口径：格距 / 步进 / 1px', () => {
    expect(snapStep(DESIGN, GRID, GRID_SNAP).x).toBeCloseTo((1920 - 8) / 24, 6)
    expect(snapStep(DESIGN, GRID, PX_SNAP)).toEqual({ x: 8, y: 8 })
    const off = normalizeSnapConfig({ enabled: false })
    expect(snapStep(DESIGN, GRID, off)).toEqual({ x: 1, y: 1 })
  })
})

/** 调整尺寸吸附测试。 */
describe('resize 吸附', () => {
  const start = { x: 100, y: 100, w: 200, h: 100 }

  /** 验证拖动右下角时仅右边和底边参与吸附。 */
  it('拖右下角：只有右边与底边被吸附', () => {
    const next = applyResize({
      start,
      dir: { x: 1, y: 1 },
      dx: 13,
      dy: 13,
      minW: 24,
      minH: 24,
      design: DESIGN,
      grid: GRID,
      snap: PX_SNAP,
    })
    expect(next.x).toBe(100)
    expect(next.y).toBe(100)
    expect(next.w).toBe(212)
    expect(next.h).toBe(116)
  })

  /** 验证拖动左边时左缘吸附且右缘保持不动。 */
  it('拖左边：x 移动、右边保持不动', () => {
    const next = applyResize({
      start,
      dir: { x: -1, y: 0 },
      dx: -13,
      dy: 0,
      minW: 24,
      minH: 24,
      design: DESIGN,
      grid: GRID,
      snap: PX_SNAP,
    })
    expect(next.x + next.w).toBe(start.x + start.w)
    expect(next.x).toBe(88)
  })

  /** 验证缩放宽度不会低于最小边长限制。 */
  it('缩不破最小边长', () => {
    const next = applyResize({
      start,
      dir: { x: 1, y: 0 },
      dx: -500,
      dy: 0,
      minW: 24,
      minH: 24,
      design: DESIGN,
      grid: GRID,
      snap: PX_SNAP,
    })
    expect(next.w).toBe(24)
  })
})

/** 智能参考线与吸附修正测试。 */
describe('智能参考线', () => {
  const moving = { left: 97, top: 200, width: 100, height: 50 }
  const target = { left: 100, top: 400, width: 80, height: 40 }

  /** 验证每个坐标轴选取阈值内最近的吸附修正量。 */
  it('每轴取阈值内最近的修正量', () => {
    const hit = smartSnap(moving, [target], 6)
    expect(hit.dx).toBe(3)
    expect(hit.dy).toBeNull()
  })

  /** 验证缩放边掩码仅匹配正在移动的边。 */
  it('resize 掩码只比在动的那条边', () => {
    const onlyRight: EdgeMask = [false, false, true]
    const hit = smartSnap(moving, [target], 6, onlyRight, EDGE_ALL)
    expect(hit.dx).toBeNull()
  })

  /** 验证共线对齐参考线在同一位置聚合成单条线。 */
  it('共线才画参考线，且同位置聚合成一条', () => {
    const aligned = { ...moving, left: 100 }
    const twin = { left: 100, top: 600, width: 40, height: 40 }
    const guides = collectGuides(aligned, [target, twin], 0.5, EDGE_ALL, [
      false,
      false,
      false,
    ])
    const vertical = guides.filter((line) => line.orientation === 'v')
    expect(vertical).toHaveLength(1)
    expect(vertical[0]?.from).toBe(200)
    expect(vertical[0]?.to).toBe(640)
  })
})

/** 导引背景周期与偏移测试。 */
describe('导引背景', () => {
  /** 验证像素模式与栅格模式返回对应的周期与偏移参数。 */
  it('px 模式周期是步进且无偏移，grid 模式周期是 pitch 且偏移是 margin', () => {
    expect(gridGuide(DESIGN, GRID, PX_SNAP)).toEqual({
      colPeriod: 8,
      rowPeriod: 8,
      offsetX: 0,
      offsetY: 0,
    })
    const guide = gridGuide(DESIGN, GRID, GRID_SNAP)
    expect(guide.offsetX).toBe(8)
    expect(guide.colPeriod).toBeCloseTo((1920 - 8) / 24, 6)
  })
})
