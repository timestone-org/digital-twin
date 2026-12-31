/**
 * @fileoverview 验证节点端口点坐标与朝向换算、四档旋转吸附、旋转手势及多选拖动落位契约。
 */
import { portWorldPos } from '@dt/twin2d'
import type {
  Twin2dNode,
  Twin2dNodeRotation,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dPortAt,
  Twin2dSide,
} from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  snapDragNodes,
  nodePortDots,
  rotationOf,
  snapRotation,
  withNodeRotation,
} from '@/pages/Twin2dEditor/scripts/portOps'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import type { Twin2dSnapOptions } from '@/pages/Twin2dEditor/scripts/snapping'

const SIZE = { w: 40, h: 20 } // 非对称测试节点设计尺寸

// 默认测试节点基线数据
const BASE_NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 100,
  y: 50,
  w: 40,
  h: 20,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '',
  labelPos: 'bottom',
  status: '',
  accent: '',
  badge: '',
  badgeColor: '',
  badgeShape: 'round',
  tags: {},
  slots: [],
  layers: [],
  patch: {},
  ports: [],
}

/**
 * 构造测试端口定义。
 * @param id 端口 ID
 * @param at 端口锚点位置
 * @param side 端口默认朝向
 */
function makePort(
  id: string,
  at: Twin2dPortAt,
  side: Twin2dSide = 'left',
): Twin2dPort {
  return {
    id,
    name: id.toUpperCase(),
    at,
    dir: 'passive',
    side,
    showName: false,
    marker: null,
  }
}

// 左右分布的测试样式端口列表
const STYLE_PORTS: readonly Twin2dPort[] = [
  makePort('a', { kind: 'xy', x: 0, y: 0.5 }, 'left'),
  makePort('k', { kind: 'xy', x: 1, y: 0.5 }, 'right'),
]

/**
 * 构造测试节点样式。
 * @param over 需要覆盖的样式字段
 */
function makeStyle(over: Partial<Twin2dNodeStyle> = {}): Twin2dNodeStyle {
  return {
    id: 's1',
    name: '二极管',
    category: 'circuit',
    accent: 'var(--accent-primary)',
    defaultStatus: 'hidden',
    size: SIZE,
    prims: [],
    ports: STYLE_PORTS,
    slots: [],
    outline: { kind: 'rect', r: 0 },
    variants: [],
    ...over,
  }
}

/**
 * 构造测试节点。
 * @param over 需要覆盖的节点字段
 */
function makeNode(over: Partial<Twin2dNode> = {}): Twin2dNode {
  return { ...BASE_NODE, ...over }
}

/**
 * 将样式列表构建为按 ID 索引的只读映射。
 * @param styles 节点样式列表
 */
function styleMap(
  ...styles: readonly Twin2dNodeStyle[]
): ReadonlyMap<string, Twin2dNodeStyle> {
  return new Map(styles.map((style) => [style.id, style]))
}

/**
 * 基于默认吸附选项构造覆盖配置。
 * @param over 需要覆盖的吸附字段
 */
function snapWith(over: Partial<Twin2dSnapOptions> = {}): Twin2dSnapOptions {
  return { ...TWIN_2D_DEFAULT_SNAP, ...over }
}

const FREE = snapWith({ enabled: false }) // 关闭吸附的测试配置

/** 验证节点端口点坐标、键值与朝向计算。 */
describe('端口点', () => {
  /** 验证端口点坐标与 portWorldPos 计算结果一致。 */
  it('两个引脚各出一个点，坐标与 portWorldPos 同源', () => {
    const node = makeNode()
    const style = makeStyle()

    const dots = nodePortDots(node, style)

    expect(dots.map((dot) => dot.portId)).toEqual(['a', 'k'])
    expect(dots.map((dot) => dot.at)).toEqual([
      portWorldPos(node, style, 'a'),
      portWorldPos(node, style, 'k'),
    ])
    expect(dots[0]?.at).toEqual({ x: 100, y: 60 })
    expect(dots[1]?.at).toEqual({ x: 140, y: 60 })
  })

  /** 验证不同节点的同名端口具有唯一键值。 */
  it('键带上节点 id，两个节点的同名引脚不重号', () => {
    const style = makeStyle()

    const left = nodePortDots(makeNode({ id: 'n1' }), style)
    const right = nodePortDots(makeNode({ id: 'n2' }), style)

    const keys = new Set([...left, ...right].map((dot) => dot.key))
    expect(keys.size).toBe(4)
  })

  /** 验证端口显示名称原样透传。 */
  it('引脚名原样带出来，供点上的 title 用', () => {
    expect(nodePortDots(makeNode(), makeStyle())[0]?.name).toBe('A')
  })

  /** 验证节点级同 ID 端口覆盖样式级端口。 */
  it('节点上的同 id 端口覆盖样式里的那一个', () => {
    const node = makeNode({
      ports: [makePort('a', { kind: 'xy', x: 0.5, y: 0 }, 'top')],
    })

    const dots = nodePortDots(node, makeStyle())

    expect(dots.find((dot) => dot.portId === 'a')?.at).toEqual({
      x: 120,
      y: 50,
    })
    expect(dots).toHaveLength(2)
  })

  /** 验证节点追加的端口也会输出端口点。 */
  it('节点追加的端口也出点', () => {
    const node = makeNode({
      ports: [makePort('g', { kind: 'xy', x: 0.5, y: 1 }, 'bottom')],
    })

    expect(nodePortDots(node, makeStyle()).map((dot) => dot.portId)).toEqual([
      'g',
      'a',
      'k',
    ])
  })

  /** 验证空 ID 端口会被忽略。 */
  it('没有身份的端口整条丢掉', () => {
    const style = makeStyle({
      ports: [...STYLE_PORTS, makePort('', { kind: 'xy', x: 0.5, y: 0.5 })],
    })

    expect(nodePortDots(makeNode(), style)).toHaveLength(2)
  })

  /** 验证旋转 90 度后端口位置与朝向同步旋转。 */
  it('转过 90° 的节点，贴左边的引脚朝上、坐标也跟着转', () => {
    const dots = nodePortDots(makeNode({ rotate: 90 }), makeStyle())

    expect(dots[0]).toMatchObject({ side: 'top', at: { x: 120, y: 40 } })
    expect(dots[1]).toMatchObject({ side: 'bottom', at: { x: 120, y: 80 } })
  })

  /** 验证水平镜像后左右端口位置与朝向互换。 */
  it('镜像过的节点，左右两个引脚对调', () => {
    const dots = nodePortDots(makeNode({ flipX: true }), makeStyle())

    expect(dots[0]).toMatchObject({ side: 'right', at: { x: 140, y: 60 } })
    expect(dots[1]).toMatchObject({ side: 'left', at: { x: 100, y: 60 } })
  })

  /** 验证周长参数端口沿用同一世界坐标换算契约。 */
  it('周长参数那一档也走同一条换算', () => {
    const style = makeStyle({
      ports: [makePort('t', { kind: 'perim', t: 0.25 }, 'top')],
    })
    const node = makeNode()

    expect(nodePortDots(node, style)[0]?.at).toEqual(
      portWorldPos(node, style, 't'),
    )
  })
})

/** 验证角度向四档直角旋转值吸附。 */
describe('四档旋转', () => {
  /**
   * 验证任意角度吸附到最近直角档位。
   * @param deg 输入角度
   * @param turn 预期档位
   */
  it.each<[number, Twin2dNodeRotation]>([
    [0, 0],
    [44, 0],
    [45, 90],
    [90, 90],
    [134, 90],
    [135, 180],
    [180, 180],
    [270, 270],
    [315, 0],
    [359, 0],
    [360, 0],
  ])('%s° 吸到 %s 档', (deg, turn) => {
    expect(snapRotation(deg)).toBe(turn)
  })

  /** 验证负角度与超一整圈角度会先归一化。 */
  it('负角与超过一整圈的角都先绕回来', () => {
    expect(snapRotation(-90)).toBe(270)
    expect(snapRotation(-450)).toBe(270)
    expect(snapRotation(810)).toBe(90)
  })

  /** 验证非有限角度值回退到 0 度档。 */
  it('非有限值回 0 档，绝不产出 NaN', () => {
    expect(snapRotation(Number.NaN)).toBe(0)
    expect(snapRotation(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

/** 验证指针旋转手势到目标档位的换算。 */
describe('旋转手势', () => {
  const CENTER = { x: 0, y: 0 }

  /** 验证顺时针旋转 90 度进入下一档。 */
  it('顺时针扫过一个直角就进下一档', () => {
    expect(rotationOf(0, CENTER, { x: 10, y: 0 }, { x: 0, y: 10 })).toBe(90)
  })

  /** 验证逆时针从 0 度退至 270 度档。 */
  it('逆时针扫回去，从 0 档退到 270', () => {
    expect(rotationOf(0, CENTER, { x: 10, y: 0 }, { x: 0, y: -10 })).toBe(270)
  })

  /** 验证旋转一整圈回到起始档位。 */
  it('扫过一整圈回到起手那一档', () => {
    expect(rotationOf(180, CENTER, { x: 10, y: 0 }, { x: 10, y: 0 })).toBe(180)
  })

  /** 验证从 270 度顺时针旋转 90 度回绕至 0 度档。 */
  it('从 270 再顺时针一个直角绕回 0', () => {
    expect(rotationOf(270, CENTER, { x: 10, y: 0 }, { x: 0, y: 10 })).toBe(0)
  })

  /** 验证起始位置无偏移时保持原旋转档位。 */
  it('起手那一下不动，档位不变', () => {
    expect(rotationOf(90, CENTER, { x: 0, y: -30 }, { x: 0, y: -30 })).toBe(90)
  })
})

/** 验证更新节点旋转档位操作。 */
describe('换档', () => {
  const nodes: readonly Twin2dNode[] = [
    makeNode({ id: 'n1' }),
    makeNode({ id: 'n2' }),
  ]

  /** 验证修改旋转档位时仅替换目标节点引用。 */
  it('换了档出一份新表，其余节点原样带着', () => {
    const next = withNodeRotation(nodes, 'n1', 180)

    expect(next[0]?.rotate).toBe(180)
    expect(next[1]).toBe(nodes[1])
  })

  /** 验证档位未变化时返回原数组引用。 */
  it('档位没变就原样返回入参那个引用', () => {
    expect(withNodeRotation(nodes, 'n1', 0)).toBe(nodes)
  })

  /** 验证目标节点不存在时返回原数组引用。 */
  it('节点不在表里也原样返回', () => {
    expect(withNodeRotation(nodes, 'missing', 90)).toBe(nodes)
  })
})

/** 验证节点拖动吸附与落位规则。 */
describe('拖动落位', () => {
  /** 验证关闭吸附时按原始位移移动且不产生参考线。 */
  it('关掉吸附时位移原样落地', () => {
    const nodes = [makeNode()]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 7, dy: -3 },
      FREE,
    )

    expect(move.nodes[0]).toMatchObject({ x: 107, y: 47 })
    expect(move.guides).toEqual([])
  })

  /** 验证仅开启网格吸附时对齐最近网格线。 */
  it('开着吸附时落到最近的一格网格线上', () => {
    const move = snapDragNodes(
      [makeNode()],
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 7, dy: -3 },
      snapWith({ guides: false }),
    )

    expect(move.nodes[0]).toMatchObject({ x: 100, y: 40 })
  })

  /** 验证同级节点边线吸附优先于网格并返回参考线。 */
  it('同级节点的边线压过网格，并交出这一帧的参考线', () => {
    const nodes = [makeNode(), makeNode({ id: 'n2', x: 300, y: 47 })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 7, dy: -3 },
      snapWith(),
    )

    expect(move.nodes[0]).toMatchObject({ x: 100, y: 47 })
    expect(move.guides).toEqual([{ axis: 'y', at: 47 }])
  })

  /** 验证多选拖动时所有节点统一应用主选中节点的吸附位移。 */
  it('多选时其余节点原样加主选中那个差值', () => {
    const nodes = [makeNode(), makeNode({ id: 'n2', x: 220, y: 130 })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1', 'n2'], leadId: 'n1', dx: 7, dy: -3 },
      snapWith({ guides: false }),
    )

    expect(move.nodes[0]).toMatchObject({ x: 100, y: 40 })
    expect(move.nodes[1]).toMatchObject({ x: 220, y: 120 })
  })

  /** 验证拖动中的节点集合不与自身边线吸附。 */
  it('正在拖的节点不吸自己那条线', () => {
    const nodes = [makeNode(), makeNode({ id: 'n2' })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1', 'n2'], leadId: 'n1', dx: 3, dy: 0 },
      snapWith({ grid: 1 }),
    )

    expect(move.nodes[0]).toMatchObject({ x: 103 })
    expect(move.nodes[1]).toMatchObject({ x: 103 })
  })

  /** 验证未参与拖动的节点保持原对象引用。 */
  it('没被拖的节点原样带着，连引用都不换', () => {
    const nodes = [makeNode(), makeNode({ id: 'n2', x: 220, y: 130 })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 7, dy: -3 },
      FREE,
    )

    expect(move.nodes[1]).toBe(nodes[1])
  })

  /** 验证旋转 90 度的节点按交换后的宽高计算吸附边线。 */
  it('转过 90° 的节点按换过来的宽高吸边', () => {
    const nodes = [
      makeNode({ rotate: 90 }),
      makeNode({ id: 'n2', x: 115, y: 400 }),
    ]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 4, dy: 0 },
      snapWith({ grid: 1 }),
    )

    expect(move.nodes[0]).toMatchObject({ x: 105 })
  })

  /** 验证零位移时返回原数组引用。 */
  it('一步都没挪时原样返回入参那个引用', () => {
    const nodes = [makeNode()]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 0, dy: 0 },
      FREE,
    )

    expect(move.nodes).toBe(nodes)
  })

  /** 验证非有限位移按无移动处理。 */
  it('位移不是有限数时按没挪算', () => {
    const nodes = [makeNode()]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: Number.NaN, dy: 0 },
      FREE,
    )

    expect(move.nodes).toBe(nodes)
  })

  /** 验证主选中节点样式缺失时不移动任何节点。 */
  it('主选中的样式悬空时整批不动', () => {
    const nodes = [makeNode({ styleId: 'gone' })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 7, dy: -3 },
      FREE,
    )

    expect(move.nodes).toBe(nodes)
    expect(move.guides).toEqual([])
  })

  /** 验证主选中节点不在列表中时不移动任何节点。 */
  it('主选中不在表里时整批不动', () => {
    const nodes = [makeNode()]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['gone'], leadId: 'gone', dx: 7, dy: -3 },
      FREE,
    )

    expect(move.nodes).toBe(nodes)
  })

  /** 验证样式缺失的同级节点不参与吸附参考线计算。 */
  it('样式悬空的同级节点不进可吸线', () => {
    const nodes = [makeNode(), makeNode({ id: 'n2', styleId: 'gone', x: 105 })]

    const move = snapDragNodes(
      nodes,
      styleMap(makeStyle()),
      { ids: ['n1'], leadId: 'n1', dx: 3, dy: 0 },
      snapWith({ grid: 1 }),
    )

    expect(move.nodes[0]).toMatchObject({ x: 103 })
  })
})
