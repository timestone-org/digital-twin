/**
 * @fileoverview 常量数据源 provider 与常量取值函数的单元测试。
 */
import { describe, expect, it } from 'vitest'

import {
  createStaticProvider,
  resolveStaticValue,
} from '../../src/static/provider'

/** 验证常量取值函数对有效值、假值与缺失值的处理。 */
describe('常量取值', () => {
  /** 验证非空配置值原样包裹在 ok 槽中。 */
  it('落值一律原样带出', () => {
    expect(resolveStaticValue('运行中')).toEqual({
      state: 'ok',
      value: '运行中',
    })
  })

  /** 验证 0、false 与空字符串均视为合法常量。 */
  it('0 与 false 与空串都是合法常量', () => {
    expect(resolveStaticValue(0)).toEqual({ state: 'ok', value: 0 })
    expect(resolveStaticValue(false)).toEqual({ state: 'ok', value: false })
    expect(resolveStaticValue('')).toEqual({ state: 'ok', value: '' })
  })

  /** 验证 undefined 返回 missing-static-value 错误槽。 */
  it('没配过值时给 error 槽而不是 undefined', () => {
    const slot = resolveStaticValue(undefined)

    expect(slot.state).toBe('error')
    expect(slot).toMatchObject({ error: { code: 'missing-static-value' } })
  })

  /** 验证 null 返回 missing-static-value 错误槽。 */
  it('落库的 null 同样算没配过', () => {
    expect(resolveStaticValue(null)).toMatchObject({
      state: 'error',
      error: { code: 'missing-static-value' },
    })
  })
})

/** 验证常量数据源 provider 的类型标识与订阅/历史拒绝契约。 */
describe('常量 provider', () => {
  /** 验证 provider 类型为 static。 */
  it('认 static 这一种来源', () => {
    expect(createStaticProvider().kind).toBe('static')
  })

  /** 验证传入非空点位订阅时抛出错误。 */
  it('拿点位来订阅时说破这条绑定接错了来源', () => {
    expect(() =>
      createStaticProvider().subscribe(['src-1:temp'], () => undefined),
    ).toThrowError(/没有可订阅的点位/)
  })

  /** 验证空点位订阅返回可安全调用的退订函数。 */
  it('一个点位都没有时给一个可安全调用的退订', () => {
    const stop = createStaticProvider().subscribe([], () => undefined)

    expect(stop()).toBeUndefined()
  })

  /** 验证历史查询被拒绝并返回 unsupported-history 错误码。 */
  it('读历史一律拒绝，不给空序列', async () => {
    await expect(
      createStaticProvider().readHistory({
        nodeKey: 'src-1:temp',
        range: { lastWindow: '1h' },
      }),
    ).rejects.toMatchObject({ code: 'unsupported-history' })
  })
})
