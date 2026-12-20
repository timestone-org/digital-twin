/**
 * @fileoverview 空调原始数据查询错误的分类与提示文案测试。
 */
import { describe, expect, it } from 'vitest'
import { ERROR_CODES } from '@dt/contracts'

import { BizError, TransportError } from '@/api/client'
import { describeAcDataError } from '@/pages/Hvac/AcData/scripts/acDataError'

/**
 * 构造业务错误实例。
 * @param code 业务错误码
 * @param message 错误提示文本
 */
function biz(code: number, message = '后端说的'): BizError {
  return new BizError(code, message, 400, 'trace')
}

/** 空调数据错误分类相关测试。 */
describe('describeAcDataError', () => {
  /** 验证未绑定数据源错误归类为 unbound 并引导绑定。 */
  it('还没绑定时指向「数据与达标」，那是用户自己能走通的一步', () => {
    const found = describeAcDataError(biz(ERROR_CODES.bindingNotFound))
    expect(found.kind).toBe('unbound')
    expect(found.message).toContain('数据与达标')
  })

  /** 验证数据源不可用错误归类为 unavailable 并提示不可用。 */
  it('外库不可用时明说取不到，不暗示可以看旧数据', () => {
    const found = describeAcDataError(biz(ERROR_CODES.sourceUnavailable))
    expect(found.kind).toBe('unavailable')
    expect(found.message).toContain('不可用')
  })

  /** 验证时间区间无效错误归类为 range 并保留原错误信息。 */
  it('区间不合法时原样透后端的话——跨度上限是后端定的', () => {
    const found = describeAcDataError(
      biz(ERROR_CODES.timeRangeInvalid, '查询跨度超过 31 天'),
    )
    expect(found).toEqual({ kind: 'range', message: '查询跨度超过 31 天' })
  })

  /** 验证其余业务错误归类为 other 并保留错误信息。 */
  it('别的业务码归到「其它」，仍然把后端的话说给用户', () => {
    const found = describeAcDataError(
      biz(ERROR_CODES.acUnitNotFound, '空调不存在'),
    )
    expect(found).toEqual({ kind: 'other', message: '空调不存在' })
  })

  /** 验证传输层错误归类为 other 并保留原错误文案。 */
  it('传输层失败也走「其它」，用它自己的文案', () => {
    const found = describeAcDataError(
      new TransportError(0, '请求超时，请稍后重试'),
    )
    expect(found).toEqual({ kind: 'other', message: '请求超时，请稍后重试' })
  })

  /** 验证未知非异常值返回兜底错误提示。 */
  it('压根不是异常对象时给一句兜底，不把 undefined 显示出去', () => {
    expect(describeAcDataError('boom')).toEqual({
      kind: 'other',
      message: '请求失败，请重试',
    })
  })
})
