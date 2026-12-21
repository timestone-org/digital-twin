/**
 * @fileoverview 验证样式工作台几何算子与 DOM 量测工具的功能契约。
 */
import { normalizeNodeStyles, normalizePrims } from '@dt/twin2d'
import type { Twin2dNodeStyle, Twin2dPort, Twin2dPrim } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  clampStudioZoom,
  clientToNodeLocal,
  collectStudioPrimGeometries,
  fallbackNodeRect,
  hitStudioPrimId,
  measureStudioContainingRect,
  measureStudioParentSize,
  measureStudioPrimRect,
} from '@/pages/Twin2dEditor/scripts/styleStudioMeasure'
import {
  convertPrimToAbs,
  createPortAtOutline,
  dragPrimBy,
  dragStylePort,
  nudgePrimBy,
  primDisplaySummary,
  replacePortInStyle,
  replacePrimInStyle,
  resizeFillInset,
  resizePrimBy,
  resizeStyleNodeSize,
  snapPerimT,
  studioPrimSeed,
  styleOutlineSvgPath,
  stylePortHandle,
} from '@/pages/Twin2dEditor/scripts/styleStudioOps'

/**
 * 构造归一化后的测试节点样式。
 * @param raw 待覆盖的原始样式字段
 */
function makeStyle(raw: Record<string, unknown> = {}): Twin2dNodeStyle {
  const first = normalizeNodeStyles([
    { id: 's1', size: { w: 120, h: 80 }, ...raw },
  ])[0]
  if (first === undefined) throw new Error('测试样式构造失败')
  return first
}

/**
 * 构造归一化后的测试图元。
 * @param raw 待覆盖的原始图元字段
 */
function makePrim(raw: Record<string, unknown>): Twin2dPrim {
  const first = normalizePrims([{ id: 'p1', kind: 'box', ...raw }], 0)[0]
  if (first === undefined) throw new Error('测试图元构造失败')
  return first
}

/** 验证周长参数吸附与连接轮廓路径生成。 */
describe('snapPerimT & styleOutlineSvgPath', () => {
  /** 验证周长参数按关键锚点吸附并归一化越界值。 */
  it('将周长参数磁吸到四边中点与四角，超出区间自动归一化', () => {
    expect(snapPerimT(0.129)).toBe(0.125)
    expect(snapPerimT(0.995)).toBe(0)
    expect(snapPerimT(1.372)).toBe(0.375)
    expect(snapPerimT(0.2)).toBe(0.2)
  })

  /** 验证四类连接轮廓均输出合法 SVG 路径。 */
  it('四类连接轮廓均生成有效 SVG path', () => {
    expect(styleOutlineSvgPath({ w: 100, h: 60 }, { kind: 'rect', r: 0 })).toBe(
      'M 0 0 H 100 V 60 H 0 Z',
    )
    expect(
      styleOutlineSvgPath({ w: 100, h: 60 }, { kind: 'round', r: 10 }),
    ).toContain('A 10 10')
    expect(
      styleOutlineSvgPath({ w: 100, h: 60 }, { kind: 'round', r: 0 }),
    ).toBe('M 0 0 H 100 V 60 H 0 Z')
    expect(
      styleOutlineSvgPath({ w: 100, h: 60 }, { kind: 'capsule', r: 0 }),
    ).toContain('A 30 30')
    expect(
      styleOutlineSvgPath({ w: 100, h: 60 }, { kind: 'ellipse', r: 0 }),
    ).toContain('A 50 30')
  })
})

/** 验证引脚句柄计算、拖拽与轮廓创建。 */
describe('stylePortHandle / dragStylePort / createPortAtOutline', () => {
  const basePort: Twin2dPort = {
    id: 'p1',
    name: '进',
    at: { kind: 'perim', t: 0.875 },
    dir: 'both',
    side: 'left',
    showName: false,
    marker: null,
  }

  /** 验证按 perim 与 xy 两种定位模式计算坐标与朝向。 */
  it('按 perim 与 xy 计算本地坐标和方向', () => {
    const perimH = stylePortHandle(
      { w: 100, h: 60 },
      { kind: 'rect', r: 0 },
      basePort,
    )
    expect(perimH.side).toBe('left')
    expect(perimH.at.x).toBeCloseTo(0)
    expect(perimH.at.y).toBeCloseTo(30)

    const xyPort: Twin2dPort = {
      ...basePort,
      at: { kind: 'xy', x: 0.5, y: 0.25 },
      side: 'top',
    }
    const xyH = stylePortHandle(
      { w: 100, h: 60 },
      { kind: 'rect', r: 0 },
      xyPort,
    )
    expect(xyH.at).toEqual({ x: 50, y: 15 })
  })

  /** 验证拖动周长引脚更新位置与默认侧向且无变化返回原引用。 */
  it('拖动 perim 引脚沿轮廓移动并同步默认侧向，原位不动时返回同引用', () => {
    const moved = dragStylePort(
      { w: 100, h: 60 },
      basePort,
      { x: 100, y: 30 },
      true,
    )
    expect(moved.at).toEqual({ kind: 'perim', t: 0.375 })
    expect(moved.side).toBe('right')

    const same = dragStylePort(
      { w: 100, h: 60 },
      moved,
      { x: 100, y: 30 },
      true,
    )
    expect(same).toBe(moved)

    const free = dragStylePort(
      { w: 100, h: 60 },
      { ...basePort, side: 'auto' },
      { x: 73, y: 0 },
      false,
    )
    expect(free.side).toBe('auto')
    expect(free.at.kind).toBe('perim')
  })

  /** 验证拖动相对坐标引脚支持吸附、自由拖动与范围钳位。 */
  it('拖动 xy 引脚支持磁吸与自由模式并钳位在 [0, 1]', () => {
    const xyPort: Twin2dPort = {
      ...basePort,
      at: { kind: 'xy', x: 0.1, y: 0.1 },
    }
    const snapped = dragStylePort(
      { w: 100, h: 100 },
      xyPort,
      { x: 49, y: 76 },
      true,
    )
    expect(snapped.at).toEqual({ kind: 'xy', x: 0.5, y: 0.75 })

    const same = dragStylePort(
      { w: 100, h: 100 },
      snapped,
      { x: 50, y: 75 },
      true,
    )
    expect(same).toBe(snapped)

    const free = dragStylePort(
      { w: 100, h: 100 },
      xyPort,
      { x: 33, y: 120 },
      false,
    )
    expect(free.at).toEqual({ kind: 'xy', x: 0.33, y: 1 })
  })

  /** 验证在轮廓上新建引脚时避免 ID 冲突。 */
  it('在轮廓上创建不重号的新引脚', () => {
    const p1 = createPortAtOutline([], { w: 100, h: 60 }, { x: 50, y: 0 }, true)
    expect(p1.id).toMatch(/^port-[0-9a-f]{6}$/)
    expect(p1.side).toBe('top')
    expect(p1.at).toEqual({ kind: 'perim', t: 0.125 })

    const p2 = createPortAtOutline(
      [p1],
      { w: 100, h: 60 },
      { x: 20, y: 60 },
      false,
    )
    expect(p2.id).toMatch(/^port-[0-9a-f]{6}$/)
    expect(p2.id).not.toBe(p1.id)
    expect(p2.side).toBe('bottom')
  })
})

/** 验证节点缩放及图元拖拽、内缩与尺寸调整。 */
describe('resizeStyleNodeSize / dragPrimBy / resizeFillInset / resizePrimBy', () => {
  /** 验证节点尺寸手柄缩放遵守步进与最小尺寸限制。 */
  it('拖动节点尺寸手柄按步进或 1px 缩放并保证最小 8px', () => {
    expect(
      resizeStyleNodeSize({ w: 100, h: 60 }, 'se', { x: 11, y: -9 }, true),
    ).toEqual({ w: 112, h: 52 })
    expect(
      resizeStyleNodeSize({ w: 100, h: 60 }, 'e', { x: -200, y: 20 }, false),
    ).toEqual({ w: 8, h: 60 })
    expect(
      resizeStyleNodeSize({ w: 100, h: 60 }, 's', { x: 20, y: 5 }, false),
    ).toEqual({ w: 100, h: 65 })
    const base = { w: 100, h: 60 }
    expect(resizeStyleNodeSize(base, 'se', { x: 0, y: 0 }, true)).toBe(base)
  })

  /** 验证绝对定位图元拖拽支持磁吸、反向锚定与百分比偏移。 */
  it('拖动 abs 图元支持中心/边缘磁吸、right/bottom 锚定、百分比位移与自由模式', () => {
    const absPrim = makePrim({
      at: { kind: 'abs', left: 10, top: 10 },
      size: { w: 20, h: 20 },
    })
    const snapped = dragPrimBy(
      absPrim,
      { w: 100, h: 100 },
      { x: 10, y: 10, w: 20, h: 20 },
      { x: 29, y: -9 },
      true,
    )
    expect(snapped.prim.at).toMatchObject({ kind: 'abs', left: 40, top: 0 })
    expect(snapped.guides).toEqual([
      { axis: 'x', at: 50 },
      { axis: 'y', at: 0 },
    ])

    const rightBottomPct = makePrim({
      at: { kind: 'abs', left: null, right: '10%', top: null, bottom: 20 },
    })
    const shifted = dragPrimBy(
      rightBottomPct,
      { w: 100, h: 100 },
      { x: 70, y: 60, w: 20, h: 20 },
      { x: 10, y: 5 },
      false,
    )
    expect(shifted.prim.at).toMatchObject({
      kind: 'abs',
      left: null,
      right: '0%',
      top: null,
      bottom: 15,
    })

    const autoAbs = makePrim({
      at: { kind: 'abs', left: 'auto', top: 'auto' },
    })
    expect(
      dragPrimBy(
        autoAbs,
        { w: 100, h: 100 },
        { x: 0, y: 0, w: 20, h: 20 },
        { x: 10, y: 10 },
        false,
      ).prim.at,
    ).toMatchObject({ left: 'auto', top: 'auto' })
  })

  /** 验证 anchor 与 perim 图元拖拽维持原模式且 flow 图元保持原引用。 */
  it('拖动 anchor 与 perim 图元保持原摆位模式；flow 图元原样返回不破坏布局', () => {
    const anchor = makePrim({
      at: { kind: 'anchor', anchor: 'c', dx: 0, dy: 0 },
    })
    const nearZero = dragPrimBy(
      anchor,
      { w: 100, h: 80 },
      { x: 40, y: 30, w: 20, h: 20 },
      { x: 2, y: -3 },
      true,
    )
    expect(nearZero.prim).toBe(anchor)
    expect(nearZero.guides).toHaveLength(2)

    const movedAnchor = dragPrimBy(
      anchor,
      { w: 100, h: 80 },
      { x: 40, y: 30, w: 20, h: 20 },
      { x: 15, y: -12 },
      true,
    )
    expect(movedAnchor.prim.at).toEqual({
      kind: 'anchor',
      anchor: 'c',
      dx: 15,
      dy: -12,
    })

    const perim = makePrim({ at: { kind: 'perim', t: 0.125 } })
    const movedPerim = dragPrimBy(
      perim,
      { w: 100, h: 100 },
      { x: 40, y: 0, w: 20, h: 20 },
      { x: 50, y: 40 },
      true,
    )
    expect(movedPerim.prim.at).toMatchObject({ kind: 'perim', t: 0.375 })
    const samePerim = dragPrimBy(
      perim,
      { w: 100, h: 100 },
      { x: 40, y: 0, w: 20, h: 20 },
      { x: 0, y: 0 },
      true,
    )
    expect(samePerim.prim).toBe(perim)

    const flow = makePrim({ at: { kind: 'flow' } })
    expect(
      dragPrimBy(
        flow,
        { w: 100, h: 80 },
        { x: 0, y: 0, w: 20, h: 20 },
        { x: 10, y: 10 },
        true,
      ).prim,
    ).toBe(flow)
  })

  /** 验证填充图元按四边调整内缩且非填充图元返回原引用。 */
  it('resizeFillInset 按四边调整内缩；非 fill 图元原样返回', () => {
    const fill = makePrim({ at: { kind: 'fill', inset: [4, 8, 4, 8] } })
    expect(
      resizeFillInset(fill, 'top', { x: 0, y: 6 }, { w: 100, h: 80 }).at,
    ).toEqual({
      kind: 'fill',
      inset: [10, 8, 4, 8],
    })
    expect(
      resizeFillInset(fill, 'right', { x: -4, y: 0 }, { w: 100, h: 80 }).at,
    ).toEqual({
      kind: 'fill',
      inset: [4, 12, 4, 8],
    })
    expect(
      resizeFillInset(fill, 'bottom', { x: 0, y: -5 }, { w: 100, h: 80 }).at,
    ).toEqual({
      kind: 'fill',
      inset: [4, 8, 9, 8],
    })
    expect(
      resizeFillInset(fill, 'left', { x: 3, y: 0 }, { w: 100, h: 80 }).at,
    ).toEqual({
      kind: 'fill',
      inset: [4, 8, 4, 11],
    })
    const flow = makePrim({ at: { kind: 'flow' } })
    expect(
      resizeFillInset(flow, 'top', { x: 0, y: 5 }, { w: 100, h: 80 }),
    ).toBe(flow)
  })

  /** 验证图元缩放、绝对定位转换与微调算子行为。 */
  it('resizePrimBy 对非 fill 图元缩放并忽略 fill；convertPrimToAbs 与 nudgePrimBy 正确工作', () => {
    const fill = makePrim({ at: { kind: 'fill', inset: [0, 0, 0, 0] } })
    expect(
      resizePrimBy(
        fill,
        { x: 0, y: 0, w: 40, h: 40 },
        'se',
        { x: 10, y: 10 },
        true,
      ),
    ).toBe(fill)

    const box = makePrim({ size: { w: 'auto', h: 20 } })
    expect(
      resizePrimBy(
        box,
        { x: 0, y: 0, w: 30, h: 20 },
        'se',
        { x: 5, y: 3 },
        true,
      ).size,
    ).toEqual({ w: 36, h: 24 })
    expect(
      resizePrimBy(
        box,
        { x: 0, y: 0, w: 30, h: 20 },
        'e',
        { x: -100, y: 10 },
        false,
      ).size,
    ).toEqual({ w: 4, h: 20 })
    const exactBox = makePrim({ size: { w: 30, h: 20 } })
    expect(
      resizePrimBy(
        exactBox,
        { x: 0, y: 0, w: 30, h: 20 },
        's',
        { x: 0, y: 0 },
        false,
      ),
    ).toBe(exactBox)

    const converted = convertPrimToAbs(box, { x: 12.4, y: 18.6, w: 30, h: 20 })
    expect(converted.at).toEqual({
      kind: 'abs',
      left: 12,
      right: null,
      top: 19,
      bottom: null,
      tx: '0',
      ty: '0',
    })

    expect(
      nudgePrimBy(converted, { w: 100, h: 80 }, { x: 2, y: -3 }).at,
    ).toMatchObject({
      left: 14,
      top: 16,
    })
    expect(
      nudgePrimBy(
        makePrim({ at: { kind: 'anchor', anchor: 'tl', dx: 1, dy: 2 } }),
        { w: 100, h: 80 },
        { x: 5, y: -1 },
      ).at,
    ).toMatchObject({ dx: 6, dy: 1 })
    expect(
      nudgePrimBy(
        makePrim({ at: { kind: 'perim', t: 0.25, dx: 0, dy: 0 } }),
        { w: 100, h: 80 },
        { x: 3, y: 4 },
      ).at,
    ).toMatchObject({ dx: 3, dy: 4 })
    expect(nudgePrimBy(box, { w: 100, h: 80 }, { x: 1, y: 1 })).toBe(box)
  })
})

/** 验证图元摘要、种子、深层替换与 DOM 量测工具。 */
describe('primDisplaySummary / studioPrimSeed / replace* / styleStudioMeasure', () => {
  /** 验证四类图元各来源分支生成的语义摘要文案。 */
  it('覆盖四种图元及其各来源分支的语义摘要', () => {
    expect(
      primDisplaySummary(
        makePrim({ kind: 'txt', src: { kind: 'lit', text: '蒸汽' } }),
      ),
    ).toBe('“蒸汽”')
    expect(
      primDisplaySummary(
        makePrim({ kind: 'txt', src: { kind: 'lit', text: '' } }),
      ),
    ).toBe('空文本')
    const baseTxt = makePrim({
      kind: 'txt',
      src: { kind: 'slot', slot: 'temp' },
    })
    if (baseTxt.kind !== 'txt') throw new Error('expected txt prim')
    expect(primDisplaySummary(baseTxt)).toBe('槽位 temp')
    expect(
      primDisplaySummary({ ...baseTxt, src: { kind: 'slot', slot: '' } }),
    ).toBe('未选槽位')
    expect(
      primDisplaySummary(makePrim({ kind: 'txt', src: { kind: 'label' } })),
    ).toBe('节点显示名')
    expect(
      primDisplaySummary(makePrim({ kind: 'txt', src: { kind: 'badge' } })),
    ).toBe('节点角标')
    expect(
      primDisplaySummary(makePrim({ kind: 'txt', src: { kind: 'id' } })),
    ).toBe('节点 ID')

    const baseIco = makePrim({
      kind: 'ico',
      src: { kind: 'name', name: 'sun' },
    })
    if (baseIco.kind !== 'ico') throw new Error('expected ico prim')
    expect(
      primDisplaySummary(
        makePrim({ kind: 'ico', src: { kind: 'sprite', id: 'ico-hx' } }),
      ),
    ).toBe('ico-hx')
    expect(primDisplaySummary(baseIco)).toBe('sun')
    expect(
      primDisplaySummary({ ...baseIco, src: { kind: 'name', name: '' } }),
    ).toBe('未选图标')
    expect(
      primDisplaySummary(
        makePrim({ kind: 'ico', src: { kind: 'asset', ref: 'asset:1' } }),
      ),
    ).toBe('素材图标')
    expect(
      primDisplaySummary({
        ...baseIco,
        src: {
          kind: 'draw',
          viewBox: [24, 24],
          parts: [
            {
              shape: { kind: 'path', d: 'M0 0 L10 10' },
              fill: { kind: 'none' },
              strokes: [],
            },
          ],
        },
      }),
    ).toBe('手绘 1 笔')
    expect(
      primDisplaySummary(makePrim({ kind: 'ico', src: { kind: 'none' } })),
    ).toBe('空图标')

    expect(
      primDisplaySummary(
        makePrim({
          kind: 'vec',
          shape: { kind: 'ellipse', cx: 10, cy: 10, rx: 8, ry: 6 },
        }),
      ),
    ).toBe('椭圆')
    expect(
      primDisplaySummary(makePrim({ kind: 'box', layout: { flow: 'row' } })),
    ).toBe('横排')
    expect(
      primDisplaySummary(makePrim({ kind: 'box', layout: { flow: 'col' } })),
    ).toBe('竖排')
    expect(
      primDisplaySummary(makePrim({ kind: 'box', layout: { flow: 'none' } })),
    ).toBe('')
  })

  /** 验证新建图元种子区分流式容器与根层居中定位。 */
  it('studioPrimSeed 区分流式父容器与根层居中自由定位', () => {
    expect(studioPrimSeed('box', { w: 120, h: 80 }, true).at).toBeUndefined()
    expect(studioPrimSeed('box', { w: 120, h: 80 }, false).at).toMatchObject({
      kind: 'abs',
      left: 40,
      top: 28,
    })
  })

  /** 验证深层替换图元与引脚且无变化时保持原引用。 */
  it('replacePrimInStyle 与 replacePortInStyle 支持深层替换并在无变化时保持同引用', () => {
    const style = makeStyle({
      ports: [{ id: 'p1', side: 'left' }],
      prims: [
        { id: 'outer', kind: 'box', children: [{ id: 'inner', kind: 'txt' }] },
      ],
    })
    const outer = style.prims[0]
    if (outer?.kind !== 'box' || outer.children[0] === undefined)
      throw new Error('bad fixture')

    expect(replacePrimInStyle(style, outer.children[0])).toBe(style)
    const updated = replacePrimInStyle(style, {
      ...outer.children[0],
      hidden: true,
    })
    expect(updated).not.toBe(style)
    expect(
      updated.prims[0]?.kind === 'box' && updated.prims[0].children[0]?.hidden,
    ).toBe(true)

    const ghost = makePrim({ id: 'missing' })
    expect(replacePrimInStyle(style, ghost)).toBe(style)

    const port = style.ports[0]
    if (port === undefined) throw new Error('missing port')
    expect(replacePortInStyle(style, port)).toBe(style)
    expect(
      replacePortInStyle(style, { ...port, name: '新名' }).ports[0]?.name,
    ).toBe('新名')
    expect(replacePortInStyle(style, { ...port, id: 'nope' })).toBe(style)
  })

  /** 验证局部坐标换算、矩形量测与空值兜底逻辑。 */
  it('styleStudioMeasure 准确换算局部坐标、量测 DOM 矩形并处理空值兜底', () => {
    expect(
      clientToNodeLocal(null, { w: 100, h: 50 }, { clientX: 10, clientY: 10 }),
    ).toBeNull()
    expect(measureStudioPrimRect(null, { w: 100, h: 50 }, 'p1')).toBeNull()
    expect(fallbackNodeRect({ w: 80, h: 40 })).toEqual({
      x: 0,
      y: 0,
      w: 80,
      h: 40,
    })
    expect(clampStudioZoom(0.1)).toBe(0.5)
    expect(clampStudioZoom(9)).toBe(4)
    expect(clampStudioZoom(1.75)).toBe(1.75)

    const host = document.createElement('div')
    const parentEl = document.createElement('div')
    parentEl.setAttribute('data-prim-id', 'outer')
    const childEl = document.createElement('span')
    childEl.setAttribute('data-prim-id', 'inner')
    parentEl.appendChild(childEl)
    host.appendChild(parentEl)

    host.getBoundingClientRect = () => new DOMRect(10, 20, 200, 100)
    parentEl.getBoundingClientRect = () => new DOMRect(30, 40, 100, 60)
    childEl.getBoundingClientRect = () => new DOMRect(50, 50, 40, 20)

    expect(
      clientToNodeLocal(host, { w: 100, h: 50 }, { clientX: 110, clientY: 70 }),
    ).toEqual({
      x: 50,
      y: 25,
    })
    expect(measureStudioPrimRect(host, { w: 100, h: 50 }, 'inner')).toEqual({
      x: 20,
      y: 15,
      w: 20,
      h: 10,
    })

    const style = makeStyle({
      size: { w: 100, h: 50 },
      prims: [
        { id: 'outer', kind: 'box', children: [{ id: 'inner', kind: 'txt' }] },
      ],
    })
    expect(measureStudioParentSize(host, style, 'inner')).toEqual({
      w: 50,
      h: 30,
    })
    expect(measureStudioParentSize(host, style, 'outer')).toEqual({
      w: 100,
      h: 50,
    })

    const ev = new Event('pointerdown')
    Object.defineProperty(ev, 'target', { value: childEl })
    expect(hitStudioPrimId(ev)).toBe('inner')
    expect(hitStudioPrimId(new Event('pointerdown'))).toBe('')

    const positionedStyle = makeStyle({
      size: { w: 100, h: 50 },
      prims: [
        {
          id: 'outer',
          kind: 'box',
          at: { kind: 'fill', inset: [5, 10, 5, 10] },
          children: [{ id: 'inner', kind: 'txt' }],
        },
      ],
    })
    expect(measureStudioContainingRect(host, positionedStyle, 'inner')).toEqual(
      {
        x: 10,
        y: 10,
        w: 50,
        h: 30,
      },
    )
    expect(measureStudioContainingRect(host, style, 'inner')).toEqual({
      x: 0,
      y: 0,
      w: 100,
      h: 50,
    })
    const collected = collectStudioPrimGeometries(host, positionedStyle)
    expect(collected.map((item) => item.prim.id)).toEqual(['outer', 'inner'])
    expect(collected[1]?.ancestorIds.has('outer')).toBe(true)
    parentEl.style.opacity = '0'
    expect(collectStudioPrimGeometries(host, positionedStyle)).toEqual([])
    parentEl.style.opacity = ''
  })
})
