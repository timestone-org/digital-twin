/** @fileoverview 绑定行推导、行标签、槽位行计数及实体变更重映射测试。 */
import { describe, expect, it } from 'vitest'

import {
  panelDisplayName,
  remapBindingRows,
  remapTwinBindings,
  twinBindingRows,
  twinRowCounts,
  twinRowLabels,
  twinRowsOfEntity,
} from '../src/bindingRows'
import { normalizeTwinConfig } from '../src/normalize'
import { flattenPanelFields } from '../src/normalizeElements'
import {
  stitchAnchorValues,
  stitchPanelValues,
  stitchPartValues,
} from '../src/twinMath'

// 测试用基础归一化孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [
    { id: 'a1', name: '进口' },
    { id: 'a2', name: '出口' },
  ],
  panels: [
    { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
  ],
  arrows: [{ id: 'ar1', name: '进气' }],
  flows: [{ id: 'f1', name: '冷却水' }],
})

/**
 * 构造仅含指定字段键的绑定记录。
 * @param fieldKey 目标绑定字段键
 */
function binding(fieldKey: string) {
  return {
    id: fieldKey,
    fieldKey,
    sourceKind: 'opcua' as const,
    nodeKey: fieldKey,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
  }
}

/** 验证各类实体绑定行的顺序推导与可读标签生成。 */
describe('绑定行的推导', () => {
  /** 验证四个绑定槽按各自文档序展开。 */
  it('四个槽各按自己的文档序摊开', () => {
    expect(twinBindingRows(CONFIG).map((row) => row.fieldKey)).toEqual([
      'anchorValues[0].value',
      'anchorValues[1].value',
      'panelValues[0].value',
      'arrowValues[0].value',
      'flowValues[0].intensity',
    ])
  })

  /** 验证每条绑定行均携带对应实体标识。 */
  it('每一行都带着它喂的实体 id', () => {
    const rows = twinBindingRows(CONFIG)
    expect(rows.map((row) => row.entityId)).toEqual([
      'a1',
      'a2',
      'p1::temp',
      'ar1',
      'f1',
    ])
  })

  /** 验证信息牌行标签及未命名信息牌的显示名称推导。 */
  it('信息牌的行名带上牌名与字段名；未命名信息牌按关联锚点或首字段推导可读名', () => {
    const labels = twinRowLabels(CONFIG)
    expect(labels['panelValues[0].value']).toEqual({
      title: '泵组 · 温度',
      id: 'p1::temp',
    })

    const unnamedByAnchor = normalizeTwinConfig({
      anchors: [{ id: 'a1', name: '主机房' }],
      panels: [
        {
          id: 'panel-a1',
          name: '',
          anchorId: 'a1',
          fields: [{ key: 't', label: '温度' }],
        },
      ],
    })
    expect(twinRowLabels(unnamedByAnchor)['panelValues[0].value']).toEqual({
      title: '信息牌 · 主机房 · 温度',
      id: 'panel-a1::t',
    })

    const unnamedByFields = normalizeTwinConfig({
      panels: [
        {
          id: 'panel-f1',
          name: '',
          fields: [
            { key: 't', label: '温度' },
            { key: 'p', label: '压力' },
            { key: 'f', label: '流量' },
          ],
        },
        { id: 'panel-bare', name: '', fields: [{ key: 'raw', label: '' }] },
      ],
    })
    const [first, second] = unnamedByFields.panels
    if (first === undefined || second === undefined) {
      throw new Error('missing panels')
    }
    expect(panelDisplayName(first, unnamedByFields.anchors)).toBe(
      '信息牌 · 温度/压力',
    )
    expect(panelDisplayName(second, unnamedByFields.anchors)).toBe('panel-bare')
  })

  /** 验证未命名实体回退使用自身标识作为标题。 */
  it('没起名的实体退回它的 id，不留一行空标题', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a9' }] })
    expect(twinRowLabels(config)['anchorValues[0].value']).toEqual({
      title: 'a9',
      id: 'a9',
    })
  })

  /** 验证未命名箭头回退使用标签文案作为标题。 */
  it('箭头没起名时退回标签文案', () => {
    const config = normalizeTwinConfig({
      arrows: [{ id: 'ar9', labelText: '回风' }],
    })
    expect(twinRowLabels(config)['arrowValues[0].value']).toEqual({
      title: '回风',
      id: 'ar9',
    })
  })

  /** 验证空配置不生成任何绑定行。 */
  it('一个实体都没有时一行都不出', () => {
    expect(twinBindingRows(normalizeTwinConfig({}))).toEqual([])
  })
})

/** 验证各绑定槽的应有行数统计。 */
describe('每个槽应有几行', () => {
  /** 验证实体与扁平化字段按各自数量统计行数。 */
  it('按实体数给，信息牌与部件详情按扁平化后的字段数', () => {
    const counts = twinRowCounts(
      normalizeTwinConfig({
        anchors: [{ id: 'a1' }, { id: 'a2' }],
        panels: [
          { id: 'p1', fields: [{ key: 'a' }, { key: 'b' }] },
          { id: 'p2', fields: [{ key: 'c' }] },
        ],
      }),
    )

    expect(counts.anchorValues).toBe(2)
    expect(counts.panelValues).toBe(3)
  })

  /** 验证空配置下所有槽位均存在且计数为零。 */
  it('一个实体都没有的槽也出现在表里、值为 0', () => {
    expect(twinRowCounts(normalizeTwinConfig({}))).toEqual({
      partValues: 0,
      partEffectValues: 0,
      anchorValues: 0,
      panelValues: 0,
      arrowValues: 0,
      flowValues: 0,
      partFieldValues: 0,
      animationValues: 0,
      modelEffectValues: 0,
    })
  })

  /** 验证每条能量流计为一行。 */
  it('能量流一条流算一行，不按子槽数翻倍', () => {
    const counts = twinRowCounts(
      normalizeTwinConfig({ flows: [{ id: 'f1' }, { id: 'f2' }] }),
    )

    expect(counts.flowValues).toBe(2)
  })
})

/** 验证推导绑定行顺序与运行态缝合顺序一致。 */
describe('推导出的顺序与缝合读值的顺序逐行相同', () => {
  /** 验证锚点绑定行与缝合结果的键顺序一致。 */
  it('锚点：第 i 行喂给第 i 个锚点', () => {
    const rows = twinBindingRows(CONFIG).filter(
      (row) => row.slotKey === 'anchorValues',
    )
    const stitched = stitchAnchorValues(CONFIG.anchors, [
      { value: 1 },
      { value: 2 },
    ])
    expect(rows.map((row) => row.entityId)).toEqual(Object.keys(stitched))
  })

  /** 验证信息牌绑定行与扁平化字段缝合顺序一致。 */
  it('信息牌：第 i 行喂给摊平后的第 i 个字段', () => {
    const rows = twinBindingRows(CONFIG).filter(
      (row) => row.slotKey === 'panelValues',
    )
    const stitched = stitchPanelValues(flattenPanelFields(CONFIG.panels), [
      { value: 1 },
    ])
    expect(rows.map((row) => row.entityId)).toEqual(Object.keys(stitched))
  })

  /** 验证部件绑定行跳过未启用染色的部件并与缝合顺序一致。 */
  it('部件：第 i 行喂给配了染色的第 i 个部件', () => {
    const mixed = normalizeTwinConfig({
      parts: [
        { id: 'skip1' },
        { id: 'tint1', tint: { mode: 'stops' } },
        { id: 'skip2' },
        { id: 'tint2', tint: { mode: 'stops' } },
      ],
    })
    const rows = twinBindingRows(mixed).filter(
      (row) => row.slotKey === 'partValues',
    )
    const stitched = stitchPartValues(mixed.parts, [{ value: 1 }, { value: 2 }])

    expect(rows.map((row) => row.entityId)).toEqual(Object.keys(stitched))
    expect(rows.map((row) => row.fieldKey)).toEqual([
      'partValues[0].value',
      'partValues[1].value',
    ])
  })

  /** 验证关闭中间部件染色后后续绑定行前移。 */
  it('给中间的部件关掉染色，它之后的绑定整体前移', () => {
    const before = normalizeTwinConfig({
      parts: [
        { id: 'one', tint: { mode: 'stops' } },
        { id: 'two', tint: { mode: 'stops' } },
      ],
    })
    const after = normalizeTwinConfig({
      parts: [{ id: 'one' }, { id: 'two', tint: { mode: 'stops' } }],
    })
    const moved = remapTwinBindings(before, after, [
      binding('partValues[0].value'),
      binding('partValues[1].value'),
    ])

    expect(moved.map((item) => item.fieldKey)).toEqual(['partValues[0].value'])
  })
})

/** 验证整份配置变更时的绑定重映射行为。 */
describe('整份配置对比后的重映射', () => {
  /** 验证删除实体时各类绑定行同步前移。 */
  it('删一个锚点，箭头与能量流的绑定各自也跟着搬', () => {
    const before = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
      arrows: [{ id: 'ar1' }, { id: 'ar2' }],
    })
    const after = normalizeTwinConfig({
      anchors: [{ id: 'a2' }],
      arrows: [{ id: 'ar2' }],
    })
    const moved = remapTwinBindings(before, after, [
      binding('anchorValues[1].value'),
      binding('arrowValues[1].value'),
    ])

    expect(moved.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
      'arrowValues[0].value',
    ])
  })

  /** 验证前序信息牌新增字段时后续信息牌绑定行整体后移。 */
  it('给前一张牌插一个字段，后一张牌的绑定整体后移', () => {
    const before = normalizeTwinConfig({
      panels: [
        { id: 'p1', fields: [{ key: 'a' }] },
        { id: 'p2', fields: [{ key: 'b' }] },
      ],
    })
    const after = normalizeTwinConfig({
      panels: [
        { id: 'p1', fields: [{ key: 'a' }, { key: 'a2' }] },
        { id: 'p2', fields: [{ key: 'b' }] },
      ],
    })
    const moved = remapTwinBindings(before, after, [
      binding('panelValues[0].value'),
      binding('panelValues[1].value'),
    ])

    const byKey = new Map(moved.map((item) => [item.fieldKey, item.nodeKey]))
    expect(byKey.get('panelValues[2].value')).toBe('panelValues[1].value')
    expect(byKey.get('panelValues[0].value')).toBe('panelValues[0].value')
  })

  /** 验证配置未变化时绑定列表保持原样。 */
  it('配置没变时绑定一条都不动', () => {
    const bindings = [
      binding('anchorValues[0].value'),
      binding('panelValues[0].value'),
    ]

    expect(remapTwinBindings(CONFIG, CONFIG, bindings)).toEqual(bindings)
  })

  /** 验证删除整张信息牌时其全部字段绑定均被移除。 */
  it('删掉整张牌，牌上每个字段的绑定一起消失', () => {
    const before = normalizeTwinConfig({
      panels: [{ id: 'p1', fields: [{ key: 'a' }, { key: 'b' }] }],
    })
    const after = normalizeTwinConfig({ panels: [] })

    expect(
      remapTwinBindings(before, after, [
        binding('panelValues[0].value'),
        binding('panelValues[1].value'),
      ]),
    ).toEqual([])
  })
})

/** 验证单槽实体列表增删重排时的行重映射行为。 */
describe('实体删掉之后的重映射', () => {
  const bindings = [
    binding('anchorValues[0].value'),
    binding('anchorValues[1].value'),
    binding('anchorValues[2].value'),
  ]

  /** 验证删除中间实体后后续绑定前移并保持对应关系。 */
  it('删中间一个：它之后的绑定整体前移，仍然喂原来那个锚点', () => {
    const moved = remapBindingRows(
      'anchorValues',
      ['a1', 'a2', 'a3'],
      ['a1', 'a3'],
      bindings,
    )
    expect(moved.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
      'anchorValues[1].value',
    ])
    expect(moved[1]?.nodeKey).toBe('anchorValues[2].value')
  })

  /** 验证被删除实体的绑定会被移除。 */
  it('被删实体自己那条整条丢掉，不留着占一个行号', () => {
    const moved = remapBindingRows(
      'anchorValues',
      ['a1', 'a2'],
      ['a2'],
      [binding('anchorValues[0].value'), binding('anchorValues[1].value')],
    )
    expect(moved).toHaveLength(1)
    expect(moved[0]?.nodeKey).toBe('anchorValues[1].value')
  })

  /** 验证实体重排时绑定同步跟随新位置。 */
  it('重排也跟着搬：绑定始终跟着实体走', () => {
    const moved = remapBindingRows(
      'anchorValues',
      ['a1', 'a2', 'a3'],
      ['a3', 'a1', 'a2'],
      bindings,
    )
    const byKey = new Map(moved.map((item) => [item.fieldKey, item.nodeKey]))
    expect(byKey.get('anchorValues[0].value')).toBe('anchorValues[2].value')
    expect(byKey.get('anchorValues[1].value')).toBe('anchorValues[0].value')
  })

  /** 验证重复实体标识按出现次序一一重映射。 */
  it('实体 id 重复时按第几次出现对应，不把两条绑定叠到同一行', () => {
    const moved = remapBindingRows(
      'panelValues',
      ['p::f1', 'p::f1'],
      ['x::f0', 'p::f1', 'p::f1'],
      [binding('panelValues[0].value'), binding('panelValues[1].value')],
    )
    expect(moved.map((item) => item.fieldKey)).toEqual([
      'panelValues[1].value',
      'panelValues[2].value',
    ])
  })

  /** 验证其他绑定槽的记录不受影响。 */
  it('别的槽的绑定原样不动', () => {
    const moved = remapBindingRows(
      'anchorValues',
      ['a1'],
      [],
      [binding('arrowValues[0].value'), binding('anchorValues[0].value')],
    )
    expect(moved.map((item) => item.fieldKey)).toEqual(['arrowValues[0].value'])
  })

  /** 验证未识别字段键原样保留。 */
  it('形状不认识的 fieldKey 原样留着，不误删别人的数据', () => {
    const moved = remapBindingRows('anchorValues', [], [], [binding('title')])
    expect(moved.map((item) => item.fieldKey)).toEqual(['title'])
  })

  /** 验证新增实体不影响既有绑定。 */
  it('新增实体不动任何既有绑定', () => {
    const moved = remapBindingRows(
      'anchorValues',
      ['a1'],
      ['a1', 'a2'],
      [binding('anchorValues[0].value')],
    )
    expect(moved.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
    ])
  })

  /** 验证能量流的全部子槽随实体同步重映射。 */
  it('能量流的两个子槽一起搬，不只搬强度那一条', () => {
    const moved = remapBindingRows(
      'flowValues',
      ['f1', 'f2'],
      ['f2'],
      [
        binding('flowValues[0].intensity'),
        binding('flowValues[1].intensity'),
        binding('flowValues[1].active'),
      ],
    )
    expect(moved.map((item) => item.fieldKey)).toEqual([
      'flowValues[0].intensity',
      'flowValues[0].active',
    ])
  })

  /** 验证计算绑定输入引用随实体变更同步更新与清理。 */
  it('实体重排或删除时同步重映射并清理计算绑定的 computeJson.inputs', () => {
    const swapped = remapBindingRows(
      'anchorValues',
      ['a1', 'a2'],
      ['a2', 'a1'],
      [
        {
          fieldKey: 'anchorValues[0].value',
          sourceKind: 'opcua',
          computeJson: null,
        },
        {
          fieldKey: 'anchorValues[1].value',
          sourceKind: 'opcua',
          computeJson: null,
        },
        {
          fieldKey: 'title',
          sourceKind: 'computed',
          computeJson: {
            op: 'diff' as const,
            inputs: ['anchorValues[0].value', 'anchorValues[1].value'],
          },
        },
      ],
    )
    const swappedTitle = swapped.find((item) => item.fieldKey === 'title')
    expect(swappedTitle?.computeJson?.inputs).toEqual([
      'anchorValues[1].value',
      'anchorValues[0].value',
    ])

    const pruned = remapBindingRows(
      'anchorValues',
      ['a1', 'a2'],
      ['a2'],
      [
        {
          fieldKey: 'anchorValues[0].value',
          sourceKind: 'opcua',
          computeJson: null,
        },
        {
          fieldKey: 'anchorValues[1].value',
          sourceKind: 'opcua',
          computeJson: null,
        },
        {
          fieldKey: 'keptSum',
          sourceKind: 'computed',
          computeJson: {
            op: 'sum' as const,
            inputs: ['anchorValues[0].value', 'anchorValues[1].value'],
          },
        },
        {
          fieldKey: 'brokenRatio',
          sourceKind: 'computed',
          computeJson: {
            op: 'ratio' as const,
            inputs: ['anchorValues[0].value', 'anchorValues[1].value'],
          },
        },
      ],
    )
    expect(pruned.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
      'keptSum',
    ])
    expect(
      pruned.find((item) => item.fieldKey === 'keptSum')?.computeJson?.inputs,
    ).toEqual(['anchorValues[0].value'])
  })
})

/** 验证按单个实体查询其占用文档序绑定行号的规则。 */
describe('某个实体占了哪几行', () => {
  const MANY = normalizeTwinConfig({
    anchors: [
      { id: 'a1', name: '进口' },
      { id: 'a2', name: '出口' },
    ],
    panels: [
      { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
      {
        id: 'p2',
        name: '风机',
        fields: [
          { key: 'rpm', label: '转速' },
          { key: 'amp', label: '电流' },
        ],
      },
    ],
    arrows: [{ id: 'ar1', name: '进气' }],
  })

  /** 验证信息牌返回其全部字段对应的行号列表。 */
  it('⚠ 信息牌摊成多行，一张牌的全部字段都要给上', () => {
    expect(twinRowsOfEntity(MANY, 'panels', 'p2')).toEqual({
      panelValues: [1, 2],
    })
  })

  /** 验证返回行号保持原始文档序下标。 */
  it('⚠ 给的是文档序行号，不是过滤后重排的位置', () => {
    const rows = twinRowsOfEntity(MANY, 'panels', 'p2')?.panelValues ?? []
    const all = twinBindingRows(MANY).filter(
      (row) => row.slotKey === 'panelValues',
    )
    expect(rows.map((index) => all[index]?.entityId)).toEqual([
      'p2::rpm',
      'p2::amp',
    ])
  })

  /** 验证单行实体仅返回自身对应的行号。 */
  it('一个实体一行的那几类，只给它自己那一行', () => {
    expect(twinRowsOfEntity(MANY, 'anchors', 'a2')).toEqual({
      anchorValues: [1],
    })
  })

  /** 验证结果仅包含目标实体所属绑定槽。 */
  it('⚠ 只出现自己那个槽：别的槽整段不该摆出来', () => {
    expect(Object.keys(twinRowsOfEntity(MANY, 'arrows', 'ar1') ?? {})).toEqual([
      'arrowValues',
    ])
  })

  /** 验证无绑定槽的实体类别返回空值。 */
  it('⚠ 不取数的实体回 null，与「取数但一行都没有」分开', () => {
    expect(twinRowsOfEntity(MANY, 'cameras', 'whatever')).toBeNull()
  })

  /** 验证未启用染色与已启用染色的部件行号映射差异。 */
  it('没配染色的部件给一张空表，配了的才有行', () => {
    const mixed = normalizeTwinConfig({
      parts: [{ id: 'plain' }, { id: 'tinted', tint: { mode: 'stops' } }],
    })

    expect(twinRowsOfEntity(mixed, 'parts', 'plain')).toEqual({
      partValues: [],
      partEffectValues: [],
      partFieldValues: [],
    })
    expect(twinRowsOfEntity(mixed, 'parts', 'tinted')).toEqual({
      partValues: [0],
      partEffectValues: [],
      partFieldValues: [],
    })
  })

  /** 验证无字段信息牌返回空数组映射而非空值。 */
  it('没有字段的信息牌给一张空表，不是 null', () => {
    const bare = normalizeTwinConfig({
      panels: [{ id: 'p9', name: '空牌', fields: [] }],
    })
    expect(twinRowsOfEntity(bare, 'panels', 'p9')).toEqual({ panelValues: [] })
  })

  /** 验证前缀相同的实体标识严格精确匹配。 */
  it('⚠ id 前缀相同的实体不许互相串行', () => {
    const tricky = normalizeTwinConfig({
      anchors: [
        { id: 'a', name: '甲' },
        { id: 'a1', name: '乙' },
      ],
    })
    expect(twinRowsOfEntity(tricky, 'anchors', 'a')).toEqual({
      anchorValues: [0],
    })
  })
})
