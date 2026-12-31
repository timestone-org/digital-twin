/**
 * @fileoverview 槽位四档状态判定与提示文案生成的契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  CELL_STATES,
  REASONS,
  cellState,
  reasonOf,
} from '../../src/shared/slotState'

/** 校验槽位状态档位判定规则。 */
describe('落在哪一档', () => {
  /** 验证已提供槽位结论时直接采用该结论状态。 */
  it('下发了结论就照它说的', () => {
    expect(cellState({ state: 'error' }, undefined, true)).toBe('error')
    expect(cellState({ state: 'pending' }, undefined, true)).toBe('pending')
    expect(cellState({ state: 'ok' }, 1, true)).toBe('ok')
  })

  /** 验证已提供状态表但当前槽位缺席时判定为未绑定。 */
  it('下发了结论但这一槽不在表里，就是没配来源', () => {
    expect(cellState(undefined, 42, true)).toBe('unbound')
  })

  /** 验证未提供状态表时依据是否存在值判定正常或未绑定。 */
  it('压根没下发结论时退回「有没有值」这一条判据', () => {
    expect(cellState(undefined, 42, false)).toBe('ok')
    expect(cellState(undefined, undefined, false)).toBe('unbound')
  })
})

/** 校验槽位状态提示文案生成规则。 */
describe('那句话', () => {
  /** 验证正常状态不输出提示文案。 */
  it('有值时没有话说', () => {
    expect(reasonOf('ok', undefined)).toBe('')
  })

  /** 验证不同状态档位生成互不相同的提示文案。 */
  it('三个没有值的档各有各的话', () => {
    const said = new Set(CELL_STATES.map((state) => reasonOf(state, undefined)))

    expect(said.size).toBe(CELL_STATES.length)
  })

  /** 验证存在具体原因消息时将其拼接到基础提示后。 */
  it('取数侧给了原因就接在后面', () => {
    expect(reasonOf('error', { state: 'error', message: '通道断了' })).toBe(
      `${REASONS.error}：通道断了`,
    )
  })

  /** 验证未提供原因消息时仅返回对应档位的基础文案。 */
  it('没给原因时只说本档那句', () => {
    expect(reasonOf('error', { state: 'error' })).toBe(REASONS.error)
  })
})
