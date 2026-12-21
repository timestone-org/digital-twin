/**
 * @fileoverview 校验样式工作台智能点选引擎、右键重叠菜单构建与会话锁定变更纯逻辑契约。
 */
import {
  normalizeNodeStyles,
  normalizePrims,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dNodeStyle, Twin2dPrim } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  buildStudioMenuItems,
  buildStudioOverlapItems,
  clampStudioMenuPosition,
} from '@/pages/Twin2dEditor/scripts/styleStudioContextMenu'
import {
  commitStudioStyleChange,
  isStudioTargetValid,
  nudgeStudioPrim,
  pruneLockedPrimIds,
  toggleLockedPrimId,
  toggleStudioPrimHidden,
} from '@/pages/Twin2dEditor/scripts/styleStudioMutations'
import {
  compareStudioVisualTopFirst,
  hitTestStudioPrims,
  isPrimBodyDraggable,
  predictStudioHoverTarget,
  resolveStudioPointerPick,
  studioOcclusionRatio,
  studioOverlapContextOf,
  studioPrimLabel,
  studioPrimSummary,
  studioRectOverlapArea,
  type StudioPrimGeometry,
} from '@/pages/Twin2dEditor/scripts/styleStudioPicking'
import type { Twin2dLocalRect } from '@/pages/Twin2dEditor/scripts/styleStudioOps'

const NODE_SIZE = { w: 200, h: 120 } as const // 测试节点默认设计尺寸

/**
 * 构造归一化测试图元。
 * @param raw 原始图元覆盖字段
 */
function makePrim(raw: Record<string, unknown>): Twin2dPrim {
  const first = normalizePrims([{ id: 'p1', kind: 'box', ...raw }], 0)[0]
  if (first === undefined) throw new Error('测试图元构造失败')
  return first
}

/**
 * 构造测试用图元几何项。
 * @param id 图元 ID
 * @param rect 节点局部矩形
 * @param opts 可选层叠与属性覆盖
 */
function geom(
  id: string,
  rect: Twin2dLocalRect,
  opts: {
    kind?: Twin2dPrim['kind']
    at?: Record<string, unknown>
    z?: number
    docOrder?: number
    stackKey?: readonly (readonly [number, number])[]
    parentId?: string | null
    ancestorIds?: readonly string[]
    isPointerNone?: boolean
  } = {},
): StudioPrimGeometry {
  const prim = makePrim({
    id,
    kind: opts.kind ?? 'box',
    at: opts.at ?? { kind: 'abs', left: rect.x, top: rect.y },
    z: opts.z ?? 0,
    pointerEvents: opts.isPointerNone === true ? 'none' : 'auto',
  })
  const stackKey = opts.stackKey ?? [[prim.z, opts.docOrder ?? 0]]
  return {
    prim,
    parentId: opts.parentId ?? null,
    rect,
    depth: stackKey.length - 1,
    stackKey,
    ancestorIds: new Set(opts.ancestorIds ?? []),
    isPointerNone: opts.isPointerNone === true,
    label: studioPrimLabel(prim),
    summary: studioPrimSummary(prim),
  }
}

/** 验证视觉层序比较、透传装饰层让位与小目标防吞没排序。 */
describe('hitTestStudioPrims 智能命中与防吞没', () => {
  /** 验证视觉层序遵循层叠上下文、子优于父与负 z 退后规则。 */
  it('按 CSS 层叠上下文顺序排序，子图元高于父盒且负 z 子图元排在父盒下', () => {
    const parent = geom(
      'frame',
      { x: 0, y: 0, w: 200, h: 120 },
      {
        stackKey: [[0, 0]],
      },
    )
    const child = geom(
      'icon',
      { x: 20, y: 20, w: 30, h: 30 },
      {
        parentId: 'frame',
        ancestorIds: ['frame'],
        stackKey: [
          [0, 0],
          [0, 0],
        ],
      },
    )
    const negChild = geom(
      'under',
      { x: 20, y: 20, w: 30, h: 30 },
      {
        z: -1,
        parentId: 'frame',
        ancestorIds: ['frame'],
        stackKey: [
          [0, 0],
          [-1, 1],
        ],
      },
    )
    const highRoot = geom(
      'badge',
      { x: 20, y: 20, w: 30, h: 30 },
      {
        z: 5,
        stackKey: [[5, 1]],
      },
    )

    const sorted = [parent, negChild, child, highRoot].sort(
      compareStudioVisualTopFirst,
    )
    expect(sorted.map((g) => g.prim.id)).toEqual([
      'badge',
      'icon',
      'frame',
      'under',
    ])
  })

  /** 验证全覆盖 pointerEvents: none 装饰层让位于下层可交互图元，而小面积透传文本仍保持优先。 */
  it('顶部全覆盖透传装饰层让位给下层可交互图元，小面积透传文本保持靠前', () => {
    const frame = geom(
      'frame',
      { x: 0, y: 0, w: 200, h: 110 },
      {
        z: 0,
        docOrder: 0,
      },
    )
    const inner = geom(
      'val',
      { x: 60, y: 40, w: 40, h: 20 },
      {
        parentId: 'frame',
        ancestorIds: ['frame'],
        stackKey: [
          [0, 0],
          [0, 0],
        ],
      },
    )
    const rivets = geom(
      'rivets',
      { x: 0, y: 0, w: 200, h: 120 },
      {
        kind: 'vec',
        z: 3,
        docOrder: 5,
        isPointerNone: true,
      },
    )

    const hits = hitTestStudioPrims({
      items: [frame, inner, rivets],
      point: { x: 75, y: 50 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
    })
    expect(hits.map((h) => h.item.prim.id)).toEqual(['val', 'frame', 'rivets'])
    expect(hits[0]?.reason).toBe('passthrough-under')

    const lineCool = geom(
      'line-cool',
      { x: 0, y: 0, w: 200, h: 120 },
      {
        kind: 'vec',
        z: 0,
        docOrder: 4,
      },
    )
    const reading = geom(
      'reading',
      { x: 50, y: 20, w: 100, h: 70 },
      {
        kind: 'txt',
        z: 2,
        docOrder: 6,
        isPointerNone: true,
      },
    )
    const manifoldHits = hitTestStudioPrims({
      items: [lineCool, reading],
      point: { x: 100, y: 50 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
    })
    expect(manifoldHits.map((h) => h.item.prim.id)).toEqual([
      'reading',
      'line-cool',
    ])
  })

  /** 验证外层大盒盖住内层小图元时，点内部优先命中小图元，点边缘仍命中外层大盒。 */
  it('外层大图元盖住内层小图元：点内部自动提前小图元，点边缘带仍命中大图元，支持多层递推', () => {
    const tiny = geom(
      'tiny',
      { x: 80, y: 45, w: 24, h: 20 },
      {
        z: 0,
        docOrder: 0,
      },
    )
    const mid = geom(
      'mid',
      { x: 40, y: 20, w: 110, h: 80 },
      {
        z: 2,
        docOrder: 1,
      },
    )
    const outer = geom(
      'outer',
      { x: 0, y: 0, w: 200, h: 120 },
      {
        z: 5,
        docOrder: 2,
      },
    )

    const centerHits = hitTestStudioPrims({
      items: [tiny, mid, outer],
      point: { x: 92, y: 55 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
      edgeMargin: 8,
    })
    expect(centerHits.map((h) => h.item.prim.id)).toEqual([
      'tiny',
      'mid',
      'outer',
    ])
    expect(centerHits[0]?.reason).toBe('small-target')

    const outerEdgeHits = hitTestStudioPrims({
      items: [tiny, mid, outer],
      point: { x: 3, y: 55 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
      edgeMargin: 8,
    })
    expect(outerEdgeHits.map((h) => h.item.prim.id)).toEqual(['outer'])
  })

  /** 验证锁定图元默认在普通命中中透传跳过，includeLocked 时保留并标记。 */
  it('锁定图元默认点击透传，includeLocked 为 true 时保留用于右键菜单解锁', () => {
    const inner = geom('inner', { x: 20, y: 20, w: 100, h: 60 }, { z: 1 })
    const lockedOuter = geom('outer', { x: 10, y: 10, w: 120, h: 80 }, { z: 4 })

    const normal = hitTestStudioPrims({
      items: [inner, lockedOuter],
      point: { x: 50, y: 40 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(['outer']),
    })
    expect(normal.map((h) => h.item.prim.id)).toEqual(['inner'])

    const withLocked = hitTestStudioPrims({
      items: [inner, lockedOuter],
      point: { x: 50, y: 40 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(['outer']),
      includeLocked: true,
    })
    expect(withLocked.map((h) => h.item.prim.id)).toEqual(['outer', 'inner'])
    expect(withLocked[0]?.isLocked).toBe(true)
  })
})

/** 验证左键点选决策、已选内层防回跳、同点穿透与 Alt 一步穿透。 */
describe('resolveStudioPointerPick 点选与穿透决策', () => {
  const outer = geom('outer', { x: 0, y: 0, w: 180, h: 100 }, { z: 3 })
  const inner = geom('inner', { x: 10, y: 10, w: 140, h: 80 }, { z: 1 })
  const bg = geom(
    'bg',
    { x: 0, y: 0, w: 200, h: 120 },
    {
      z: 0,
      at: { kind: 'fill', inset: [0, 0, 0, 0] },
    },
  )
  const pt = { x: 80, y: 50 }
  const hits = hitTestStudioPrims({
    items: [bg, inner, outer],
    point: pt,
    nodeSize: NODE_SIZE,
    lockedIds: new Set(),
  })

  /** 验证空命中退回样式根，首击选中最上层，已选底层大框时点击上层小图元不锁死。 */
  it('空命中退回样式根；已选大底框后点上方小图元立即切选小图元', () => {
    expect(
      resolveStudioPointerPick({
        hits: [],
        selectedPrim: '',
        point: pt,
        prevDrillSpot: null,
        altKey: false,
      }),
    ).toEqual({ kind: 'select-root' })

    const switchUp = resolveStudioPointerPick({
      hits,
      selectedPrim: 'bg',
      point: pt,
      prevDrillSpot: { x: 190, y: 110 },
      altKey: false,
    })
    expect(switchUp.kind).toBe('select-and-drag')
    if (switchUp.kind === 'select-and-drag') {
      expect(switchUp.item.prim.id).toBe('outer')
    }
  })

  /** 验证已从图层树选中被遮挡的小图元后直接按下拖动保持该图元不跳回外层。 */
  it('已选中被大外层盖住的较小图元时，直接按下保持该图元可拖动，松手未移再穿透', () => {
    const decision = resolveStudioPointerPick({
      hits,
      selectedPrim: 'inner',
      point: pt,
      prevDrillSpot: null,
      altKey: false,
    })
    expect(decision.kind).toBe('hold-or-drill')
    if (decision.kind === 'hold-or-drill') {
      expect(decision.item.prim.id).toBe('inner')
      expect(decision.nextItem?.prim.id).toBe('bg')
    }
  })

  /** 验证 Alt+点击一步穿透以及 fill/flow 图元再次点击直接穿透下层。 */
  it('Alt+点击一步选中下层；不可主体拖动的 fill 图元同点再点直接 drill-now', () => {
    const altPick = resolveStudioPointerPick({
      hits,
      selectedPrim: 'outer',
      point: pt,
      prevDrillSpot: pt,
      altKey: true,
    })
    expect(altPick.kind).toBe('select-and-drag')
    if (altPick.kind === 'select-and-drag') {
      expect(altPick.item.prim.id).toBe('inner')
    }

    const fillDrill = resolveStudioPointerPick({
      hits,
      selectedPrim: 'bg',
      point: pt,
      prevDrillSpot: pt,
      altKey: false,
    })
    expect(fillDrill.kind).toBe('drill-now')
    if (fillDrill.kind === 'drill-now') {
      expect(fillDrill.item.prim.id).toBe('outer')
    }
    expect(isPrimBodyDraggable(bg.prim)).toBe(false)
    expect(isPrimBodyDraggable(inner.prim)).toBe(true)
  })
})

/** 验证悬停透视预测、遮挡比计算（排除子图元）与单手切层上下文。 */
describe('悬停预测、遮挡比与重叠切层上下文', () => {
  /** 验证 Alt 透视预测、遮挡比排除自身后代以及重叠切层胶囊数据。 */
  it('Alt 悬停预测下一层，遮挡比忽略自身后代并计算上层覆盖比例', () => {
    const parent = geom(
      'parent',
      { x: 0, y: 0, w: 100, h: 100 },
      {
        stackKey: [[0, 0]],
      },
    )
    const child = geom(
      'child',
      { x: 10, y: 10, w: 40, h: 40 },
      {
        parentId: 'parent',
        ancestorIds: ['parent'],
        stackKey: [
          [0, 0],
          [0, 0],
        ],
      },
    )
    const cover = geom(
      'cover',
      { x: 50, y: 0, w: 100, h: 100 },
      {
        z: 2,
        stackKey: [[2, 1]],
      },
    )
    const items = [parent, child, cover]

    expect(
      studioRectOverlapArea(parent.rect, { x: 120, y: 0, w: 10, h: 10 }),
    ).toBe(0)
    expect(studioOcclusionRatio(parent, items)).toBeCloseTo(0.5, 5)
    expect(studioOcclusionRatio(cover, items)).toBe(0)

    const hits = hitTestStudioPrims({
      items,
      point: { x: 60, y: 50 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
    })
    expect(predictStudioHoverTarget([], '', false)).toBeNull()
    expect(predictStudioHoverTarget(hits, '', false)?.isXray).toBe(false)
    const xray = predictStudioHoverTarget(hits, 'cover', true)
    expect(xray?.isXray).toBe(true)
    expect(xray?.item.prim.id).toBe('parent')

    const overlap = studioOverlapContextOf({
      items,
      target: parent,
      anchorPoint: { x: 60, y: 50 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
    })
    expect(overlap).toEqual({ index: 1, total: 2, nextPrimId: 'cover' })

    const noOverlap = studioOverlapContextOf({
      items: [parent],
      target: parent,
      anchorPoint: null,
      nodeSize: NODE_SIZE,
      lockedIds: new Set(),
    })
    expect(noOverlap).toBeNull()
  })
})

/** 验证右键菜单定位钳位、条目构建与工作台配置变更辅助函数。 */
describe('styleStudioContextMenu 与 styleStudioMutations', () => {
  /** 验证右键菜单钳位及各类图元菜单条目生成。 */
  it('钳位右键菜单坐标并按图元状态生成重叠项与操作项', () => {
    expect(clampStudioMenuPosition(900, 700, 800, 600)).toEqual({
      x: 568,
      y: 272,
    })
    expect(clampStudioMenuPosition(-20, -10, 800, 600)).toEqual({ x: 8, y: 8 })

    const flowPrim = makePrim({ id: 'flw', kind: 'txt', at: { kind: 'flow' } })
    const flowItems = buildStudioMenuItems({
      prim: flowPrim,
      isLocked: false,
      isRecording: false,
    })
    expect(flowItems.some((item) => item.action === 'convert-abs')).toBe(true)
    expect(
      buildStudioMenuItems({ prim: null, isLocked: false, isRecording: false }),
    ).toEqual([])

    const recItems = buildStudioMenuItems({
      prim: flowPrim,
      isLocked: true,
      isRecording: true,
    })
    expect(recItems.find((item) => item.action === 'remove')?.disabled).toBe(
      true,
    )
    expect(
      recItems.find((item) => item.action === 'convert-abs')?.disabled,
    ).toBe(true)

    const hits = hitTestStudioPrims({
      items: [geom('a', { x: 0, y: 0, w: 50, h: 50 }, { z: 1 })],
      point: { x: 10, y: 10 },
      nodeSize: NODE_SIZE,
      lockedIds: new Set(['a']),
      includeLocked: true,
    })
    expect(buildStudioOverlapItems(hits, 'a')[0]).toMatchObject({
      primId: 'a',
      isSelected: true,
      isLocked: true,
    })
  })

  /** 验证工作台纯变更辅助函数覆盖目标校验与锁定集合切换裁剪。 */
  it('正确校验检查器目标有效性并管理会话级锁定集合', () => {
    const style = normalizeNodeStyles([
      {
        id: 'st1',
        size: { w: 120, h: 80 },
        ports: [{ id: 'p1', side: 'left' }],
        slots: [{ key: 's1', label: '温度' }],
        prims: [
          { id: 'box1', kind: 'box', at: { kind: 'abs', left: 10, top: 10 } },
        ],
        variants: [{ id: 'v1', when: { kind: 'status', in: ['alarm'] } }],
      },
    ])[0] as Twin2dNodeStyle

    expect(isStudioTargetValid(style, { kind: 'root' })).toBe(true)
    expect(isStudioTargetValid(style, { kind: 'prim', id: 'box1' })).toBe(true)
    expect(isStudioTargetValid(style, { kind: 'prim', id: 'gone' })).toBe(false)
    expect(isStudioTargetValid(style, { kind: 'port', id: 'p1' })).toBe(true)
    expect(isStudioTargetValid(style, { kind: 'slot', key: 's1' })).toBe(true)
    expect(isStudioTargetValid(style, { kind: 'variant', id: 'v1' })).toBe(true)

    const locked1 = toggleLockedPrimId(new Set(), 'box1')
    expect(locked1.has('box1')).toBe(true)
    expect(toggleLockedPrimId(locked1, 'box1').has('box1')).toBe(false)
    expect(toggleLockedPrimId(locked1, '')).toBe(locked1)

    const withStale = new Set(['box1', 'removed'])
    expect([...pruneLockedPrimIds(withStale, style)]).toEqual(['box1'])
    expect(pruneLockedPrimIds(new Set(), style).size).toBe(0)
  })

  /** 验证基准与录制态下的微调、显隐切换与样式提交差异写回。 */
  it('支持基准与录制态下的图元微调、显隐切换与差异提交', () => {
    const style = normalizeNodeStyles([
      {
        id: 'st1',
        size: { w: 120, h: 80 },
        prims: [
          { id: 'box1', kind: 'box', at: { kind: 'abs', left: 10, top: 10 } },
        ],
        variants: [{ id: 'v1', when: { kind: 'status', in: ['alarm'] } }],
      },
    ])[0] as Twin2dNodeStyle
    const config = normalizeTwin2dConfig({ styles: [style] })
    const variant = style.variants[0]
    if (variant === undefined) throw new Error('缺少测试变体')

    const nudged = nudgeStudioPrim({
      config,
      style,
      primId: 'box1',
      recording: null,
      delta: { x: 5, y: -2 },
    })
    if (nudged === null) throw new Error('基准微调结果为空')
    expect(nudged.config.styles[0]).toMatchObject({
      prims: [{ at: { left: 15, top: 8 } }],
    })

    const recNudged = nudgeStudioPrim({
      config,
      style,
      primId: 'box1',
      recording: variant,
      delta: { x: 3, y: 0 },
    })
    if (recNudged === null) throw new Error('录制微调结果为空')
    expect(recNudged.config.styles[0]).toMatchObject({
      variants: [{ patch: { box1: { at: { left: 13 } } } }],
    })

    const toggledBase = toggleStudioPrimHidden(config, style, 'box1', null)
    expect(toggledBase.styles[0]).toMatchObject({
      prims: [{ hidden: true }],
    })
    const toggledRec = toggleStudioPrimHidden(config, style, 'box1', variant)
    expect(toggledRec.styles[0]).toMatchObject({
      variants: [{ patch: { box1: { hidden: true } } }],
    })

    const editedStyle: Twin2dNodeStyle = {
      ...style,
      size: { w: 140, h: 80 },
      prims: style.prims.map((p) => ({ ...p, opacity: 0.5 })),
    }
    const committedRec = commitStudioStyleChange(
      config,
      style,
      variant,
      editedStyle,
    )
    expect(committedRec.styles[0]).toMatchObject({
      size: { w: 140 },
      variants: [{ patch: { box1: { opacity: 0.5 } } }],
    })
  })
})
