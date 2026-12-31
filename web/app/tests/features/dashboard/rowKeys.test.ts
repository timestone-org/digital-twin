/** @fileoverview 数组行稳定键的增删、换位与定位单元测试。 */
import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'

import { useRowKeys } from '@/features/dashboard/rowKeys'

/**
 * 初始化测试用的行键管理器。
 * @param initial 初始行数
 */
function setup(initial: number) {
  const count = ref(initial)
  const keys = useRowKeys(() => count.value)
  return { count, keys }
}

/** 验证行键集合随行数变化同步增减。 */
describe('跟着行数增减', () => {
  /** 验证初始化生成与行数相等且互不重复的键。 */
  it('初始就发满与行数等长的一串 uid，且互不重复', () => {
    const { keys } = setup(3)

    expect(keys.keys.value).toHaveLength(3)
    expect(new Set(keys.keys.value).size).toBe(3)
  })

  /** 验证行数增加时在尾部追加并保留既有键。 */
  it('行数变多补在尾部，已有的 uid 原地不动', async () => {
    const { count, keys } = setup(2)
    const before = [...keys.keys.value]

    count.value = 4
    await nextTick()

    expect(keys.keys.value).toHaveLength(4)
    expect(keys.keys.value.slice(0, 2)).toEqual(before)
  })

  /** 验证行数减少时从尾部截断多余键。 */
  it('行数变少从尾部截断', async () => {
    const { count, keys } = setup(3)
    const before = [...keys.keys.value]

    count.value = 1
    await nextTick()

    expect(keys.keys.value).toEqual([before[0]])
  })

  /** 验证零行时返回空键列表。 */
  it('0 行就是空表', () => {
    expect(setup(0).keys.keys.value).toEqual([])
  })
})

/** 验证删除指定行时同步移除对应键。 */
describe('删行', () => {
  /** 验证 removeAt 删除目标下标键并前移后续键。 */
  it('removeAt 删中间那把 uid，后面的整体前移', () => {
    const { keys } = setup(3)
    const [first, , third] = keys.keys.value

    keys.removeAt(1)

    expect(keys.keys.value).toEqual([first, third])
  })
})

/** 验证交换行位置时同步交换对应键。 */
describe('换位', () => {
  /** 验证 swapAt 正确交换两个下标处的键。 */
  it('swapAt 交换两把 uid', () => {
    const { keys } = setup(3)
    const [a, b, c] = keys.keys.value

    keys.swapAt(0, 2)

    expect(keys.keys.value).toEqual([c, b, a])
  })

  /** 验证交换下标越界时保持键列表不变。 */
  it('任一下标越界一动不动', () => {
    const { keys } = setup(2)
    const before = [...keys.keys.value]

    keys.swapAt(0, 2)
    keys.swapAt(-1, 1)

    expect(keys.keys.value).toEqual(before)
  })
})

/** 验证按键查找行下标的行为。 */
describe('定位', () => {
  /** 验证 indexOf 返回存在键的下标及不存在键的 -1。 */
  it('indexOf 报出这把 uid 现在是第几行，找不到给 -1', () => {
    const { keys } = setup(2)
    const second = keys.keys.value[1]
    if (second === undefined) throw new Error('第二把 uid 不该缺席')

    expect(keys.indexOf(second)).toBe(1)
    expect(keys.indexOf('不存在的 key')).toBe(-1)
  })
})
