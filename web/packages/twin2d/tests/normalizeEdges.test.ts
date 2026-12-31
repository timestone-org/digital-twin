/**
 * @fileoverview 测试 2D 孪生连线端点、拐点、单条连线及连线列表的归一化规则。
 */
import { describe, expect, it } from 'vitest'

import {
  normalizeEdge,
  normalizeEdges,
  normalizeEndpoint,
  normalizeWaypoints,
} from '../src/normalizeEdges'

const NODE_IDS: ReadonlySet<string> = new Set(['n1', 'n2', '7']) // 测试有效节点 id 集合

/**
 * 构造合并默认字段后的原始连线测试对象。
 * @param patch 需覆盖的连线字段
 */
function edgeRaw(patch: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'e1',
    styleId: 'water',
    from: { nodeId: 'n1' },
    to: { nodeId: 'n2' },
    ...patch,
  }
}

/** 验证连线端点的归一化与节点存在性校验。 */
describe('端点归一化', () => {
  /** 验证有效节点端点保留且非对象输入返回 null。 */
  it('指到已有节点才留下，端点本身不是对象就没有身份', () => {
    expect(normalizeEndpoint({ nodeId: 'n1' }, NODE_IDS)).toEqual({
      nodeId: 'n1',
      portId: '',
      t: null,
    })
    expect(normalizeEndpoint(null, NODE_IDS)).toBeNull()
    expect(normalizeEndpoint('n1', NODE_IDS)).toBeNull()
  })

  /** 验证缺失或未知节点 id 的端点返回 null。 */
  it('节点 id 缺失或指不到已有节点一律没有归宿', () => {
    expect(normalizeEndpoint({ nodeId: '  ' }, NODE_IDS)).toBeNull()
    expect(normalizeEndpoint({}, NODE_IDS)).toBeNull()
    expect(normalizeEndpoint({ nodeId: 'ghost' }, NODE_IDS)).toBeNull()
  })

  /** 验证数字节点 id 转换为字符串匹配集合。 */
  it('数字 id 走 String() 收，与节点集合对得上', () => {
    expect(normalizeEndpoint({ nodeId: 7 }, NODE_IDS)?.nodeId).toBe('7')
  })

  /** 验证空白 portId 归一化为空字符串。 */
  it('portId 留空表示由几何自动选边，不是丢弃理由', () => {
    const endpoint = normalizeEndpoint({ nodeId: 'n1', portId: '  ' }, NODE_IDS)
    expect(endpoint?.portId).toBe('')
  })

  /** 验证 portId 去除首尾空白。 */
  it('portId 取 trim 后的值', () => {
    const endpoint = normalizeEndpoint(
      { nodeId: 'n1', portId: ' p1 ' },
      NODE_IDS,
    )
    expect(endpoint?.portId).toBe('p1')
  })

  /** 验证沿边参数 t 被钳制在合法范围且非法值为 null。 */
  it('沿边参数夹到 [0,1]，取不到数就是「没有钉周长参数」', () => {
    expect(normalizeEndpoint({ nodeId: 'n1', t: 0.25 }, NODE_IDS)?.t).toBe(0.25)
    expect(normalizeEndpoint({ nodeId: 'n1', t: -3 }, NODE_IDS)?.t).toBe(0)
    expect(normalizeEndpoint({ nodeId: 'n1', t: 9 }, NODE_IDS)?.t).toBe(1)
    expect(
      normalizeEndpoint({ nodeId: 'n1', t: Number.NaN }, NODE_IDS)?.t,
    ).toBeNull()
    expect(normalizeEndpoint({ nodeId: 'n1' }, NODE_IDS)?.t).toBeNull()
  })
})

/** 验证连线拐点数组的归一化规则。 */
describe('拐点归一化', () => {
  /** 验证非数组输入返回空拐点列表。 */
  it('非数组进来是空拐点，不是异常', () => {
    expect(normalizeWaypoints(undefined)).toEqual([])
    expect(normalizeWaypoints({ x: 1, y: 2 })).toEqual([])
  })

  /** 验证逐项过滤无效拐点并保留有效拐点。 */
  it('脏点逐个丢，其余照留（丢一个拐点线还在两端之间）', () => {
    const points = normalizeWaypoints([
      { x: 10, y: 20 },
      null,
      'nope',
      { x: Number.POSITIVE_INFINITY, y: 1 },
      { x: 1, y: Number.NaN },
      { y: 5 },
      { x: 30, y: 40 },
    ])
    expect(points).toEqual([
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ])
  })

  /** 验证数字字符串坐标被转换为数值。 */
  it('数字串按设计像素收', () => {
    expect(normalizeWaypoints([{ x: '12', y: '-3.5' }])).toEqual([
      { x: 12, y: -3.5 },
    ])
  })
})

/** 验证单条连线对象的归一化与缺省值补全。 */
describe('单条连线归一化', () => {
  /** 验证最小合法输入补全全部默认字段。 */
  it('补全全部键，走线缺省跟随样式、标签落在中点', () => {
    expect(normalizeEdge(edgeRaw({}), NODE_IDS)).toEqual({
      id: 'e1',
      styleId: 'water',
      from: { nodeId: 'n1', portId: '', t: null },
      to: { nodeId: 'n2', portId: '', t: null },
      route: 'auto',
      waypoints: [],
      accent: '',
      label: '',
      labelAt: 0.5,
    })
  })

  /** 验证非对象或缺少 id 的连线返回 null。 */
  it('连线本身不是对象、或 id 缺失，整条丢弃', () => {
    expect(normalizeEdge(42, NODE_IDS)).toBeNull()
    expect(normalizeEdge(edgeRaw({ id: '   ' }), NODE_IDS)).toBeNull()
  })

  /** 验证任一端点悬空时整条连线返回 null。 */
  it('任一端指向不存在的节点 → 整条丢弃，而不是画一条到 (0,0) 的线', () => {
    expect(
      normalizeEdge(edgeRaw({ from: { nodeId: 'ghost' } }), NODE_IDS),
    ).toBeNull()
    expect(
      normalizeEdge(edgeRaw({ to: { nodeId: 'ghost' } }), NODE_IDS),
    ).toBeNull()
    expect(normalizeEdge(edgeRaw({ to: null }), NODE_IDS)).toBeNull()
  })

  /** 验证非法走线值回退为 auto。 */
  it('走线四档加 auto 之外的取值回 auto（跟随样式，不就地钉死一档）', () => {
    expect(normalizeEdge(edgeRaw({ route: 'bezier' }), NODE_IDS)?.route).toBe(
      'bezier',
    )
    expect(normalizeEdge(edgeRaw({ route: 'step' }), NODE_IDS)?.route).toBe(
      'step',
    )
    expect(normalizeEdge(edgeRaw({ route: 'zigzag' }), NODE_IDS)?.route).toBe(
      'auto',
    )
    expect(normalizeEdge(edgeRaw({ route: 3 }), NODE_IDS)?.route).toBe('auto')
  })

  /** 验证空样式 id 被保留为空字符串。 */
  it('样式 id 允许为空，由渲染层落回预置库', () => {
    expect(normalizeEdge(edgeRaw({ styleId: null }), NODE_IDS)?.styleId).toBe(
      '',
    )
  })

  /** 验证标签位置比例被钳制在合法区间内。 */
  it('标签沿弧长的位置夹到 [0,1]', () => {
    expect(normalizeEdge(edgeRaw({ labelAt: 0 }), NODE_IDS)?.labelAt).toBe(0)
    expect(normalizeEdge(edgeRaw({ labelAt: 4 }), NODE_IDS)?.labelAt).toBe(1)
    expect(normalizeEdge(edgeRaw({ labelAt: -1 }), NODE_IDS)?.labelAt).toBe(0)
    expect(normalizeEdge(edgeRaw({ labelAt: 'x' }), NODE_IDS)?.labelAt).toBe(
      0.5,
    )
  })

  /** 验证强调色与标签执行去空白处理且非字符串置空。 */
  it('强调色与标签取 trim 后的值，空串表示跟随样式', () => {
    const edge = normalizeEdge(
      edgeRaw({ accent: ' #f00 ', label: ' L1 ' }),
      NODE_IDS,
    )
    expect(edge?.accent).toBe('#f00')
    expect(edge?.label).toBe('L1')
    expect(normalizeEdge(edgeRaw({ accent: 5 }), NODE_IDS)?.accent).toBe('')
  })

  /** 验证过滤无效拐点后仍保留所属连线。 */
  it('脏拐点被逐个丢掉，连线照留', () => {
    const edge = normalizeEdge(
      edgeRaw({ waypoints: [{ x: 1, y: 2 }, {}, { x: 3, y: 4 }] }),
      NODE_IDS,
    )
    expect(edge?.waypoints).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ])
  })
})

/** 验证整份连线列表的过滤、去重与保序规则。 */
describe('整份连线列表', () => {
  /** 验证非数组输入返回空列表。 */
  it('非数组是空列表', () => {
    expect(normalizeEdges(null, NODE_IDS)).toEqual([])
  })

  /** 验证丢弃无效与悬空连线并保持原有顺序。 */
  it('丢弃脏条目与悬空连线，其余保持文档序', () => {
    const edges = normalizeEdges(
      [
        edgeRaw({ id: 'e1' }),
        'nope',
        edgeRaw({ id: 'e2', from: { nodeId: 'ghost' } }),
        edgeRaw({ id: 'e3' }),
      ],
      NODE_IDS,
    )
    expect(edges.map((edge) => edge.id)).toEqual(['e1', 'e3'])
  })

  /** 验证重复 id 连线仅保留首次出现项。 */
  it('同 id 只留最先出现的一条', () => {
    const edges = normalizeEdges(
      [edgeRaw({ id: 'e1', label: '先' }), edgeRaw({ id: 'e1', label: '后' })],
      NODE_IDS,
    )
    expect(edges).toHaveLength(1)
    expect(edges[0]?.label).toBe('先')
  })

  /** 验证节点集合为空时返回空连线列表。 */
  it('节点集合为空时一条都留不下', () => {
    expect(normalizeEdges([edgeRaw({})], new Set<string>())).toEqual([])
  })
})
