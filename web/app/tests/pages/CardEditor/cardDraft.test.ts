/**
 * @fileoverview 自定义卡片草稿配置的部件与格增删、移动及字段更新契约测试。
 */
import type { BindingPayload, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CELLS_KEY,
  PARTS_KEY,
  addCell,
  addPart,
  cellsOf,
  moveCell,
  movePart,
  partKindAt,
  partRowNote,
  partsOf,
  removeCell,
  removePart,
  setRowField,
  swapCellBindings,
} from '@/pages/CardEditor/scripts/cardDraft'

/** 构造包含默认部件与格的测试卡片配置。 */
function config() {
  return {
    [PARTS_KEY]: [{ kind: 'label' }, { kind: 'value' }, { kind: 'meter' }],
    [CELLS_KEY]: [
      { label: '甲', unit: '℃' },
      { label: '乙', unit: '%' },
    ],
    title: '不该被动到',
  }
}

/** 验证卡片部件的增删、排序与档位读取契约。 */
describe('部件', () => {
  /** 验证新增部件追加至列表末尾。 */
  it('加在末尾', () => {
    expect(partsOf(addPart(config(), 'divider')).at(-1)).toEqual({
      kind: 'divider',
    })
  })

  /** 验证删除中间部件后其余部件顺序保持不变。 */
  it('删中间一件，其余原序不动', () => {
    expect(partsOf(removePart(config(), 1)).map((one) => one.kind)).toEqual([
      'label',
      'meter',
    ])
  })

  /** 验证仅剩最后一个部件时禁止继续删除。 */
  it('只剩一件时删不动', () => {
    const only = { [PARTS_KEY]: [{ kind: 'label' }] }

    expect(removePart(only, 0)).toBe(only)
  })

  /** 验证删除越界下标时原样返回原配置。 */
  it('越界的下标原样返回，不悄悄删掉别的', () => {
    const before = config()

    expect(removePart(before, 9)).toBe(before)
  })

  /** 验证上移与下移将目标部件移动一位。 */
  it('上移与下移各挪一位', () => {
    expect(partsOf(movePart(config(), 1, -1)).map((one) => one.kind)).toEqual([
      'value',
      'label',
      'meter',
    ])
    expect(partsOf(movePart(config(), 1, 1)).map((one) => one.kind)).toEqual([
      'label',
      'meter',
      'value',
    ])
  })

  /** 验证越过首尾边界移动时原样返回且不环绕。 */
  it('到头了原样返回，不绕回另一端', () => {
    const before = config()

    expect(movePart(before, 0, -1)).toBe(before)
    expect(movePart(before, 2, 1)).toBe(before)
  })

  /** 验证按索引查询部件档位及越界返回空串。 */
  it('取某一件是哪一档', () => {
    expect(partKindAt(config(), 2)).toBe('meter')
    expect(partKindAt(config(), 9)).toBe('')
  })
})

/** 验证卡片格的增删契约。 */
describe('格', () => {
  /** 验证新增格按当前序号生成默认名称。 */
  it('加一格时名字按序号起，免得一排「未命名」分不清', () => {
    expect(cellsOf(addCell(config())).at(-1)?.label).toBe('点位 3')
  })

  /** 验证删除指定格后保留其余格。 */
  it('删中间一格', () => {
    expect(cellsOf(removeCell(config(), 0)).map((one) => one.label)).toEqual([
      '乙',
    ])
  })

  /** 验证仅剩最后一格时禁止继续删除。 */
  it('只剩一格时删不动', () => {
    const only = { [CELLS_KEY]: [{ label: '甲' }] }

    expect(removeCell(only, 0)).toBe(only)
  })

  /** 验证上下移动格会交换相邻位置并在越界时保持不变。 */
  it('上下移动格并在首尾越界时原样返回', () => {
    const before = config()
    expect(cellsOf(moveCell(before, 1, -1)).map((one) => one.label)).toEqual([
      '乙',
      '甲',
    ])
    expect(cellsOf(moveCell(before, 0, 1)).map((one) => one.label)).toEqual([
      '乙',
      '甲',
    ])
    expect(moveCell(before, 0, -1)).toBe(before)
    expect(moveCell(before, 1, 1)).toBe(before)
  })

  /** 验证交换数据格绑定索引仅互换目标两格且保留无关绑定。 */
  it('交换数据格绑定时同步互换对应 cellValues 索引', () => {
    const bindings: BindingPayload[] = [
      {
        id: 'b1',
        nodeId: 'n1',
        fieldKey: 'cellValues[0].value',
        sourceKind: 'opcua',
        nodeKey: 'p0',
        staticValueJson: null,
        computeJson: null,
        detailJson: null,
        transformJson: null,
        createdAt: '2026-08-12T00:00:00.000Z',
        updatedAt: '2026-08-12T00:00:00.000Z',
      },
      {
        id: 'b2',
        nodeId: 'n1',
        fieldKey: 'cellValues[1].extra1',
        sourceKind: 'opcua',
        nodeKey: 'p1',
        staticValueJson: null,
        computeJson: null,
        detailJson: null,
        transformJson: null,
        createdAt: '2026-08-12T00:00:00.000Z',
        updatedAt: '2026-08-12T00:00:00.000Z',
      },
      {
        id: 'b3',
        nodeId: 'n1',
        fieldKey: 'title',
        sourceKind: 'static',
        nodeKey: null,
        staticValueJson: 'T',
        computeJson: null,
        detailJson: null,
        transformJson: null,
        createdAt: '2026-08-12T00:00:00.000Z',
        updatedAt: '2026-08-12T00:00:00.000Z',
      },
    ]
    const swapped = swapCellBindings(bindings, 0, 1)
    expect(swapped.map((one) => one.fieldKey)).toEqual([
      'cellValues[1].value',
      'cellValues[0].extra1',
      'title',
    ])
  })

  /** 验证交换数据格时同步重映射同格计算绑定的输入槽键。 */
  it('交换数据格绑定时同步重映射同格计算绑定的输入槽键', () => {
    const base: Omit<
      BindingPayload,
      'id' | 'fieldKey' | 'sourceKind' | 'nodeKey' | 'computeJson'
    > = {
      nodeId: 'n1',
      staticValueJson: null,
      detailJson: null,
      transformJson: null,
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    }
    const bindings: BindingPayload[] = [
      {
        ...base,
        id: 'b1',
        fieldKey: 'cellValues[0].aux',
        sourceKind: 'opcua',
        nodeKey: 'p0',
        computeJson: null,
      },
      {
        ...base,
        id: 'b2',
        fieldKey: 'cellValues[0].aux2',
        sourceKind: 'opcua',
        nodeKey: 'p1',
        computeJson: null,
      },
      {
        ...base,
        id: 'b3',
        fieldKey: 'cellValues[0].value',
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: {
          op: 'sum',
          inputs: ['cellValues[0].aux', 'cellValues[0].aux2'],
        },
      },
      {
        ...base,
        id: 'b4',
        fieldKey: 'cellValues[1].aux',
        sourceKind: 'opcua',
        nodeKey: 'p2',
        computeJson: null,
      },
    ]

    const swapped = swapCellBindings(bindings, 0, 1)
    const computedBinding = swapped.find(
      (one) => one.fieldKey === 'cellValues[1].value',
    )
    expect(computedBinding?.computeJson?.inputs).toEqual([
      'cellValues[1].aux',
      'cellValues[1].aux2',
    ])
  })

  /** 验证互换引用彼此的两格时重映射计算输入避免形成自引用。 */
  it('互换两格时跨格计算绑定同步重映射输入且不产生自引用', () => {
    const base: Omit<
      BindingPayload,
      'id' | 'fieldKey' | 'sourceKind' | 'nodeKey' | 'computeJson'
    > = {
      nodeId: 'n1',
      staticValueJson: null,
      detailJson: null,
      transformJson: null,
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    }
    const bindings: BindingPayload[] = [
      {
        ...base,
        id: 'b1',
        fieldKey: 'cellValues[0].value',
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: { op: 'sum', inputs: ['cellValues[1].value'] },
      },
      {
        ...base,
        id: 'b2',
        fieldKey: 'cellValues[1].value',
        sourceKind: 'opcua',
        nodeKey: 'p1',
        computeJson: null,
      },
    ]

    const swapped = swapCellBindings(bindings, 0, 1)
    const moved = swapped.find((one) => one.id === 'b1')
    expect(moved?.fieldKey).toBe('cellValues[1].value')
    expect(moved?.computeJson?.inputs).toEqual(['cellValues[0].value'])
  })

  /** 验证交换两格时第三格顺序敏感的计算输入同步对调且无关计算绑定保持原引用。 */
  it('交换两格时第三格顺序敏感的计算输入同步对调且无关计算绑定保持不变', () => {
    const base: Omit<
      BindingPayload,
      'id' | 'fieldKey' | 'sourceKind' | 'nodeKey' | 'computeJson'
    > = {
      nodeId: 'n1',
      staticValueJson: null,
      detailJson: null,
      transformJson: null,
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    }
    const unrelated: BindingPayload = {
      ...base,
      id: 'b4',
      fieldKey: 'cellValues[2].aux',
      sourceKind: 'computed',
      nodeKey: null,
      computeJson: { op: 'sum', inputs: ['cellValues[2].extra1'] },
    }
    const bindings: BindingPayload[] = [
      {
        ...base,
        id: 'b1',
        fieldKey: 'cellValues[0].value',
        sourceKind: 'opcua',
        nodeKey: 'p0',
        computeJson: null,
      },
      {
        ...base,
        id: 'b2',
        fieldKey: 'cellValues[1].value',
        sourceKind: 'opcua',
        nodeKey: 'p1',
        computeJson: null,
      },
      {
        ...base,
        id: 'b3',
        fieldKey: 'cellValues[2].value',
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: {
          op: 'diff',
          inputs: ['cellValues[0].value', 'cellValues[1].value'],
        },
      },
      unrelated,
    ]

    const swapped = swapCellBindings(bindings, 0, 1)
    const diffBinding = swapped.find(
      (one) => one.fieldKey === 'cellValues[2].value',
    )
    expect(diffBinding?.computeJson?.inputs).toEqual([
      'cellValues[1].value',
      'cellValues[0].value',
    ])
    expect(swapped.find((one) => one.id === 'b4')).toBe(unrelated)
  })

  /** 验证部件辅助说明优先取自定义标签，其次取槽位选项文案。 */
  it('生成部件辅助说明优先展示标签其次展示槽位名称', () => {
    const schema: ConfigField[] = [
      {
        key: 'slot',
        label: '读数来源',
        type: 'enum',
        options: [{ value: 'extra2', label: '附加字段二' }],
      },
    ]
    expect(
      partRowNote({ kind: 'extra', label: '功率', slot: 'extra2' }, schema),
    ).toBe('功率')
    expect(
      partRowNote({ kind: 'extra', label: '', slot: 'extra2' }, schema),
    ).toBe('附加字段二')
    expect(partRowNote({ kind: 'label' }, schema)).toBe('')
  })
})

/** 验证行字段更新契约。 */
describe('改字段', () => {
  /** 验证更新字段仅影响目标行与目标键。 */
  it('只改那一行的那一个键', () => {
    const next = setRowField(config(), PARTS_KEY, 1, 'value-size', 24)

    expect(partsOf(next)[1]).toEqual({ kind: 'value', 'value-size': 24 })
    expect(partsOf(next)[0]).toEqual({ kind: 'label' })
  })

  /** 验证目标行不存在时原样返回原配置。 */
  it('行不存在时原样返回', () => {
    const before = config()

    expect(setRowField(before, PARTS_KEY, 9, 'x', 1)).toBe(before)
  })
})

/** 验证草稿变更函数的不可变性契约。 */
describe('都返回新对象', () => {
  /** 验证各项操作均返回新配置且不修改原对象。 */
  it('每一笔都换出新的 config，且不动别的键', () => {
    const before = config()
    for (const next of [
      addPart(before, 'divider'),
      removePart(before, 0),
      movePart(before, 0, 1),
      addCell(before),
      removeCell(before, 0),
      setRowField(before, PARTS_KEY, 0, 'label-size', 9),
    ]) {
      expect(next).not.toBe(before)
      expect(next.title).toBe('不该被动到')
    }
    expect(partsOf(before).map((one) => one.kind)).toEqual([
      'label',
      'value',
      'meter',
    ])
  })
})
