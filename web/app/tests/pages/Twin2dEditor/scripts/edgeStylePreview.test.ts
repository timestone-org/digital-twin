/**
 * @fileoverview 连线样式可视化工作台纯场景构造器 `edgeStylePreview` 单测。
 */
import { TWIN_2D_EDGE_PRESETS } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_EDGE_PREVIEW_LAYOUT,
  EDGE_PREVIEW_ID,
  EDGE_PREVIEW_STAGE,
  TWIN_2D_EDGE_PREVIEW_LAYOUTS,
  buildEdgeStudioScene,
  buildEdgeStyleThumb,
  clampEdgePreviewPos,
} from '@/pages/Twin2dEditor/scripts/edgeStylePreview'

describe('edgeStylePreview 连线预览场景构造器', () => {
  it('clampEdgePreviewPos 将演示节点中心钳位在预览舞台安全区内', () => {
    expect(clampEdgePreviewPos({ x: -100, y: -50 })).toEqual({ x: 44, y: 28 })
    expect(
      clampEdgePreviewPos({
        x: EDGE_PREVIEW_STAGE.width + 100,
        y: EDGE_PREVIEW_STAGE.height + 100,
      }),
    ).toEqual({ x: 376, y: 212 })
    expect(clampEdgePreviewPos({ x: 180.4, y: 120.6 })).toEqual({
      x: 180,
      y: 121,
    })
  })

  it('buildEdgeStudioScene 产出两节点一线并传递活跃态、反向与示例标签', () => {
    const preset = TWIN_2D_EDGE_PRESETS[0]
    if (preset === undefined) throw new Error('连线预置库为空')
    expect(TWIN_2D_EDGE_PREVIEW_LAYOUTS).toHaveLength(3)

    const scene = buildEdgeStudioScene({
      edgeStyle: preset,
      from: DEFAULT_EDGE_PREVIEW_LAYOUT.from,
      to: DEFAULT_EDGE_PREVIEW_LAYOUT.to,
      fromPort: DEFAULT_EDGE_PREVIEW_LAYOUT.fromPort,
      toPort: DEFAULT_EDGE_PREVIEW_LAYOUT.toPort,
      label: '42.5 t/h',
      active: false,
      reversed: true,
    })
    expect(scene.nodes).toHaveLength(2)
    expect(scene.edges).toHaveLength(1)
    expect(scene.edgeStyles).toEqual([preset])
    expect(scene.states[EDGE_PREVIEW_ID]).toEqual({
      active: false,
      reversed: true,
      label: '42.5 t/h',
    })
  })

  it('buildEdgeStyleThumb 为每条预置连线样式产出可绘制 SVG 视图', () => {
    for (const style of TWIN_2D_EDGE_PRESETS) {
      const thumb = buildEdgeStyleThumb(style)
      expect(thumb).not.toBeNull()
      expect(thumb?.path).not.toBe('')
      expect((thumb?.strokes.length ?? 0) > 0).toBe(true)
    }
  })
})
