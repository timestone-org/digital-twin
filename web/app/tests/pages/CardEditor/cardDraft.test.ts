/**
 * @fileoverview 自定义卡片草稿配置的部件与格增删、移动及字段更新契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  CELLS_KEY,
  PARTS_KEY,
  addCell,
  addPart,
  cellsOf,
  movePart,
  partKindAt,
  partsOf,
  removeCell,
  removePart,
  setRowField,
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
