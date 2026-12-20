/**
 * @fileoverview 验证节点新增、改值、复制、删除、层序、对齐与分布操作的纯函数契约。
 */
import { normalizeNodeStyles, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  addNode,
  alignDeltas,
  alignNodes,
  distributeDeltas,
  distributeNodes,
  duplicateNodes,
  freshTwin2dId,
  newTwin2dId,
  orderList,
  orderNodes,
  removeNodes,
  updateNode,
} from '@/pages/Twin2dEditor/scripts/nodeOps'

// 对齐测试使用的节点样式映射
const STYLES: ReadonlyMap<string, Twin2dNodeStyle> = new Map(
  normalizeNodeStyles([{ id: 'sty', size: { w: 40, h: 20 } }]).map((style) => [
    style.id,
    style,
  ]),
)

/**
 * 创建按调用顺序递增发号的 ID 生成器。
 * @param prefix ID 前缀
 */
function idSeries(prefix: string): () => string {
  let seq = 0
  return () => {
    seq += 1
    return `${prefix}${seq}`
  }
}

/** 构造包含样式、节点和连线的测试画布配置。 */
function configOf(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [{ id: 'sty', size: { w: 40, h: 20 } }],
    nodes: [
      { id: 'a', styleId: 'sty', x: 0, y: 0 },
      { id: 'b', styleId: 'sty', x: 100, y: 50 },
      { id: 'c', styleId: 'sty', x: 300, y: 200 },
    ],
    edges: [
      {
        id: 'e1',
        styleId: 'wire',
        from: { nodeId: 'a' },
        to: { nodeId: 'b' },
      },
      {
        id: 'e2',
        styleId: 'wire',
        from: { nodeId: 'b' },
        to: { nodeId: 'c' },
      },
    ],
  })
}

/**
 * 提取配置中所有节点的 ID 列表。
 * @param config 画布配置
 */
function idsOf(config: Twin2dConfig): string[] {
  return config.nodes.map((node) => node.id)
}

/** 验证节点 ID 生成与去重行为。 */
describe('id 工厂', () => {
  /** 验证生成的随机 ID 包含前缀且长度固定。 */
  it('随机 id 带前缀且长度稳定', () => {
    const id = newTwin2dId('node')

    expect(id.startsWith('node-')).toBe(true)
    expect(id).toHaveLength('node-'.length + 6)
  })

  /** 验证生成 ID 时会跳过已被占用的值。 */
  it('避开已占用的 id', () => {
    const taken = new Set(['x-1', 'x-2'])

    expect(freshTwin2dId('x', taken, idSeries('x-'))).toBe('x-3')
  })

  /** 验证自定义工厂持续返回重名值时会回退到序号生成。 */
  it('工厂只会给重名时改走序号', () => {
    const taken = new Set(['x-0', 'x-1'])

    expect(freshTwin2dId('x', taken, () => 'x-0')).toBe('x-2')
  })
})

/** 验证新增节点操作。 */
describe('新增', () => {
  /** 验证新节点追加在末尾并返回其 ID。 */
  it('追加在末尾并交出新 id', () => {
    const next = addNode(configOf(), { styleId: 'sty', x: 8, y: 9 }, () => 'n9')

    expect(next.id).toBe('n9')
    expect(idsOf(next.config)).toEqual(['a', 'b', 'c', 'n9'])
    expect(next.config.nodes.at(-1)?.x).toBe(8)
  })

  /** 验证缺失字段由归一化补全默认属性。 */
  it('缺省交给归一化补，不在这里抄一份', () => {
    const next = addNode(configOf(), { styleId: 'sty' }, () => 'n9')

    expect(next.config.nodes.at(-1)?.labelPos).toBe('bottom')
    expect(next.config.nodes.at(-1)?.rotate).toBe(0)
  })

  /** 验证新增结果再次归一化保持幂等。 */
  it('改完再归一化不变形', () => {
    const next = addNode(configOf(), { styleId: 'sty' }, () => 'n9').config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证更新节点属性操作。 */
describe('改值', () => {
  /** 验证仅替换目标节点引用并保留其余节点引用。 */
  it('只换被点名的那一个，没动的那些连引用都不换', () => {
    const config = configOf()

    const next = updateNode(config, 'b', { label: '泵房', x: 120 })

    expect(next.nodes[1]?.label).toBe('泵房')
    expect(next.nodes[1]?.x).toBe(120)
    expect(next.nodes[0]).toBe(config.nodes[0])
  })

  /** 验证目标节点不存在时返回原配置引用。 */
  it('节点不在就原样返回入参那个引用', () => {
    const config = configOf()

    expect(updateNode(config, 'nope', { label: 'x' })).toBe(config)
  })

  /** 验证改值保留用户输入中的尾随空格。 */
  it('改值不过归一化，用户敲的空格留得住', () => {
    const next = updateNode(configOf(), 'a', { label: '一号 ' })

    expect(next.nodes[0]?.label).toBe('一号 ')
  })

  /** 验证合法改值结果再次归一化保持幂等。 */
  it('取值干净时改完再归一化不变形', () => {
    const next = updateNode(configOf(), 'a', { label: '一号' })

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证复制节点操作。 */
describe('复制', () => {
  /** 验证副本插入原节点之后并应用位移偏移。 */
  it('每份副本插在原件后面并带上位移', () => {
    const next = duplicateNodes(
      configOf(),
      ['a', 'c'],
      { x: 10, y: 20 },
      idSeries('copy'),
    )

    expect(next.ids).toEqual(['copy1', 'copy2'])
    expect(idsOf(next.config)).toEqual(['a', 'copy1', 'b', 'c', 'copy2'])
    expect(next.config.nodes[1]?.x).toBe(10)
    expect(next.config.nodes[1]?.y).toBe(20)
  })

  /** 验证复制节点时不复制关联连线。 */
  it('挂在原节点上的连线不跟着复制', () => {
    const next = duplicateNodes(configOf(), ['a'], { x: 0, y: 0 })

    expect(next.config.edges).toHaveLength(2)
  })

  /** 验证未命中任何节点时返回原配置引用。 */
  it('一个都没点中时原样返回入参那个引用', () => {
    const config = configOf()

    expect(duplicateNodes(config, ['nope'], { x: 1, y: 1 }).config).toBe(config)
  })

  /** 验证复制结果再次归一化保持幂等。 */
  it('改完再归一化不变形', () => {
    const next = duplicateNodes(configOf(), ['b'], { x: 4, y: 4 }).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证删除节点操作。 */
describe('删除', () => {
  /** 验证删除节点时同时报告被级联删除的连线。 */
  it('删节点把跟着没的连线一起报出来', () => {
    const next = removeNodes(configOf(), ['b'])

    expect(idsOf(next.config)).toEqual(['a', 'c'])
    expect(next.removed.nodes).toEqual(['b'])
    expect(next.removed.edges).toEqual(['e1', 'e2'])
    expect(next.removed.marks).toEqual([])
  })

  /** 验证未命中任何节点时返回原配置引用。 */
  it('一个都没点中时原样返回入参那个引用', () => {
    const config = configOf()
    const next = removeNodes(config, ['nope'])

    expect(next.config).toBe(config)
    expect(next.removed.nodes).toEqual([])
  })

  /** 验证删除结果再次归一化保持幂等。 */
  it('改完再归一化不变形', () => {
    const next = removeNodes(configOf(), ['c']).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证节点层序调整操作。 */
describe('层序', () => {
  /** 验证置顶将选中节点移至末尾并维持相对顺序。 */
  it('置顶把一批挪到末尾并保持批内次序', () => {
    expect(idsOf(orderNodes(configOf(), ['a', 'b'], 'front'))).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  /** 验证置底将选中节点移至列表开头。 */
  it('置底把一批挪到表头', () => {
    expect(idsOf(orderNodes(configOf(), ['c'], 'back'))).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  /** 验证上移一层仅与后一项交换位置。 */
  it('上移一层只与相邻的那个对调', () => {
    expect(idsOf(orderNodes(configOf(), ['a'], 'forward'))).toEqual([
      'b',
      'a',
      'c',
    ])
  })

  /** 验证下移一层仅与前一项交换位置。 */
  it('下移一层只与相邻的那个对调', () => {
    expect(idsOf(orderNodes(configOf(), ['c'], 'backward'))).toEqual([
      'a',
      'c',
      'b',
    ])
  })

  /** 验证已在边界继续移动时返回原配置引用。 */
  it('已经到顶再上移就原样返回入参那个引用', () => {
    const config = configOf()

    expect(orderNodes(config, ['c'], 'forward')).toBe(config)
    expect(orderNodes(config, ['a'], 'backward')).toBe(config)
  })

  /** 验证批量上移时保持选中项之间的相对顺序。 */
  it('整批上移时批内次序不变', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

    expect(orderList(list, ['a', 'b'], 'forward').map((it) => it.id)).toEqual([
      'c',
      'a',
      'b',
    ])
  })
})

/** 验证节点对齐操作。 */
describe('对齐', () => {
  /** 验证六种对齐方向相对于外接框计算位移。 */
  it('六档各自对到这一批自己的外接盒上', () => {
    const boxes = [
      { x: 0, y: 0, w: 40, h: 20 },
      { x: 100, y: 60, w: 20, h: 40 },
    ]

    expect(alignDeltas(boxes, 'left')).toEqual([
      { x: 0, y: 0 },
      { x: -100, y: 0 },
    ])
    expect(alignDeltas(boxes, 'right')).toEqual([
      { x: 80, y: 0 },
      { x: 0, y: 0 },
    ])
    expect(alignDeltas(boxes, 'hcenter')).toEqual([
      { x: 40, y: 0 },
      { x: -50, y: 0 },
    ])
    expect(alignDeltas(boxes, 'top')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: -60 },
    ])
    expect(alignDeltas(boxes, 'bottom')).toEqual([
      { x: 0, y: 80 },
      { x: 0, y: 0 },
    ])
    expect(alignDeltas(boxes, 'vcenter')).toEqual([
      { x: 0, y: 40 },
      { x: 0, y: -30 },
    ])
  })

  /** 验证空输入返回空位移数组。 */
  it('一个盒都没有时一条位移都不出', () => {
    expect(alignDeltas([], 'left')).toEqual([])
  })

  /** 验证仅对齐选中节点并保持其余节点不变。 */
  it('节点按左边对齐，没点中的不动', () => {
    const next = alignNodes(configOf(), ['a', 'b'], STYLES, 'left')

    expect(next.nodes.map((node) => node.x)).toEqual([0, 0, 300])
  })

  /** 验证缺少样式定义的节点不参与对齐计算。 */
  it('样式寻不到的节点不参与对齐', () => {
    const config = updateNode(configOf(), 'b', { styleId: 'gone' })
    const next = alignNodes(config, ['a', 'b'], STYLES, 'left')

    expect(next).toBe(config)
  })

  /** 验证无需位移时返回原配置引用。 */
  it('一步都不用挪时原样返回入参那个引用', () => {
    const config = configOf()

    expect(alignNodes(config, ['a'], STYLES, 'left')).toBe(config)
  })
})

/** 验证节点等距分布操作。 */
describe('分布', () => {
  /** 验证两端节点固定且中间节点等距排布。 */
  it('两端不动，中间的按缝一样宽摆', () => {
    const boxes = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 20, y: 0, w: 10, h: 10 },
      { x: 100, y: 0, w: 10, h: 10 },
    ]

    expect(distributeDeltas(boxes, 'x')).toEqual([
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 0, y: 0 },
    ])
  })

  /** 验证分布结果与输入节点顺序无关。 */
  it('按位置排序后再分，输入序不影响结果', () => {
    const boxes = [
      { x: 100, y: 0, w: 10, h: 10 },
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 20, y: 0, w: 10, h: 10 },
    ]

    expect(distributeDeltas(boxes, 'x')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ])
  })

  /** 验证节点少于三个时所有位移均为零。 */
  it('少于三只时一步都不挪', () => {
    const boxes = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 90, y: 0, w: 10, h: 10 },
    ]

    expect(distributeDeltas(boxes, 'x')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ])
    expect(distributeDeltas([], 'y')).toEqual([])
  })

  /** 验证沿纵轴执行等距分布。 */
  it('节点沿纵轴分布', () => {
    const config = normalizeTwin2dConfig({
      styles: [{ id: 'sty', size: { w: 40, h: 20 } }],
      nodes: [
        { id: 'a', styleId: 'sty', x: 0, y: 0 },
        { id: 'b', styleId: 'sty', x: 0, y: 10 },
        { id: 'c', styleId: 'sty', x: 0, y: 100 },
      ],
    })

    const next = distributeNodes(config, ['a', 'b', 'c'], STYLES, 'y')

    expect(next.nodes.map((node) => node.y)).toEqual([0, 50, 100])
  })
})
