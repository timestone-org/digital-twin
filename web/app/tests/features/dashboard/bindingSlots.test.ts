/** @fileoverview 校验绑定槽键生成、数组槽行数统计、行展开与删行前移及计算绑定清理。 */
import { describe, expect, it } from 'vitest'
import type { BindingPayload, BindingSpec } from '@dt/contracts'

import {
  arrayRowCount,
  expandSubSlotRows,
  rowFieldKey,
  slotGroups,
  slotRows,
  withRowRemoved,
} from '@/features/dashboard/bindingSlots'

const PLAIN: BindingSpec = { key: 'value', label: '数值', dataType: 'number' } // 普通单值绑定槽

// 多子槽数组绑定声明
const ARRAY: BindingSpec = {
  key: 'rows',
  label: '多行',
  dataType: 'number',
  isArray: true,
  arrayFields: [
    { key: 'value', label: '数值', dataType: 'number' },
    { key: 'status', label: '状态', dataType: 'string' },
  ],
}

/**
 * 构造测试用绑定记录。
 * @param fieldKey 绑定目标字段键
 * @param id 绑定记录标识
 */
function binding(fieldKey: string, id = fieldKey): BindingPayload {
  return {
    id,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

/** 槽键生成测试。 */
describe('槽键', () => {
  /** 验证数组行绑定键按槽名、行号与子槽名拼接。 */
  it('数组行的键是 `槽[行].子槽`', () => {
    expect(rowFieldKey('rows', 2, 'value')).toBe('rows[2].value')
  })
})

/** 数组槽行数统计测试。 */
describe('数组槽的行数', () => {
  /** 验证行数取已有绑定中最大行号加一。 */
  it('按已有绑定里出现过的最大行号加一', () => {
    const bindings = [binding('rows[0].value'), binding('rows[2].status')]

    expect(arrayRowCount(bindings, 'rows')).toBe(3)
  })

  /** 验证不存在匹配绑定时行数为零。 */
  it('一条都没有时是 0', () => {
    expect(arrayRowCount([binding('other')], 'rows')).toBe(0)
  })

  /** 验证非数组格式但前缀相同的键不计入行数。 */
  it('前缀相同但不是数组形状的键不算数', () => {
    expect(arrayRowCount([binding('rowsX')], 'rows')).toBe(0)
  })
})

/** 面板行展开测试。 */
describe('摊成面板行', () => {
  /** 验证普通槽仅展开为自身单行。 */
  it('普通槽只有一行，键就是槽键', () => {
    expect(slotRows(PLAIN, 3)).toEqual([{ fieldKey: 'value', spec: PLAIN }])
  })

  /** 验证数组槽按行展开全部子槽。 */
  it('数组槽每行摊出全部子槽', () => {
    expect(slotRows(ARRAY, 2).map((row) => row.fieldKey)).toEqual([
      'rows[0].value',
      'rows[0].status',
      'rows[1].value',
      'rows[1].status',
    ])
  })

  /** 验证数组槽分组时每行独立成组并携带行号。 */
  it('数组槽分组时每行一组，组里带行号', () => {
    const groups = slotGroups(ARRAY, 2)

    expect(groups).toHaveLength(2)
    expect(groups[0]?.rowIndex).toBe(0)
    expect(groups[1]?.rows.map((row) => row.fieldKey)).toEqual([
      'rows[1].value',
      'rows[1].status',
    ])
  })

  /** 验证普通槽仅生成无行号、无标题的单组。 */
  it('普通槽只有一组且没有行号', () => {
    const groups = slotGroups(PLAIN, 0)

    expect(groups).toHaveLength(1)
    expect(groups[0]?.rowIndex).toBeNull()
    expect(groups[0]?.title).toBeNull()
  })

  /** 验证多子槽数组按声明展开，单子槽与无声明槽保持原样。 */
  it('按槽声明展开多子槽行表，单子槽与无声明槽原样保留', () => {
    const rows = [
      { slotKey: 'rows', index: 0, fieldKey: 'rows[0].value', label: 'A' },
      { slotKey: 'single', index: 0, fieldKey: 'single[0].value', label: 'B' },
    ]
    const expanded = expandSubSlotRows(rows, [
      ARRAY,
      {
        key: 'single',
        label: '单子槽',
        dataType: 'number',
        isArray: true,
        arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
      },
    ])
    expect(expanded).toEqual([
      { slotKey: 'rows', index: 0, fieldKey: 'rows[0].value', label: 'A' },
      { slotKey: 'rows', index: 0, fieldKey: 'rows[0].status', label: 'A' },
      { slotKey: 'single', index: 0, fieldKey: 'single[0].value', label: 'B' },
    ])
    expect(expandSubSlotRows(rows, [PLAIN])).toEqual(rows)
  })
})

/** 删除数组行测试。 */
describe('删一行', () => {
  /** 验证删行后后续行号连续前移且不影响其他槽绑定。 */
  it('其后各行整体前移，行号仍连续且从 0 起', () => {
    const bindings = [
      binding('rows[0].value'),
      binding('rows[1].value'),
      binding('rows[2].value'),
      binding('other'),
    ]

    expect(
      withRowRemoved(bindings, 'rows', 1).map((item) => item.fieldKey),
    ).toEqual(['rows[0].value', 'rows[1].value', 'other'])
  })

  /** 验证行前移时保留原绑定记录标识。 */
  it('前移不改 id——绑定 id 一经创建永不改变', () => {
    const bindings = [
      binding('rows[0].value', 'b0'),
      binding('rows[1].value', 'b1'),
    ]

    expect(withRowRemoved(bindings, 'rows', 0)).toEqual([
      expect.objectContaining({ id: 'b1', fieldKey: 'rows[0].value' }),
    ])
  })

  /** 验证删除末行时其余绑定保持不变。 */
  it('删最后一行时其余不动', () => {
    const bindings = [binding('rows[0].value'), binding('rows[1].value')]

    expect(
      withRowRemoved(bindings, 'rows', 1).map((item) => item.fieldKey),
    ).toEqual(['rows[0].value'])
  })

  /** 验证删行时同步前移计算绑定输入引用并清理失效计算项。 */
  it('删行时同步前移并清理计算绑定的 computeJson.inputs，防止断链与自引用', () => {
    /**
     * 构造测试用计算绑定记录。
     * @param fieldKey 绑定目标字段键
     * @param op 计算操作类型
     * @param inputs 引用的输入字段键列表
     */
    const computed = (
      fieldKey: string,
      op: 'sum' | 'diff' | 'ratio',
      inputs: string[],
    ): BindingPayload => ({
      ...binding(fieldKey),
      sourceKind: 'computed',
      computeJson: { op, inputs },
    })

    const bindings: BindingPayload[] = [
      binding('rows[0].value', 'b0'),
      binding('rows[1].value', 'b1'),
      binding('rows[2].value', 'b2'),
      computed('summary', 'sum', [
        'rows[0].value',
        'rows[1].value',
        'rows[2].value',
      ]),
      computed('onlyDeleted', 'sum', ['rows[0].value']),
      computed('brokenRatio', 'ratio', ['rows[0].value', 'rows[1].value']),
      computed('keptDiff', 'diff', ['rows[2].value', 'rows[1].value']),
    ]

    const result = withRowRemoved(bindings, 'rows', 0)
    const byKey = new Map(result.map((item) => [item.fieldKey, item]))

    expect(byKey.get('summary')?.computeJson?.inputs).toEqual([
      'rows[0].value',
      'rows[1].value',
    ])
    expect(byKey.has('onlyDeleted')).toBe(false)
    expect(byKey.has('brokenRatio')).toBe(false)
    expect(byKey.get('keptDiff')?.computeJson?.inputs).toEqual([
      'rows[1].value',
      'rows[0].value',
    ])
  })
})
