/**
 * @fileoverview 校验画布节点命中排序、小目标优先选取、点选穿透、悬停预测与遮挡上下文计算行为。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { layoutFrames } from '@/features/dashboard/editorLayout'
import { buildPlacements } from '@/pages/DashboardEditor/scripts/canvasLayers'
import {
  hitTestAt,
  occlusionRatio,
  overlapContextOf,
  predictHoverTarget,
  rectOverlapArea,
  resolvePointerPick,
  visualLayerOrder,
} from '@/pages/DashboardEditor/scripts/canvasPicking'

const DESIGN = { width: 1920, height: 1080 } as const // 测试画布设计尺寸

// 基础测试模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  preview: { config: {} },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

const PINNED: ModuleManifest = { ...MANIFEST, type: 'pinned', region: 'header' } // 钉位测试模块清单
const BOX: ModuleManifest = { ...MANIFEST, type: 'box', isContainer: true } // 容器测试模块清单

/**
 * 根据模块类型返回对应测试清单。
 *
 * @param type 模块类型标识
 */
function getManifest(type: string): ModuleManifest {
  if (type === 'pinned') return PINNED
  return type === 'box' ? BOX : MANIFEST
}

/**
 * 构造测试用画布节点载荷。
 *
 * @param id 节点标识
 * @param over 覆盖默认节点字段的对象
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 200,
    h: 120,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/**
 * 计算节点列表在测试画布上的布局位置集合。
 *
 * @param nodes 画布节点列表
 */
function placementsOf(nodes: readonly DashboardNodePayload[]) {
  const frames = layoutFrames(nodes, getManifest).frames
  return buildPlacements({ nodes, frames, design: DESIGN, getManifest })
}

/** 命中排序与小目标优先行为。 */
describe('hitTestAt 与小目标防吞没', () => {
  /** 验证默认按视觉层序降序命中并跳过隐藏与锁定节点。 */
  it('默认按视觉层序降序命中，并跳过隐藏与锁定节点', () => {
    const placements = placementsOf([
      node('bg', { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 }),
      node('card', { x: 100, y: 100, w: 300, h: 200, zIndex: 2 }),
      node('hidden', {
        x: 100,
        y: 100,
        w: 300,
        h: 200,
        zIndex: 5,
        isVisible: false,
      }),
      node('locked', { x: 100, y: 100, w: 300, h: 200, zIndex: 8 }),
    ])

    const unlockedHits = hitTestAt({
      placements,
      point: { x: 150, y: 150 },
      design: DESIGN,
      lockedIds: new Set(['locked']),
    })
    expect(unlockedHits.map((h) => h.placement.node.id)).toEqual(['card', 'bg'])

    const allHits = hitTestAt({
      placements,
      point: { x: 150, y: 150 },
      design: DESIGN,
      lockedIds: new Set(['locked']),
      includeLocked: true,
    })
    expect(allHits.map((h) => h.placement.node.id)).toEqual([
      'locked',
      'card',
      'bg',
    ])
    expect(allHits[0]?.isLocked).toBe(true)
  })

  /** 验证大模块覆盖小模块时内部优先命中小模块而边缘仍命中大模块。 */
  it('超大模块误置顶盖住内部小模块时：点内部优先命中该小模块，点边缘带仍命中大模块', () => {
    const placements = placementsOf([
      node('small', { x: 300, y: 200, w: 240, h: 140, zIndex: 1 }),
      node('cover', { x: 100, y: 80, w: 1500, h: 800, zIndex: 10 }),
    ])

    const insideHits = hitTestAt({
      placements,
      point: { x: 380, y: 260 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(insideHits[0]?.placement.node.id).toBe('small')
    expect(insideHits[0]?.reason).toBe('small-target')
    expect(insideHits[1]?.placement.node.id).toBe('cover')

    const edgeHits = hitTestAt({
      placements,
      point: { x: 106, y: 260 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(edgeHits[0]?.placement.node.id).toBe('cover')
    expect(edgeHits[0]?.reason).toBe('visual')
  })

  /** 验证同层同层级值时小面积与子节点排在前面。 */
  it('同层同 zIndex 时面积更小者排在前，且子容器节点深度高于父容器', () => {
    const placements = placementsOf([
      node('box', {
        moduleType: 'box',
        x: 50,
        y: 50,
        w: 500,
        h: 400,
        zIndex: 3,
      }),
      node('child', {
        parentId: 'box',
        x: 20,
        y: 20,
        w: 120,
        h: 80,
        zIndex: 0,
      }),
      node('tieBig', { x: 800, y: 100, w: 300, h: 200, zIndex: 1 }),
      node('tieSmall', { x: 800, y: 100, w: 120, h: 80, zIndex: 1 }),
    ])

    const nested = hitTestAt({
      placements,
      point: { x: 100, y: 100 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(nested.map((h) => h.placement.node.id)).toEqual(['child', 'box'])
    const [childHit, boxHit] = nested
    if (childHit === undefined || boxHit === undefined) {
      throw new Error('缺少预期的嵌套命中项')
    }
    expect(visualLayerOrder(childHit.placement)).toBeGreaterThan(
      visualLayerOrder(boxHit.placement),
    )

    const tie = hitTestAt({
      placements,
      point: { x: 850, y: 120 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(tie.map((h) => h.placement.node.id)).toEqual(['tieSmall', 'tieBig'])
  })
})

/** 点选决策与层间穿透行为。 */
describe('resolvePointerPick 智能点选决策', () => {
  const placements = placementsOf([
    node('bg', { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 }),
    node('mid', { x: 200, y: 150, w: 400, h: 300, zIndex: 1 }),
    node('top', { x: 260, y: 200, w: 220, h: 140, zIndex: 2 }),
  ])
  const pt = { x: 320, y: 240 }
  const hits = hitTestAt({
    placements,
    point: pt,
    design: DESIGN,
    lockedIds: new Set(),
  })

  /** 验证无命中转框选、累加选择切换及首击选中顶层节点。 */
  it('无命中退回框选；Shift 走累积切换；首击选中视觉顶层', () => {
    expect(
      resolvePointerPick({
        hits: [],
        selectedIds: [],
        point: pt,
        prevDrillSpot: null,
        altKey: false,
        additive: false,
      }),
    ).toEqual({ kind: 'marquee' })

    expect(
      resolvePointerPick({
        hits,
        selectedIds: ['bg'],
        point: pt,
        prevDrillSpot: null,
        altKey: false,
        additive: true,
      }),
    ).toEqual({ kind: 'toggle', nodeId: 'top' })

    const first = resolvePointerPick({
      hits,
      selectedIds: [],
      point: pt,
      prevDrillSpot: null,
      altKey: false,
      additive: false,
    })
    expect(first.kind).toBe('select-and-drag')
    if (first.kind === 'select-and-drag') {
      expect(first.placement.node.id).toBe('top')
    }
  })

  /** 验证已选底层节点时点击别处上层节点会改选上层节点。 */
  it('已选底层大模块后点击上方小模块：立即改选小模块，不再被底层大模块锁死', () => {
    const decision = resolvePointerPick({
      hits,
      selectedIds: ['bg'],
      point: pt,
      prevDrillSpot: { x: 50, y: 50 },
      altKey: false,
      additive: false,
    })
    expect(decision.kind).toBe('select-and-drag')
    if (decision.kind === 'select-and-drag') {
      expect(decision.placement.node.id).toBe('top')
    }
  })

  /** 验证同坐标重复点击按顺序在重叠节点间循环穿透。 */
  it('同一坐标原地再单击：给出 hold-or-drill 并在连续点选时循环穿透 top → mid → bg → top', () => {
    const d1 = resolvePointerPick({
      hits,
      selectedIds: ['top'],
      point: pt,
      prevDrillSpot: pt,
      altKey: false,
      additive: false,
    })
    expect(d1.kind).toBe('hold-or-drill')
    if (d1.kind === 'hold-or-drill') {
      expect(d1.placement.node.id).toBe('top')
      expect(d1.nextPlacement?.node.id).toBe('mid')
    }

    const d2 = resolvePointerPick({
      hits,
      selectedIds: ['mid'],
      point: { x: pt.x + 2, y: pt.y + 1 },
      prevDrillSpot: pt,
      altKey: false,
      additive: false,
    })
    expect(d2.kind).toBe('hold-or-drill')
    if (d2.kind === 'hold-or-drill') {
      expect(d2.placement.node.id).toBe('mid')
      expect(d2.nextPlacement?.node.id).toBe('bg')
    }

    const d3 = resolvePointerPick({
      hits,
      selectedIds: ['bg'],
      point: pt,
      prevDrillSpot: pt,
      altKey: false,
      additive: false,
    })
    expect(d3.kind).toBe('hold-or-drill')
    if (d3.kind === 'hold-or-drill') {
      expect(d3.nextPlacement?.node.id).toBe('top')
    }
  })

  /** 验证 Alt 单击一步穿透以及钉位节点原地重击直接穿透。 */
  it('Alt+单击一步穿透；钉位节点在重叠处原地再点直接 drill-now', () => {
    const altPick = resolvePointerPick({
      hits,
      selectedIds: [],
      point: pt,
      prevDrillSpot: null,
      altKey: true,
      additive: false,
    })
    expect(altPick.kind).toBe('select-and-drag')
    if (altPick.kind === 'select-and-drag') {
      expect(altPick.placement.node.id).toBe('mid')
    }

    const pinnedPlacements = placementsOf([
      node('bg', { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 }),
      node('hdr', {
        moduleType: 'pinned',
        x: 0,
        y: 0,
        w: 1920,
        h: 80,
        zIndex: 2,
      }),
    ])
    const pinnedHits = hitTestAt({
      placements: pinnedPlacements,
      point: { x: 100, y: 40 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    const drilled = resolvePointerPick({
      hits: pinnedHits,
      selectedIds: ['hdr'],
      point: { x: 100, y: 40 },
      prevDrillSpot: { x: 100, y: 40 },
      altKey: false,
      additive: false,
    })
    expect(drilled.kind).toBe('drill-now')
    if (drilled.kind === 'drill-now') {
      expect(drilled.placement.node.id).toBe('bg')
    }
  })
})

/** 悬停目标预测与遮挡上下文行为。 */
describe('悬停预测、遮挡比与切层上下文', () => {
  /** 验证重叠区按住 Alt 悬停时预测下一层目标。 */
  it('按住 Alt 悬停在重叠区预告下一层 X-Ray 透视目标', () => {
    const placements = placementsOf([
      node('bg', { x: 0, y: 0, w: 1000, h: 600, zIndex: 0 }),
      node('top', { x: 100, y: 100, w: 200, h: 150, zIndex: 2 }),
    ])
    const hits = hitTestAt({
      placements,
      point: { x: 150, y: 150 },
      design: DESIGN,
      lockedIds: new Set(),
    })

    const normal = predictHoverTarget(hits, [], false)
    expect(normal?.placement.node.id).toBe('top')
    expect(normal?.isXray).toBe(false)
    expect(normal?.total).toBe(2)

    const xray = predictHoverTarget(hits, ['top'], true)
    expect(xray?.placement.node.id).toBe('bg')
    expect(xray?.isXray).toBe(true)
    expect(xray?.index).toBe(1)

    expect(predictHoverTarget([], [], false)).toBeNull()
  })

  /** 验证遮挡比例计算与重叠切层上下文输出。 */
  it('准确估算被上层节点遮挡的比例并生成重叠切层上下文', () => {
    expect(
      rectOverlapArea(
        { left: 0, top: 0, width: 100, height: 100 },
        { left: 200, top: 200, width: 50, height: 50 },
      ),
    ).toBe(0)

    const placements = placementsOf([
      node('bottom', { x: 100, y: 100, w: 200, h: 100, zIndex: 0 }),
      node('cover', { x: 200, y: 100, w: 200, h: 100, zIndex: 2 }),
    ])
    const [bottom, cover] = placements
    if (bottom === undefined || cover === undefined) {
      throw new Error('缺少测试节点')
    }
    expect(occlusionRatio(bottom, placements)).toBeCloseTo(0.5, 5)
    expect(occlusionRatio(cover, placements)).toBe(0)

    const overlap = overlapContextOf({
      placements,
      placement: bottom,
      anchorPoint: { x: 250, y: 150 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(overlap).toEqual({ index: 1, total: 2, nextNodeId: 'cover' })

    const noOverlap = overlapContextOf({
      placements,
      placement: bottom,
      anchorPoint: { x: 120, y: 150 },
      design: DESIGN,
      lockedIds: new Set(),
    })
    expect(noOverlap).toBeNull()
  })
})
