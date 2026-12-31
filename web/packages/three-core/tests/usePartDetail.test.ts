/** @fileoverview 部件详情弹窗的打开、切换、关闭以及配置更新后的状态对账测试。 */
import { normalizeTwinConfig, type TwinPart } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { usePartDetail } from '../src/usePartDetail'

/**
 * 根据原始部件数组构造归一化后的部件列表。
 * @param raw 原始部件配置数组
 */
function partsOf(raw: Record<string, unknown>[]): TwinPart[] {
  return normalizeTwinConfig({ parts: raw }).parts
}

// 测试用机组及子部件集合
const UNIT = partsOf([
  { id: 'unit', name: '机组' },
  { id: 'air', name: '主机', parentId: 'unit' },
  { id: 'motor', name: '电机', parentId: 'unit' },
])

/**
 * 从部件列表中按标识查找目标部件。
 * @param parts 部件列表
 * @param id 目标部件标识
 */
function partNamed(parts: readonly TwinPart[], id: string): TwinPart {
  const part = parts.find((item) => item.id === id)
  if (part === undefined) throw new Error(`没有部件 ${id}`)
  return part
}

/** 验证部件详情状态的初始值、切换与关闭清理。 */
describe('详情开关', () => {
  /** 验证初始状态下详情关闭且未选中任何子件。 */
  it('一开始没开，也没有当前件', () => {
    const detail = usePartDetail()

    expect(detail.part.value).toBeNull()
    expect(detail.currentId.value).toBe('')
  })

  /** 验证打开其他部件时清空先前选中的子件。 */
  it('换一个部件打开时清空当前件', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.open(partNamed(UNIT, 'air'))

    expect(detail.currentId.value).toBe('')
  })

  /** 验证关闭详情时同时清空打开部件与当前选中子件。 */
  it('关掉时两样都清', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.close()

    expect(detail.part.value).toBeNull()
    expect(detail.currentId.value).toBe('')
  })
})

/** 验证配置变更后详情打开部件与当前子件的对账规则。 */
describe('换配置之后对账', () => {
  /** 验证配置更新后将打开部件切换为新列表中的对应实例。 */
  it('换成新那一份部件，旧引用不留', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    const next = partsOf([{ id: 'unit', name: '机组（改名）' }])

    detail.sync(next)

    expect(detail.part.value).toBe(partNamed(next, 'unit'))
  })

  /** 验证打开的部件在新配置中不存在时自动关闭详情。 */
  it('打开的那个部件没了就关掉', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.sync(partsOf([{ id: 'other' }]))

    expect(detail.part.value).toBeNull()
    expect(detail.currentId.value).toBe('')
  })

  /** 验证当前子件仍属于该装配时保留选中状态。 */
  it('当前件还在装配里就留着', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.sync(UNIT)

    expect(detail.currentId.value).toBe('motor')
  })

  /** 验证当前子件从配置移除时回退至顶层打开部件。 */
  it('当前件被删了就退回打开的那一个', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.sync(partsOf([{ id: 'unit' }, { id: 'air', parentId: 'unit' }]))

    expect(detail.currentId.value).toBe('')
  })

  /** 验证当前子件被移出原装配树时回退至顶层打开部件。 */
  it('当前件被挪出这棵装配也退回', () => {
    const detail = usePartDetail()
    detail.open(partNamed(UNIT, 'unit'))
    detail.select('motor')

    detail.sync(partsOf([{ id: 'unit' }, { id: 'motor' }]))

    expect(detail.currentId.value).toBe('')
  })

  /** 验证详情处于关闭状态时执行对账不改变状态。 */
  it('没开着时对账什么都不做', () => {
    const detail = usePartDetail()

    detail.sync(UNIT)

    expect(detail.part.value).toBeNull()
  })
})
