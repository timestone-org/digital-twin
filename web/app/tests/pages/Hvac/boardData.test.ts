/**
 * @fileoverview 空间总览数据整形的按房间归组与分页不完整提示测试。
 */
import { describe, expect, it } from 'vitest'
import type { AcUnit, Page, Room } from '@dt/contracts'

import {
  describePartial,
  groupByRoom,
} from '@/pages/Hvac/Spaces/scripts/boardData'

/**
 * 构造测试用的空调台账记录。
 * @param id 空调标识
 * @param roomId 所属房间标识
 */
function unit(id: string, roomId: string): AcUnit {
  return {
    id,
    serial: `AC-${id}`,
    name: `机 ${id}`,
    room: { id: roomId, name: `房 ${roomId}` },
    workshop: { id: 'w1', name: '一车间' },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

/**
 * 构造测试用的分页响应结构。
 * @param items 当前页记录列表
 * @param total 总记录数
 */
function page<T>(items: T[], total: number): Page<T> {
  return { items, page: 1, size: items.length, total }
}

/** 按房间归组空调列表相关测试。 */
describe('groupByRoom', () => {
  /** 验证同一房间的空调被归入同一分组。 */
  it('同一房间的空调归进同一组', () => {
    const grouped = groupByRoom([
      unit('a', 'r1'),
      unit('b', 'r2'),
      unit('c', 'r1'),
    ])
    expect(grouped.get('r1')?.map((item) => item.id)).toEqual(['a', 'c'])
    expect(grouped.get('r2')?.map((item) => item.id)).toEqual(['b'])
  })

  /** 验证归组后组内仍保持原始顺序。 */
  it('保持传入的先后次序', () => {
    const grouped = groupByRoom([unit('z', 'r1'), unit('a', 'r1')])
    expect(grouped.get('r1')?.map((item) => item.id)).toEqual(['z', 'a'])
  })

  /** 验证空输入返回空分组映射。 */
  it('没有空调的房间不出现在结果里，由调用方兜底成空数组', () => {
    expect(groupByRoom([]).size).toBe(0)
  })
})

/** 分页截断提示文案相关测试。 */
describe('describePartial', () => {
  /** 验证房间与空调均取全时不生成提示。 */
  it('两类都取全时不出提示', () => {
    const pages = {
      rooms: page<Room>([], 0),
      units: page<AcUnit>([unit('a', 'r1')], 1),
    }
    expect(describePartial(pages)).toBeNull()
  })

  /** 验证空调未取全时返回包含数量比例的提示。 */
  it('空调没取全时说清取到了多少', () => {
    const pages = {
      rooms: page<Room>([], 0),
      units: page<AcUnit>([unit('a', 'r1')], 240),
    }
    expect(describePartial(pages)).toContain('空调 1/240')
  })

  /** 验证两类数据都未取全时一并说明。 */
  it('两类都没取全时一并列出', () => {
    const pages = {
      rooms: page<Room>([], 300),
      units: page<AcUnit>([], 400),
    }
    const hint = describePartial(pages)
    expect(hint).toContain('房间 0/300')
    expect(hint).toContain('空调 0/400')
  })
})
