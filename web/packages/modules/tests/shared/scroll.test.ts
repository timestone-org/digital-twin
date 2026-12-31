/**
 * @fileoverview 自动滚动配置读取与配置字段生成的契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SCROLL_SPEED,
  readScrollSettings,
  scrollConfigFields,
} from '../../src/shared/scroll'

/** 校验自动滚动配置读取行为。 */
describe('readScrollSettings', () => {
  /** 验证缺失配置时启用自动滚动并使用默认速度。 */
  it('缺省是开着的加缺省速度', () => {
    expect(readScrollSettings()).toEqual({
      autoScroll: true,
      scrollSpeed: DEFAULT_SCROLL_SPEED,
    })
    expect(readScrollSettings({})).toEqual({
      autoScroll: true,
      scrollSpeed: DEFAULT_SCROLL_SPEED,
    })
  })

  /** 验证仅真实布尔值 false 会关闭自动滚动。 */
  it('只有真正的 false 才关', () => {
    expect(readScrollSettings({ autoScroll: false }).autoScroll).toBe(false)
    expect(readScrollSettings({ autoScroll: 0 }).autoScroll).toBe(true)
    expect(readScrollSettings({ autoScroll: 'false' }).autoScroll).toBe(true)
  })

  /** 验证合法正数速度原样返回。 */
  it('合法速度原样取回', () => {
    expect(readScrollSettings({ scrollSpeed: 8 }).scrollSpeed).toBe(8)
    expect(readScrollSettings({ scrollSpeed: 0.5 }).scrollSpeed).toBe(0.5)
  })

  /** 验证零、负数及非有限数值速度均回落为默认值。 */
  it('非正与非数的速度都回落', () => {
    expect(readScrollSettings({ scrollSpeed: 0 }).scrollSpeed).toBe(
      DEFAULT_SCROLL_SPEED,
    )
    expect(readScrollSettings({ scrollSpeed: -5 }).scrollSpeed).toBe(
      DEFAULT_SCROLL_SPEED,
    )
    expect(readScrollSettings({ scrollSpeed: '8' }).scrollSpeed).toBe(
      DEFAULT_SCROLL_SPEED,
    )
    expect(
      readScrollSettings({ scrollSpeed: Number.POSITIVE_INFINITY }).scrollSpeed,
    ).toBe(DEFAULT_SCROLL_SPEED)
  })

  /** 验证支持传入自定义默认回落速度。 */
  it('回落速度可以由模块自己定', () => {
    expect(readScrollSettings({}, 12).scrollSpeed).toBe(12)
    expect(readScrollSettings({ scrollSpeed: -1 }, 12).scrollSpeed).toBe(12)
  })
})

/** 校验自动滚动配置字段定义生成行为。 */
describe('scrollConfigFields', () => {
  /** 验证生成的开关与速度字段键名、显隐依赖及默认值。 */
  it('两个字段，速度依赖开关', () => {
    const fields = scrollConfigFields()

    expect(fields.map((field) => field.key)).toEqual([
      'autoScroll',
      'scrollSpeed',
    ])
    expect(fields[1]?.when).toEqual({ key: 'autoScroll', in: [true] })
    expect(fields[1]?.default).toBe(DEFAULT_SCROLL_SPEED)
  })

  /** 验证速度字段默认值可按参数覆盖。 */
  it('缺省速度可改', () => {
    expect(scrollConfigFields(9)[1]?.default).toBe(9)
  })

  /** 验证默认分组名称为滚动。 */
  it('缺省分段是「滚动」', () => {
    for (const field of scrollConfigFields()) {
      expect(field.group).toBe('滚动')
    }
  })

  /** 验证分组名称为空字符串时不输出 group 属性。 */
  it('分段名传空串时字段上根本没有这个键', () => {
    for (const field of scrollConfigFields(3, '')) {
      expect('group' in field).toBe(false)
    }
  })

  /** 验证自动滚动开关默认值为开启。 */
  it('开关缺省是开着的，与读取侧一致', () => {
    expect(scrollConfigFields()[0]?.default).toBe(true)
  })
})
