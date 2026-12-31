/** @fileoverview 验证连接轨染色取色在未配置、档位命中、异常回落与渐变混色场景下的契约。 */
import { normalizeTwinConfig, type TwinPart } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { partToneCss } from '../src/partToneCss'

/**
 * 构造归一化后的测试部件配置。
 * @param over 需要覆盖的部件配置项
 */
function partOf(over: Record<string, unknown>): TwinPart {
  const part = normalizeTwinConfig({ parts: [{ id: 'p1', ...over }] }).parts[0]
  if (part === undefined) throw new Error('造不出部件')
  return part
}

// 测试用分段染色配置
const STOPS = {
  mode: 'stops',
  stops: [
    { match: 'range', from: 0, to: 60, color: '--state-success' },
    { match: 'range', from: 60, to: 200, color: '#ff4d4f' },
  ],
  fallback: '--state-offline',
}

/** 验证连接轨染色表达式的生成与回落规则。 */
describe('连接轨取色', () => {
  /** 验证未配置状态染色时返回空字符串。 */
  it('没配状态染色给空串，由调用方退回发丝色', () => {
    expect(partToneCss(partOf({}), { p1: { value: 42 } })).toBe('')
  })

  /** 验证 token 配色包装为 var() 且 hex 颜色原样返回。 */
  it('token 包一层 var()，hex 原样给', () => {
    const part = partOf({ tint: STOPS })

    expect(partToneCss(part, { p1: { value: 30 } })).toBe(
      'var(--state-success)',
    )
    expect(partToneCss(part, { p1: { value: 90 } })).toBe('#ff4d4f')
  })

  /** 验证缺少实时读数时返回回落色。 */
  it('取不到数时走回落色', () => {
    expect(partToneCss(partOf({ tint: STOPS }), {})).toBe(
      'var(--state-offline)',
    )
  })

  /** 验证未命中任何档位时返回回落色。 */
  it('一档都没命中也走回落色', () => {
    expect(partToneCss(partOf({ tint: STOPS }), { p1: { value: 900 } })).toBe(
      'var(--state-offline)',
    )
  })

  /** 验证渐变染色输出 CSS color-mix 表达式。 */
  it('渐变档交给 CSS 混，不在这里算 hex', () => {
    const part = partOf({
      tint: {
        mode: 'gradient',
        gradient: {
          min: 0,
          max: 100,
          from: '--state-success',
          to: '--state-danger',
        },
      },
    })

    expect(partToneCss(part, { p1: { value: 25 } })).toBe(
      'color-mix(in srgb, var(--state-danger) 25%, var(--state-success))',
    )
  })

  /** 验证 pending、error 或陈旧状态均返回回落色。 */
  it('pending、error 或 isStale 时走回落色，不继续显示过期档位色', () => {
    const part = partOf({ tint: STOPS })

    expect(partToneCss(part, { p1: { value: 30, state: 'pending' } })).toBe(
      'var(--state-offline)',
    )
    expect(partToneCss(part, { p1: { value: 30, state: 'error' } })).toBe(
      'var(--state-offline)',
    )
    expect(
      partToneCss(part, { p1: { value: 30, state: 'ok', isStale: true } }),
    ).toBe('var(--state-offline)')
  })
})
