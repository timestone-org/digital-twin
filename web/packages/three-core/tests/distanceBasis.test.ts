/** @fileoverview 信息牌落点与能量流中点的距离基准解析契约。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfig, TwinFlowLink, TwinPanel } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { flowMidpointOf, panelPositionOf } from '../src/distanceBasis'

/**
 * 归一化原始配置对象并返回完整孪生配置。
 * @param raw 原始配置数据
 */
function configOf(raw: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig(raw)
}

/**
 * 按 ID 查找配置中的信息牌条目。
 * @param config 场景配置
 * @param id 信息牌 ID
 */
function panelOf(config: TwinConfig, id: string): TwinPanel {
  const found = config.panels.find((item) => item.id === id)
  if (found === undefined) throw new Error(`没有 ${id} 这张牌`)
  return found
}

/**
 * 按 ID 查找配置中的能量流条目。
 * @param config 场景配置
 * @param id 能量流 ID
 */
function flowOf(config: TwinConfig, id: string): TwinFlowLink {
  const found = config.flows.find((item) => item.id === id)
  if (found === undefined) throw new Error(`没有 ${id} 这条流`)
  return found
}

// 示例锚点列表
const ANCHORS = [
  { id: 'a1', position: [0, 0, 0] },
  { id: 'a2', position: [10, 0, 0] },
  { id: 'a3', position: [10, 10, 0] },
]

/** 验证信息牌空间落点解析逻辑。 */
describe('信息牌的落点', () => {
  /** 验证绑定锚点时落点由锚点坐标叠加偏移量组成。 */
  it('挂了锚点就跟着锚点走，再叠自己的偏移', () => {
    const config = configOf({
      anchors: ANCHORS,
      panels: [{ id: 'p1', anchorId: 'a2', offset: [0, 2, 0] }],
    })

    expect(panelPositionOf(panelOf(config, 'p1'), config.anchors)).toEqual([
      10, 2, 0,
    ])
  })

  /** 验证锚点不存在时回退使用信息牌自身坐标。 */
  it('锚点悬空时退回自带坐标，不是给不出落点', () => {
    const config = configOf({
      anchors: ANCHORS,
      panels: [{ id: 'p1', anchorId: '没这个锚点', position: [1, 2, 3] }],
    })

    expect(panelPositionOf(panelOf(config, 'p1'), config.anchors)).toEqual([
      1, 2, 3,
    ])
  })
})

/** 验证能量流中点坐标解析逻辑。 */
describe('能量流的落点', () => {
  /** 验证两点直线能量流的中点位于线段中点。 */
  it('两点一条直线时落在中点上', () => {
    const config = configOf({
      anchors: ANCHORS,
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2'] }],
    })

    const midpoint = flowMidpointOf(flowOf(config, 'f1'), config.anchors)

    expect(midpoint?.x).toBeCloseTo(5)
    expect(midpoint?.y).toBeCloseTo(0)
  })

  /** 验证多点折线能量流的中点落在拟合曲线上而非端点均值。 */
  it('多点拐弯时落在曲线上，不是端点的平均', () => {
    const config = configOf({
      anchors: ANCHORS,
      flows: [{ id: 'f1', pathAnchors: ['a1', 'a2', 'a3'] }],
    })

    const midpoint = flowMidpointOf(flowOf(config, 'f1'), config.anchors)
    const average = { x: (0 + 10 + 10) / 3, y: (0 + 0 + 10) / 3 }

    expect(midpoint).not.toBeNull()
    expect(
      Math.hypot(
        (midpoint?.x ?? 0) - average.x,
        (midpoint?.y ?? 0) - average.y,
      ),
    ).toBeGreaterThan(0.5)
  })

  /** 验证无效途经锚点会被跳过且不影响剩余路径计算。 */
  it('悬空的途经点只跳过那一个，剩下的照样铺得出来', () => {
    const config = configOf({
      anchors: ANCHORS,
      flows: [{ id: 'f1', pathAnchors: ['a1', '没这个锚点', 'a2'] }],
    })

    expect(flowMidpointOf(flowOf(config, 'f1'), config.anchors)).not.toBeNull()
  })

  /** 验证有效途经点不足两个时返回 null。 */
  it('解析下来不足两点时给 null——那条流本来就画不出线', () => {
    const config = configOf({
      anchors: ANCHORS,
      flows: [{ id: 'f1', pathAnchors: ['a1', '没这个锚点'] }],
    })

    expect(flowMidpointOf(flowOf(config, 'f1'), config.anchors)).toBeNull()
  })

  /** 验证相邻重合锚点会去重合并，不足两有效点时返回 null。 */
  it('连着的重合点并成一个，不当成两点', () => {
    const config = configOf({
      anchors: [...ANCHORS, { id: 'dup', position: [0, 0, 0] }],
      flows: [{ id: 'f1', pathAnchors: ['a1', 'dup'] }],
    })

    expect(flowMidpointOf(flowOf(config, 'f1'), config.anchors)).toBeNull()
  })
})
