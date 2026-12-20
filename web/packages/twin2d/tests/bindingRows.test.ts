/**
 * @fileoverview 测试 2D 孪生有效槽位筛选与绑定行清单、标签、计数生成。
 */
import { describe, expect, it } from 'vitest'

import {
  effectiveSlotsOf,
  twin2dBindingRows,
  twin2dRowCounts,
  twin2dRowLabels,
  twin2dRowsOfEntity,
} from '../src/bindingRows'
import { normalizeTwin2dConfig } from '../src/normalize'
import { TWIN_2D_BUILTIN_NODE_STYLE_MAP } from '../src/presets/nodes'
import type { Twin2dConfig } from '../src/types'

// 双实时槽测试基准定义
const TWO_SLOTS = [
  { key: 'a', label: '甲' },
  { key: 'b', label: '乙' },
]

/**
 * 构造包含单个样式与单个节点的归一化配置。
 * @param style 样式覆盖字段
 * @param node 节点覆盖字段
 */
function docOf(
  style: Record<string, unknown>,
  node: Record<string, unknown> = {},
): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [{ id: 'st', slots: TWO_SLOTS, ...style }],
    nodes: [{ id: 'n1', styleId: 'st', label: '锅炉房', ...node }],
  })
}

/**
 * 提取指定节点的有效槽位键列表。
 * @param config 归一化后的 2D 配置
 * @param nodeId 目标节点 id
 */
function slotKeys(config: Twin2dConfig, nodeId = 'n1'): string[] {
  return effectiveSlotsOf(config, nodeId).map((slot) => slot.key)
}

/**
 * 提取指定槽位类别的全部绑定字段键。
 * @param config 归一化后的 2D 配置
 * @param slotKey 槽位类别键
 */
function fieldKeysOf(config: Twin2dConfig, slotKey: string): string[] {
  return twin2dBindingRows(config)
    .filter((row) => row.slotKey === slotKey)
    .map((row) => row.fieldKey)
}

/**
 * 提取指定槽位类别的全部关联实体 id。
 * @param config 归一化后的 2D 配置
 * @param slotKey 槽位类别键
 */
function entityIdsOf(config: Twin2dConfig, slotKey: string): string[] {
  return twin2dBindingRows(config)
    .filter((row) => row.slotKey === slotKey)
    .map((row) => row.entityId)
}

// 双节点单连线测试基准配置
const TWO_NODE_DOC = normalizeTwin2dConfig({
  styles: [
    {
      id: 'boiler',
      slots: [
        { key: 'out_c', label: '出水温度' },
        { key: 'in_c', label: '回水温度' },
      ],
      prims: [
        { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'out_c' } },
        { id: 't2', kind: 'txt', src: { kind: 'slot', slot: 'in_c' } },
      ],
    },
    {
      id: 'station',
      slots: [{ key: 'kpa', label: '压力' }],
      prims: [{ id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'kpa' } }],
    },
  ],
  nodes: [
    { id: 'n1', styleId: 'boiler', label: '锅炉房' },
    { id: 'n2', styleId: 'station', label: '换热站' },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } }],
})

/** 验证有效槽位对静态引用位置的完整收集。 */
describe('有效槽位：静态可达的七处引用', () => {
  /** 验证文本图元及其嵌套子树中的槽位引用会被计入。 */
  it('`txt` 图元的槽来源算一处，藏在 box 子树里也算', () => {
    const config = docOf({
      prims: [
        {
          id: 'root',
          kind: 'box',
          children: [
            { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'b' } },
          ],
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证图元显示条件中的槽位引用会被计入。 */
  it('图元 `when` 条件里的槽算一处', () => {
    const config = docOf({
      prims: [
        {
          id: 'v1',
          kind: 'vec',
          when: { kind: 'slot', slot: 'b', op: 'gt', value: 40 },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证变体条件中嵌套的槽位引用会被计入。 */
  it('变体条件里的槽算一处，裹在 `not` 里的 `has` 也要扫进去', () => {
    const config = docOf({
      prims: [{ id: 'v1', kind: 'vec' }],
      variants: [
        {
          id: 'lonely',
          when: {
            kind: 'not',
            of: { kind: 'has', slots: ['b'], mode: 'all' },
          },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证变体补丁引入的槽位来源会被计入。 */
  it('变体补丁把文本换成槽来源，那个槽算一处', () => {
    const config = docOf({
      prims: [{ id: 't1', kind: 'txt', src: { kind: 'lit', text: '—' } }],
      variants: [
        {
          id: 'alarm',
          when: { kind: 'status', in: ['alarm'] },
          patch: { t1: { src: { kind: 'slot', slot: 'b' } } },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证派生槽表达式引用的槽位会被计入。 */
  it('派生槽算式里引到的槽算一处', () => {
    const config = docOf({
      slots: [
        ...TWO_SLOTS,
        {
          key: 'r',
          label: '读数行',
          kind: 'derived',
          expr: { kind: 'slot', slot: 'b' },
        },
      ],
      prims: [],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证节点追加图元中的槽位引用会被计入。 */
  it('节点级 `layers` 追加图元里的引用算一处', () => {
    const config = docOf(
      { prims: [] },
      { layers: [{ id: 'l1', kind: 'txt', src: { kind: 'slot', slot: 'b' } }] },
    )

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证节点补丁条件中的槽位引用会被计入。 */
  it('节点级 `patch` 补出来的显示条件里的槽算一处', () => {
    const config = docOf(
      { prims: [{ id: 't1', kind: 'txt', src: { kind: 'lit', text: '—' } }] },
      { patch: { t1: { when: { kind: 'has', slots: ['b'], mode: 'any' } } } },
    )

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证改为字面量的补丁不产生新槽引用且不影响原图元引用。 */
  it('补丁把来源换成字面量的那一条不引槽，原图元引的照旧算数', () => {
    const config = docOf({
      prims: [{ id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'b' } }],
      variants: [
        {
          id: 'quiet',
          when: { kind: 'state', state: 'hover' },
          patch: { t1: { src: { kind: 'lit', text: '—' } } },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })
})

/** 验证运行期状态不影响有效槽位筛选。 */
describe('有效槽位：运行期状态一律不参与筛选', () => {
  /** 验证隐藏图元引用的槽位仍计入有效槽位。 */
  it('`hidden` 的图元引到的槽照样成行', () => {
    const config = docOf({
      prims: [
        {
          id: 't1',
          kind: 'txt',
          hidden: true,
          src: { kind: 'slot', slot: 'b' },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证当前未满足显示条件的图元槽位仍计入有效槽位。 */
  it('`when` 当前不满足的图元引到的槽照样成行', () => {
    const config = docOf({
      prims: [
        {
          id: 't1',
          kind: 'txt',
          when: { kind: 'state', state: 'hover' },
          src: { kind: 'slot', slot: 'b' },
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })

  /** 验证未命中变体引用的槽位仍计入有效槽位。 */
  it('当前没命中的变体里引到的槽照样成行', () => {
    const config = docOf({
      prims: [{ id: 't1', kind: 'txt', src: { kind: 'lit', text: '—' } }],
      variants: [
        {
          id: 'never',
          when: { kind: 'slot', slot: 'b', op: 'gt', value: 999 },
          patch: {},
        },
      ],
    })

    expect(slotKeys(config)).toEqual(['b'])
  })
})

/** 验证有效槽位的取舍规则与排序顺序。 */
describe('有效槽位的取舍与顺序', () => {
  /** 验证派生槽本身不成行而其引用的实时槽成行。 */
  it('派生槽自己不成行，它算式里引到的槽成行', () => {
    const config = docOf({
      slots: [
        { key: 'a', label: '甲' },
        {
          key: 'r',
          label: '读数行',
          kind: 'derived',
          expr: {
            kind: 'join',
            of: [
              { kind: 'slot', slot: 'a' },
              { kind: 'lit', value: '℃' },
            ],
            sep: ' ',
          },
        },
      ],
      prims: [{ id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'r' } }],
    })

    expect(slotKeys(config)).toEqual(['a'])
  })

  /** 验证样式槽优先于节点追加槽且同键去重。 */
  it('样式槽在前、节点追加槽在后，同键只留最先一条', () => {
    const config = docOf(
      {
        slots: [{ key: 'a', label: '甲' }],
        prims: [{ id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'a' } }],
      },
      {
        slots: [
          { key: 'z', label: '追加' },
          { key: 'a', label: '同键的后来者' },
        ],
        layers: [{ id: 'l1', kind: 'txt', src: { kind: 'slot', slot: 'z' } }],
      },
    )

    expect(
      effectiveSlotsOf(config, 'n1').map((slot) => [slot.key, slot.label]),
    ).toEqual([
      ['a', '甲'],
      ['z', '追加'],
    ])
  })

  /** 验证未被静态引用的槽位不成行。 */
  it('一处引用都没有的槽位不成行', () => {
    expect(slotKeys(docOf({ prims: [] }))).toEqual([])
  })

  /** 验证查询不存在节点时返回空列表。 */
  it('取不到这个节点时给空表', () => {
    expect(effectiveSlotsOf(TWO_NODE_DOC, 'no-such-node')).toEqual([])
  })
})

/** 验证三类绑定行的生成顺序与字段结构。 */
describe('三个槽的行', () => {
  /** 验证三类绑定行按文档顺序展开。 */
  it('三个槽各按自己的文档序摊开', () => {
    expect(twin2dBindingRows(TWO_NODE_DOC).map((row) => row.fieldKey)).toEqual([
      'nodeValues[0].value',
      'nodeValues[1].value',
      'nodeValues[2].value',
      'nodeStatus[0].status',
      'nodeStatus[1].status',
      'edgeValues[0].active',
    ])
  })

  /** 验证节点读数行携带对应的实体 id 与槽位键。 */
  it('节点读数是「节点 × 有效槽位」扁平，每一行都带着它喂的那个槽位键', () => {
    const rows = twin2dBindingRows(TWO_NODE_DOC).filter(
      (row) => row.slotKey === 'nodeValues',
    )

    expect(rows.map((row) => [row.entityId, row.entitySlot])).toEqual([
      ['n1', 'out_c'],
      ['n1', 'in_c'],
      ['n2', 'kpa'],
    ])
  })

  /** 验证节点读数行的槽位顺序与有效槽位列表一致。 */
  it('行的槽位序列与 effectiveSlotsOf 逐个相同', () => {
    const rows = twin2dBindingRows(TWO_NODE_DOC).filter(
      (row) => row.slotKey === 'nodeValues' && row.entityId === 'n1',
    )

    expect(rows.map((row) => row.entitySlot)).toEqual(
      effectiveSlotsOf(TWO_NODE_DOC, 'n1').map((slot) => slot.key),
    )
  })

  /** 验证节点状态与连线各自按实体占一行。 */
  it('状态一个节点一行，连线一条一行', () => {
    expect(entityIdsOf(TWO_NODE_DOC, 'nodeStatus')).toEqual(['n1', 'n2'])
    expect(entityIdsOf(TWO_NODE_DOC, 'edgeValues')).toEqual(['e1'])
  })

  /** 验证连线行挂在 active 子槽上。 */
  it('连线的行挂在第一个子槽 active 上，不按三个子槽翻成三行', () => {
    expect(fieldKeysOf(TWO_NODE_DOC, 'edgeValues')).toEqual([
      'edgeValues[0].active',
    ])
  })

  /** 验证非读数行的槽位键为空字符串。 */
  it('只有节点读数行带槽位键，状态行与连线行给空串', () => {
    const rows = twin2dBindingRows(TWO_NODE_DOC).filter(
      (row) => row.slotKey !== 'nodeValues',
    )

    expect(rows.map((row) => row.entitySlot)).toEqual(['', '', ''])
  })
})

/** 验证绑定行显示标签的生成规则。 */
describe('行标签', () => {
  /** 验证节点读数行与状态行的标签格式。 */
  it('节点读数的行名是「节点名 · 槽位名」，状态行只有节点名', () => {
    const labels = twin2dRowLabels(TWO_NODE_DOC)

    expect(labels['nodeValues[0].value']).toEqual({
      title: '锅炉房 · 出水温度',
      id: 'n1',
    })
    expect(labels['nodeStatus[0].status']).toEqual({
      title: '锅炉房',
      id: 'n1',
    })
  })

  /** 验证连线行标签展示两端节点名称。 */
  it('连线的行名是两端的节点名', () => {
    expect(twin2dRowLabels(TWO_NODE_DOC)['edgeValues[0].active']).toEqual({
      title: '锅炉房 → 换热站',
      id: 'e1',
    })
  })

  /** 验证未命名节点和槽位回退到各自标识。 */
  it('没起名的节点与没起名的槽位各自退回它的 id 与键', () => {
    const config = docOf(
      {
        slots: [{ key: 'b' }],
        prims: [{ id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'b' } }],
      },
      { label: '' },
    )

    expect(twin2dRowLabels(config)['nodeValues[0].value']).toEqual({
      title: 'n1 · b',
      id: 'n1',
    })
  })

  /** 验证连线端点节点缺失时回退显示节点 id。 */
  it('一端的节点已经不在册时退回它的 id，不留半段空名字', () => {
    const draft: Twin2dConfig = {
      ...TWO_NODE_DOC,
      nodes: TWO_NODE_DOC.nodes.filter((node) => node.id !== 'n2'),
    }

    expect(twin2dRowLabels(draft)['edgeValues[0].active']).toEqual({
      title: '锅炉房 → n2',
      id: 'e1',
    })
  })
})

/** 验证各槽位绑定行计数的返回值。 */
describe('每个槽应有几行', () => {
  const EMPTY = normalizeTwin2dConfig({})

  /** 验证无节点时节点读数行计数显式为 0。 */
  it('一个节点都没有时 nodeValues 是 0 而不是缺席', () => {
    expect(twin2dRowCounts(EMPTY).nodeValues).toBe(0)
  })

  /** 验证无节点时节点状态行计数显式为 0。 */
  it('一个节点都没有时 nodeStatus 是 0 而不是缺席', () => {
    expect(twin2dRowCounts(EMPTY).nodeStatus).toBe(0)
  })

  /** 验证无连线时连线行计数显式为 0。 */
  it('一条连线都没有时 edgeValues 是 0 而不是缺席', () => {
    expect(twin2dRowCounts(EMPTY).edgeValues).toBe(0)
  })

  /** 验证有实体时各槽位行计数准确汇总。 */
  it('按实体数给：节点读数按有效槽位总数，其余两个槽按实体数', () => {
    expect(twin2dRowCounts(TWO_NODE_DOC)).toEqual({
      nodeValues: 3,
      nodeStatus: 2,
      edgeValues: 1,
    })
  })
})

/** 验证实体增删后绑定行号的变化。 */
describe('实体增删之后的行号', () => {
  /**
   * 构造每个节点带单一有效槽位的测试配置。
   * @param ids 节点 id 列表
   */
  function docOfNodes(ids: readonly string[]): Twin2dConfig {
    return normalizeTwin2dConfig({
      styles: [
        {
          id: 'st',
          slots: [{ key: 'kpa', label: '压力' }],
          prims: [
            { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'kpa' } },
          ],
        },
      ],
      nodes: ids.map((id) => ({ id, styleId: 'st', label: id })),
    })
  }

  /** 验证删除中间节点后其后续行号前移。 */
  it('删掉中间一个节点，它之后的行号整体前移', () => {
    const before = docOfNodes(['n1', 'n2', 'n3'])
    const after = docOfNodes(['n1', 'n3'])

    expect(entityIdsOf(before, 'nodeValues')).toEqual(['n1', 'n2', 'n3'])
    expect(entityIdsOf(after, 'nodeValues')).toEqual(['n1', 'n3'])
    expect(entityIdsOf(after, 'nodeStatus')).toEqual(['n1', 'n3'])
    expect(twin2dRowLabels(after)['nodeValues[1].value']).toEqual({
      title: 'n3 · 压力',
      id: 'n3',
    })
  })

  /** 验证无有效槽位节点不产生读数行但保留状态行。 */
  it('一个有效槽位都没有的节点不产读数行，也不产一行空的', () => {
    const config = normalizeTwin2dConfig({
      styles: [
        { id: 'blank', slots: [{ key: 'a', label: '甲' }] },
        {
          id: 'st',
          slots: [{ key: 'kpa', label: '压力' }],
          prims: [
            { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'kpa' } },
          ],
        },
      ],
      nodes: [
        { id: 'n1', styleId: 'blank', label: '装饰' },
        { id: 'n2', styleId: 'st', label: '锅炉房' },
      ],
    })

    expect(entityIdsOf(config, 'nodeValues')).toEqual(['n2'])
    expect(fieldKeysOf(config, 'nodeValues')).toEqual(['nodeValues[0].value'])
    expect(entityIdsOf(config, 'nodeStatus')).toEqual(['n1', 'n2'])
  })

  /** 验证悬空连线不占用连线绑定行。 */
  it('指向已删节点的连线归一化时就丢了，行里不占位', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1' }, { id: 'n2' }],
      edges: [
        { id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } },
        { id: 'e2', from: { nodeId: 'n1' }, to: { nodeId: 'gone' } },
      ],
    })

    expect(entityIdsOf(config, 'edgeValues')).toEqual(['e1'])
    expect(twin2dRowCounts(config).edgeValues).toBe(1)
  })
})

/** 验证按实体过滤绑定行时保留全局行号。 */
describe('某个实体占了哪几行', () => {
  /** 验证节点查询返回其读数行与状态行并保留原行号。 */
  it('一个节点给它的读数行加那一条状态行，行号照旧', () => {
    expect(
      twin2dRowsOfEntity(TWO_NODE_DOC, 'n2').map((row) => row.fieldKey),
    ).toEqual(['nodeValues[2].value', 'nodeStatus[1].status'])
  })

  /** 验证连线查询返回对应连线行。 */
  it('一条连线只给它自己那一行', () => {
    expect(
      twin2dRowsOfEntity(TWO_NODE_DOC, 'e1').map((row) => row.fieldKey),
    ).toEqual(['edgeValues[0].active'])
  })

  /** 验证查询未知实体返回空数组。 */
  it('认不出的 id 给空表', () => {
    expect(twin2dRowsOfEntity(TWO_NODE_DOC, 'no-such-id')).toEqual([])
  })
})

/** 验证样式回退到内置预置库时的绑定行生成。 */
describe('样式落回预置库', () => {
  /** 验证引用内置样式的节点生成非派生有效槽位绑定行。 */
  it('节点引的是预置样式时照样产行，且派生槽一个都不占行', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1', styleId: 'water-tank', label: '蓄热水箱' }],
    })
    const preset = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get('water-tank')
    const declared = preset?.slots ?? []
    const keys = slotKeys(config)

    expect(keys.length).toBeGreaterThan(0)
    expect(declared.map((slot) => slot.key)).toEqual(
      expect.arrayContaining(keys),
    )
    expect(
      keys.filter((key) =>
        declared.some((slot) => slot.key === key && slot.kind === 'derived'),
      ),
    ).toEqual([])
  })

  /** 验证文档内同名样式覆盖预置样式。 */
  it('文档里的同 id 样式盖过预置库', () => {
    const config = normalizeTwin2dConfig({
      styles: [
        {
          id: 'water-tank',
          slots: [{ key: 'only', label: '自定义' }],
          prims: [
            { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'only' } },
          ],
        },
      ],
      nodes: [{ id: 'n1', styleId: 'water-tank' }],
    })

    expect(slotKeys(config)).toEqual(['only'])
  })

  /** 验证样式缺失的节点不产生读数行但保留状态行。 */
  it('样式既不在文档里也不在预置库里的节点不产读数行，状态行还在', () => {
    const config = normalizeTwin2dConfig({
      nodes: [{ id: 'n1', styleId: 'no-such-style', label: '孤儿' }],
    })

    expect(slotKeys(config)).toEqual([])
    expect(twin2dRowCounts(config).nodeValues).toBe(0)
    expect(twin2dRowCounts(config).nodeStatus).toBe(1)
  })
})
