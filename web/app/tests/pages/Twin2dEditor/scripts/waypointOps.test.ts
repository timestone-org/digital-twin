/**
 * @fileoverview 连线端点解析、轮廓起线、折线投影与拐点编辑算子的单元测试。
 */
import {
  Twin2dEdgeLayer,
  applyNodeTransform,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dEdge } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import type { Twin2dSnapOptions } from '@/pages/Twin2dEditor/scripts/snapping'
import {
  dropEndpoint,
  edgeEnds,
  edgePolyline,
  grabOutline,
  insertWaypoint,
  insertWaypointOnPath,
  moveWaypoint,
  projectOnPolyline,
  removeWaypoint,
  resolveEdgeEnd,
} from '@/pages/Twin2dEditor/scripts/waypointOps'

// 示例引脚标记图形定义
const PIN = {
  shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
  strokes: [{ id: 'pin-0', width: 3 }],
  length: 12,
}

// 含左右端口与引脚的示例节点样式
const NODE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  ports: [
    { id: 'r', at: { kind: 'perim', t: 0.375 }, side: 'right' },
    { id: 'l', at: { kind: 'perim', t: 0.875 }, side: 'left' },
    { id: 'pin', at: { kind: 'perim', t: 0.375 }, side: 'right', marker: PIN },
  ],
}

// 示例直线走线样式
const EDGE_STYLE = {
  id: 'es',
  name: '直线',
  route: 'straight',
  cornerRadius: 0,
  strokes: [{ id: 'core', width: 2 }],
}

// 示例成对节点列表
const NODES = [
  { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
  { id: 'b', styleId: 'ns', x: 400, y: 0, w: 100, h: 60 },
]

// 两端使用周长参数的示例连线
const EDGE = {
  id: 'e1',
  styleId: 'es',
  from: { nodeId: 'a', t: 0.375 },
  to: { nodeId: 'b', t: 0.875 },
}

const PLACES = 10 // 浮点比较小数位数精度

// 测试用网格吸附选项
const SNAP: Twin2dSnapOptions = {
  ...TWIN_2D_DEFAULT_SNAP,
  grid: 20,
  guides: false,
}

/** 测试文档配置覆盖字段集合。 */
interface Overrides {
  styles?: readonly unknown[]
  nodes?: readonly unknown[]
  edges?: readonly unknown[]
  edgeStyles?: readonly unknown[]
}

/**
 * 构造归一化后的测试 2D 孪生配置。
 * @param over 需要覆盖的配置字段
 */
function doc(over: Overrides = {}): Twin2dConfig {
  return normalizeTwin2dConfig({
    canvas: { width: 800, height: 400 },
    styles: [NODE_STYLE],
    edgeStyles: [EDGE_STYLE],
    nodes: NODES,
    edges: [EDGE],
    ...over,
  })
}

/**
 * 获取配置中的第一条连线并在缺失时抛出错误。
 * @param config 目标 2D 孪生配置
 */
function firstEdge(config: Twin2dConfig): Twin2dEdge {
  const edge = config.edges[0]
  if (edge === undefined) throw new Error('这份文档里没有连线')
  return edge
}

/**
 * 按下标获取折线点并在越界时抛出错误。
 * @param points 折线点序列
 * @param index 目标下标
 */
function pointAt(points: readonly Pt[], index: number): Pt {
  const point = points[index]
  if (point === undefined) throw new Error(`折线上没有第 ${index} 个点`)
  return point
}

/**
 * 挂载连线图层并读取实际渲染出的 SVG 路径字符串。
 * @param config 目标 2D 孪生配置
 */
function renderedPath(config: Twin2dConfig): string {
  const wrapper = mount(Twin2dEdgeLayer, {
    props: {
      edges: config.edges,
      edgeStyles: config.edgeStyles,
      nodes: config.nodes,
      nodeStyles: config.styles,
      width: config.canvas.width,
      height: config.canvas.height,
    },
  })
  const path = wrapper.get('[data-test="edge-stroke"]').attributes('d') ?? ''
  wrapper.unmount()
  return path
}

/** 验证从节点轮廓拾取连线起点的行为与优先级。 */
describe('从设备轮廓起线', () => {
  /** 验证旋转和镜像节点上的椭圆轮廓起线与恢复落点一致。 */
  it('旋转和镜像后的椭圆沿同一射线保存与恢复落点', () => {
    const config = doc({
      styles: [{ ...NODE_STYLE, ports: [], outline: { kind: 'ellipse' } }],
      nodes: [{ ...NODES[0], rotate: 90, flipX: true }],
    })
    const [node] = config.nodes
    const [style] = config.styles
    if (node === undefined || style === undefined)
      throw new Error('缺少验收设备')
    const local = { x: 50 + 25 / Math.sqrt(1.25), y: 30 - 30 / Math.sqrt(1.25) }
    const point = applyNodeTransform(local, node, style.size)
    const start = grabOutline(node, style, point, 2)
    expect(start).toMatchObject({ nodeId: 'a', portId: '', t: 0.188 })
    if (start === null) throw new Error('未命中轮廓')
    const restored = resolveEdgeEnd(start, node, style, point).point
    expect(Math.hypot(restored.x - point.x, restored.y - point.y)).toBeLessThan(
      0.2,
    )
    expect(dropEndpoint(config.nodes, config.styles, point, 2)).toEqual(start)
    const emptyCorner = applyNodeTransform({ x: 100, y: 0 }, node, style.size)
    expect(grabOutline(node, style, emptyCorner, 2)).toBeNull()
  })

  /** 验证命名端口优先于轮廓命中且节点内部返回空值。 */
  it('命名端口覆盖同位置的轮廓起点，设备内部保留拖动', () => {
    const [node] = doc().nodes
    const [style] = doc().styles
    if (node === undefined || style === undefined)
      throw new Error('缺少验收设备')
    expect(grabOutline(node, style, { x: 100, y: 30 }, 5)).toEqual({
      nodeId: 'a',
      portId: 'r',
      t: null,
    })
    expect(grabOutline(node, style, { x: 50, y: 30 }, 5)).toBeNull()
  })
})

/** 验证连线端点与折线解析与渲染层输出结果的一致性。 */
describe('两端解析', () => {
  /** 验证折线首尾点与渲染层路径端点一致。 */
  it('折线两端与渲染件画出来的是同一处落点', () => {
    const config = doc()
    const points = edgePolyline(
      firstEdge(config),
      config.nodes,
      config.styles,
      config.edgeStyles,
    )
    const start = pointAt(points, 0)
    const end = pointAt(points, points.length - 1)

    expect(renderedPath(config)).toBe(
      `M${start.x},${start.y} L${end.x},${end.y}`,
    )
    expect(start).toEqual({ x: 100, y: 30 })
  })

  /** 验证非矩形轮廓上两种端点模式均与渲染层起点一致。 */
  it.each([
    ['钉了周长参数', { nodeId: 'a', t: 0.2 }],
    ['朝向对方中心', { nodeId: 'a' }],
  ])('非矩形外缘上%s的那一端与渲染件同一处落点', (_name, from) => {
    const config = doc({
      styles: [{ ...NODE_STYLE, outline: { kind: 'ellipse' } }],
      nodes: [NODES[0], { ...NODES[1], y: 300 }],
      edges: [{ ...EDGE, from }],
    })
    const points = edgePolyline(
      firstEdge(config),
      config.nodes,
      config.styles,
      config.edgeStyles,
    )
    const [, x = '', y = ''] =
      /^M([-\d.]+),([-\d.]+)/.exec(renderedPath(config)) ?? []

    expect(pointAt(points, 0).x).toBeCloseTo(Number(x), 1)
    expect(pointAt(points, 0).y).toBeCloseTo(Number(y), 1)
  })

  /** 验证旋转节点上的端点跟随节点变换。 */
  it('转过 90° 的节点上，端点跟着位姿走而不是留在原地', () => {
    const config = doc({ nodes: [{ ...NODES[0], rotate: 90 }, NODES[1]] })
    const points = edgePolyline(
      firstEdge(config),
      config.nodes,
      config.styles,
      config.edgeStyles,
    )

    expect(pointAt(points, 0)).toEqual({ x: 50, y: 80 })
    expect(renderedPath(config)).toBe('M50,80 L400,30')
  })

  /** 验证未指定端口和周长参数时默认朝对端中心出线。 */
  it('既没钉周长参数也没钉引脚时朝对方中心出线', () => {
    const config = doc({ edges: [{ ...EDGE, from: { nodeId: 'a' } }] })
    const ends = edgeEnds(firstEdge(config), config.nodes, config.styles)

    expect(ends?.[0]).toEqual({ point: { x: 100, y: 30 }, side: 'right' })
  })

  /** 验证指定端口 ID 时端点落在对应端口位置。 */
  it('钉了引脚的那一端落在引脚上', () => {
    const config = doc({
      edges: [{ ...EDGE, from: { nodeId: 'a', portId: 'r' } }],
    })
    const ends = edgeEnds(firstEdge(config), config.nodes, config.styles)

    expect(ends?.[0].point).toEqual({ x: 100, y: 30 })
  })

  /** 验证端口附带引脚标记时连线从引脚外端起画。 */
  it('端口带引脚符号时，线从引脚外端起画', () => {
    const config = doc({
      edges: [{ ...EDGE, from: { nodeId: 'a', portId: 'pin' } }],
    })
    const ends = edgeEnds(firstEdge(config), config.nodes, config.styles)

    expect(ends?.[0]).toEqual({ point: { x: 112, y: 30 }, side: 'right' })
    expect(renderedPath(config)).toBe('M112,30 L400,30')
  })

  /** 验证节点样式缺失时无法解析端点和折线。 */
  it('节点样式悬空的连线整条挂不上', () => {
    const config = doc({
      nodes: [{ ...NODES[0], styleId: 'gone' }, NODES[1]],
    })
    const edge = firstEdge(config)

    expect(edgeEnds(edge, config.nodes, config.styles)).toBeNull()
    expect(
      edgePolyline(edge, config.nodes, config.styles, config.edgeStyles),
    ).toEqual([])
  })

  /** 验证连线自身路由配置优先于连线样式默认值。 */
  it('连线上钉了走线档就压过样式那一档', () => {
    const config = doc({
      edges: [{ ...EDGE, route: 'orthogonal', to: { nodeId: 'b', t: 0.125 } }],
    })
    const points = edgePolyline(
      firstEdge(config),
      config.nodes,
      config.styles,
      config.edgeStyles,
    )

    expect(points).toEqual([
      { x: 100, y: 30 },
      { x: 108, y: 30 },
      { x: 108, y: -8 },
      { x: 450, y: -8 },
      { x: 450, y: 0 },
    ])
  })

  /** 验证连线与样式均为 auto 时回退到正交走线。 */
  it('两边都跟随缺省时收底到正交，而不是画一条穿过去的直线', () => {
    const config = doc({
      edgeStyles: [{ ...EDGE_STYLE, route: 'auto' }],
      edges: [{ ...EDGE, to: { nodeId: 'b', t: 0.125 } }],
    })
    const points = edgePolyline(
      firstEdge(config),
      config.nodes,
      config.styles,
      config.edgeStyles,
    )

    expect(points.at(-2)).toEqual({ x: 450, y: -8 })
    expect(points.at(-1)).toEqual({ x: 450, y: 0 })
  })

  /** 验证端点指向不存在节点时返回空值。 */
  it('端点指着一个已经没有的节点时整条挂不上', () => {
    const config = doc()
    const edge: Twin2dEdge = {
      ...firstEdge(config),
      from: { nodeId: 'gone', portId: '', t: null },
    }

    expect(edgeEnds(edge, config.nodes, config.styles)).toBeNull()
  })

  /** 验证连线样式缺失时返回空折线。 */
  it('样式悬空的连线交不出折线，也不给一条到原点的斜线', () => {
    const config = doc({ edgeStyles: [{ ...EDGE_STYLE, id: 'other' }] })

    expect(
      edgePolyline(
        firstEdge(config),
        config.nodes,
        config.styles,
        config.edgeStyles,
      ),
    ).toEqual([])
  })
})

/** 验证按弧长投影查找折线最近线段的几何契约。 */
describe('按弧长找最近段', () => {
  const L_SHAPE: readonly Pt[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ]

  /** 验证投影点优先命中垂直距离更近的线段。 */
  it('贴着竖段的点落在竖段上，而不是落在离拐点更近的横段上', () => {
    const hit = projectOnPolyline(L_SHAPE, { x: 99, y: 40 })

    expect(hit).toEqual({
      index: 1,
      point: { x: 100, y: 40 },
      distance: 1,
      at: 0.7,
    })
  })

  /** 验证两段等距时选择序号靠前的线段。 */
  it('两段等距时取先走到的那一段', () => {
    const hit = projectOnPolyline(L_SHAPE, { x: 95, y: 5 })

    expect(hit?.index).toBe(0)
  })

  /** 验证线段范围外的查询点钳制到端点。 */
  it('点落在段外时收到段端上', () => {
    const hit = projectOnPolyline(L_SHAPE, { x: -40, y: -30 })

    expect(hit).toMatchObject({ index: 0, point: { x: 0, y: 0 }, distance: 50 })
  })

  /** 验证零长度折线投影不会产生 NaN。 */
  it('零长折线上不产出 NaN', () => {
    const hit = projectOnPolyline(
      [
        { x: 5, y: 5 },
        { x: 5, y: 5 },
      ],
      { x: 8, y: 9 },
    )

    expect(hit).toEqual({
      index: 0,
      point: { x: 5, y: 5 },
      distance: 5,
      at: 0,
    })
  })

  /** 验证少于两个点的折线返回空投影。 */
  it('不足两个点的折线上找不出段', () => {
    expect(projectOnPolyline([], { x: 0, y: 0 })).toBeNull()
    expect(projectOnPolyline([{ x: 1, y: 2 }], { x: 0, y: 0 })).toBeNull()
  })
})

/** 验证折线拐点插入、删除与移动算子及网格吸附行为。 */
describe('拐点增删', () => {
  const BENT: readonly Pt[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ]
  const WAYPOINTS = [{ x: 100, y: 0 }]

  /** 验证在路径线段插入拐点时落点按网格吸附。 */
  it('插在点中的那一段里，落点先吸网格', () => {
    const next = insertWaypointOnPath(WAYPOINTS, BENT, { x: 99, y: 44 }, SNAP)

    expect(next).toEqual([
      { x: 100, y: 0 },
      { x: 100, y: 40 },
    ])
  })

  /** 验证点击首段时新拐点插入到现有拐点之前。 */
  it('点在头一段上就插到已有拐点前面', () => {
    const next = insertWaypointOnPath(WAYPOINTS, BENT, { x: 44, y: 1 }, SNAP)

    expect(next).toEqual([
      { x: 40, y: 0 },
      { x: 100, y: 0 },
    ])
  })

  /** 验证禁用吸附时保留原始插入坐标。 */
  it('关了吸附就一点不吸', () => {
    const loose: Twin2dSnapOptions = { ...SNAP, enabled: false }
    const next = insertWaypointOnPath(WAYPOINTS, BENT, { x: 99, y: 44 }, loose)

    expect(next[1]).toEqual({ x: 99, y: 44 })
  })

  /** 验证越界插入下标被钳制到合法区间两端。 */
  it('越界的插入位置一律夹进两头', () => {
    expect(insertWaypoint(WAYPOINTS, 99, { x: 20, y: 20 }, SNAP)).toEqual([
      { x: 100, y: 0 },
      { x: 20, y: 20 },
    ])
    expect(insertWaypoint(WAYPOINTS, -5, { x: 20, y: 20 }, SNAP)).toEqual([
      { x: 20, y: 20 },
      { x: 100, y: 0 },
    ])
  })

  /** 验证折线为空时新拐点追加到末尾。 */
  it('折线交不出段时把拐点追加在最后，不静默丢掉这一下', () => {
    expect(insertWaypointOnPath(WAYPOINTS, [], { x: 42, y: 38 }, SNAP)).toEqual(
      [
        { x: 100, y: 0 },
        { x: 40, y: 40 },
      ],
    )
  })

  /** 验证删除指定拐点后其余拐点顺序不变。 */
  it('删中间那一个，其余原样', () => {
    const three = [
      { x: 0, y: 0 },
      { x: 20, y: 20 },
      { x: 40, y: 40 },
    ]

    expect(removeWaypoint(three, 1)).toEqual([
      { x: 0, y: 0 },
      { x: 40, y: 40 },
    ])
  })

  /** 验证删除越界拐点仍返回新数组拷贝。 */
  it('删一个不存在的拐点交出的是拷贝，不是原来那个引用', () => {
    const kept = removeWaypoint(WAYPOINTS, 9)

    expect(kept).toEqual(WAYPOINTS)
    expect(kept).not.toBe(WAYPOINTS)
  })

  /** 验证移动指定拐点仅修改目标点并吸附网格。 */
  it('挪一个拐点只动它自己，落点吸网格', () => {
    const two = [
      { x: 0, y: 0 },
      { x: 40, y: 40 },
    ]

    expect(moveWaypoint(two, 1, { x: 73, y: 68 }, SNAP)).toEqual([
      { x: 0, y: 0 },
      { x: 80, y: 60 },
    ])
  })
})

/** 验证端点拖放吸附端口、周长参数舍入与层级命中规则。 */
describe('端点落到哪', () => {
  /** 验证落点位于引脚吸附范围内时优先绑定引脚。 */
  it('够得着引脚就钉引脚', () => {
    const config = doc()

    // prettier-ignore
    expect(dropEndpoint(config.nodes, config.styles, { x: 96, y: 33 }, 10))
      .toEqual({ nodeId: 'a', portId: 'r', t: null })
  })

  /** 验证未命中引脚时落点吸附到节点周长参数。 */
  it('够不着引脚就钉周长参数', () => {
    const config = doc()

    expect(
      dropEndpoint(config.nodes, config.styles, { x: 50, y: 5 }, 10),
    ).toEqual({ nodeId: 'a', portId: '', t: 0.125 })
  })

  /** 验证生成的周长参数保留三位小数。 */
  it('钉下的周长参数只留三位小数', () => {
    const config = doc()

    const end = dropEndpoint(
      config.nodes,
      config.styles,
      { x: 33.3333, y: 5 },
      10,
    )

    expect(end?.t).toBe(0.083)
  })

  /** 验证落点位于空白区域时返回空值。 */
  it('落在空白处时一端都不给：文档里没有不挂节点的端点', () => {
    const config = doc()

    expect(
      dropEndpoint(config.nodes, config.styles, { x: 250, y: 250 }, 10),
    ).toBeNull()
  })

  /** 验证节点重叠时优先吸附最顶层节点。 */
  it('叠在一起的两个节点里，落在最上面那个上', () => {
    const config = doc({
      nodes: [NODES[0], { ...NODES[0], id: 'over', x: 10, y: 0 }],
    })
    const drop = dropEndpoint(config.nodes, config.styles, { x: 60, y: 5 }, 4)

    expect(drop?.nodeId).toBe('over')
  })

  /** 验证旋转节点的周长参数与反向解析坐标保持一致。 */
  it('转过 90° 的节点上，周长参数与反过来解析出的落点对得上', () => {
    const config = doc({ nodes: [{ ...NODES[0], rotate: 90 }, NODES[1]] })
    const node = config.nodes[0]
    const style = config.styles[0]
    if (node === undefined || style === undefined) throw new Error('节点丢了')
    const drop = dropEndpoint(config.nodes, config.styles, { x: 25, y: 40 }, 10)
    if (drop === null) throw new Error('这一点应当落在节点上')

    const back = resolveEdgeEnd(drop, node, style, { x: 0, y: 0 }).point

    expect(drop.portId).toBe('')
    expect(drop.t ?? 0).toBeCloseTo(0.6, PLACES)
    expect(back.x).toBeCloseTo(20, PLACES)
    expect(back.y).toBeCloseTo(40, PLACES)
  })
})
