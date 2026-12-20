/**
 * @fileoverview 寻址键改名草稿状态管理的单元测试。
 */
import { describe, expect, it } from 'vitest'

import { useKeyDrafts } from '@/pages/Twin2dEditor/scripts/useKeyDrafts'

const MESSAGES = { empty: '不能为空', taken: '已经被占着' } // 校验错误提示文案

/**
 * 构造基于初始键列表的草稿控制器实例。
 * @param keys 现有键名列表
 */
function drafts(keys: readonly string[] = ['a', 'b']) {
  return useKeyDrafts(() => keys, MESSAGES)
}

/** 验证草稿编辑与提交生效行为。 */
describe('草稿与落定', () => {
  /** 验证未编辑时返回原键且无校验错误。 */
  it('没改过时显示文档里的键，也没有错', () => {
    const at = drafts()

    expect(at.textOf('a')).toBe('a')
    expect(at.errorOf('a')).toBe('')
  })

  /** 验证编辑过程仅更新对应项草稿。 */
  it('逐键只写草稿，交出去的还是 null', () => {
    const at = drafts()

    at.edit('a', 'ab')

    expect(at.textOf('a')).toBe('ab')
    expect(at.textOf('b')).toBe('b')
  })

  /** 验证提交时返回修剪后的新键并清空草稿。 */
  it('落定交出新键并把草稿清掉', () => {
    const at = drafts()

    at.edit('a', ' ab ')

    expect(at.commit('a')).toBe('ab')
    expect(at.textOf('a')).toBe('a')
  })

  /** 验证未修改的键提交返回空值。 */
  it('没改过的那一格落定交出 null', () => {
    expect(drafts().commit('a')).toBeNull()
  })

  /** 验证编辑结果与原键相同视为未改动。 */
  it('改成同一个键不算改动', () => {
    const at = drafts()

    at.edit('a', 'a')

    expect(at.commit('a')).toBeNull()
  })
})

/** 验证空键名与重名校验及回滚行为。 */
describe('落不下去的两种', () => {
  /** 验证空白键名即时报错并在提交时回滚。 */
  it('空名当场标红，落定时草稿拨回原键', () => {
    const at = drafts()

    at.edit('a', '  ')

    expect(at.errorOf('a')).toBe('不能为空')
    expect(at.commit('a')).toBeNull()
    expect(at.textOf('a')).toBe('a')
  })

  /** 验证与已有键重名时报错并阻止提交。 */
  it('与另一条重名当场标红且落不下去', () => {
    const at = drafts()

    at.edit('a', 'b')

    expect(at.errorOf('a')).toBe('已经被占着')
    expect(at.commit('a')).toBeNull()
  })

  /** 验证重名错误仅标记在正在编辑的项上。 */
  it('没在改的那一格不报错', () => {
    const at = drafts()

    at.edit('a', 'b')

    expect(at.errorOf('b')).toBe('')
  })
})

/** 验证外部数据源切换时的草稿重置。 */
describe('外面换了一份表', () => {
  /** 验证 reset 清空所有已编辑草稿。 */
  it('reset 清掉全部草稿', () => {
    const at = drafts()

    at.edit('a', 'zz')
    at.reset()

    expect(at.textOf('a')).toBe('a')
  })
})
