/** @fileoverview 验证新建染色规则与档位模板的默认结构、独立性及归一化一致性。 */
import { normalizePartTint } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  blankTintStop,
  newTintRule,
} from '@/pages/TwinEditor/scripts/partTintOps'

/** 验证新建染色规则模板的默认档位、归一化一致性及对象独立性。 */
describe('新建染色规则', () => {
  /** 验证新建染色规则预置停机与运行两档。 */
  it('预置一停一运行两档，不是空表', () => {
    const rule = newTintRule()

    expect(rule.mode).toBe('stops')
    expect(rule.stops.map((stop) => stop.equals)).toEqual(['0', '1'])
  })

  /** 验证新建染色规则经归一化后各字段保持不变。 */
  it('过一遍归一化逐字段不变', () => {
    const rule = newTintRule()

    expect(normalizePartTint(rule)).toEqual(rule)
  })

  /** 验证每次创建的染色规则返回相互独立的档位对象。 */
  it('每次都给一份新的档位，两个部件不共用同一批对象', () => {
    const [first] = newTintRule().stops
    const [second] = newTintRule().stops

    expect(first).not.toBe(second)
    expect(first).toEqual(second)
  })

  /** 验证新建染色规则默认不设置回落色。 */
  it('回落色留空 = 退回常态色', () => {
    expect(newTintRule().fallback).toBe('')
  })
})

/** 验证新建染色档位的默认匹配方式、唯一标识分配及归一化一致性。 */
describe('新建一档', () => {
  /** 验证新建档位默认为无上下界的区间匹配档。 */
  it('缺省是「任意数值」的区间档，先摆出来再让人填', () => {
    const stop = blankTintStop([])

    expect(stop).toMatchObject({ match: 'range', from: null, to: null })
  })

  /** 验证新建档位标识避开已有档位标识。 */
  it('id 避开已有的，不与现存档位重名', () => {
    const taken = [blankTintStop([])]
    const next = blankTintStop([
      ...taken,
      { ...blankTintStop(taken), id: 'stop-2' },
    ])

    expect(next.id).toBe('stop-3')
  })

  /** 验证连续序号均被占用时继续顺延生成唯一标识。 */
  it('序号被占满时继续往后找，不死循环', () => {
    const taken = ['stop-1', 'stop-2', 'stop-3'].map((id) => ({
      ...blankTintStop([]),
      id,
    }))

    expect(blankTintStop(taken).id).toBe('stop-4')
  })

  /** 验证新建档位经归一化后各字段保持不变。 */
  it('过一遍归一化逐字段不变', () => {
    const stop = blankTintStop([])
    const rule = normalizePartTint({ stops: [stop] })

    expect(rule?.stops[0]).toEqual(stop)
  })
})
