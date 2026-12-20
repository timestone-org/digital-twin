/**
 * @fileoverview 数据源取数结果信封构造函数的单元测试。
 */
import { describe, expect, it } from 'vitest'

import { DataSourceError } from '../src/errors'
import { errorSlot, okSlot } from '../src/slot'

/** 验证 okSlot 与 errorSlot 的结果信封构造行为。 */
describe('槽结果', () => {
  /** 验证 okSlot 携带结果值且 errorSlot 携带错误对象。 */
  it('ok 槽带值，error 槽带原因', () => {
    const error = new DataSourceError('invalid-query', '缺点位')

    expect(okSlot(12)).toEqual({ state: 'ok', value: 12 })
    expect(errorSlot(error)).toEqual({ state: 'error', error })
  })
})
