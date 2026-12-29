/**
 * @fileoverview 验证令牌过期时间解析与过期判定行为。
 */
import { describe, expect, it } from 'vitest'

import { isTokenExpired, readTokenExpiry } from '@/features/auth/jwt'

/**
 * 构造仅包含指定载荷的测试令牌。
 * @param payload 令牌载荷值
 */
function fakeToken(payload: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  const binary = String.fromCharCode(...bytes)
  const encoded = btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `header.${encoded}.signature`
}

const NOW_MS = 1_800_000_000_000 // 测试基准时间戳

/** 校验令牌过期时间读取行为。 */
describe('readTokenExpiry', () => {
  /** 验证有效载荷中的数值型过期时间可被正确读取。 */
  it('取得数字型 exp', () => {
    expect(readTokenExpiry(fakeToken({ exp: 123 }))).toBe(123)
  })

  /** 验证载荷缺少过期时间字段时返回空值。 */
  it('载荷里没有 exp 时返回 null', () => {
    expect(readTokenExpiry(fakeToken({ sub: 'u1' }))).toBeNull()
  })

  /** 验证载荷不是对象或为 null 时返回空值。 */
  it('载荷为 null 或原始值时返回 null', () => {
    expect(readTokenExpiry(fakeToken(null))).toBeNull()
    expect(readTokenExpiry(fakeToken('plain-text'))).toBeNull()
  })

  /** 验证过期时间字段非数值时返回空值。 */
  it('exp 不是数字时返回 null', () => {
    expect(readTokenExpiry(fakeToken({ exp: '123' }))).toBeNull()
  })

  /** 验证令牌格式不符合预期时返回空值。 */
  it('段数不足时返回 null', () => {
    expect(readTokenExpiry('not-a-jwt')).toBeNull()
  })

  /** 验证载荷无法解析时返回空值。 */
  it('载荷不是合法 base64 JSON 时返回 null', () => {
    expect(readTokenExpiry('a.!!!.c')).toBeNull()
  })

  /** 验证包含非 ASCII 字符的载荷可正确解析过期时间。 */
  it('中文载荷能正确解码', () => {
    expect(readTokenExpiry(fakeToken({ exp: 9, name: '张三' }))).toBe(9)
  })
})

/** 校验令牌过期状态判定行为。 */
describe('isTokenExpired', () => {
  /** 验证空值或空字符串令牌均判定为已过期。 */
  it('无令牌视为过期', () => {
    expect(isTokenExpired(null, 0, NOW_MS)).toBe(true)
    expect(isTokenExpired('', 0, NOW_MS)).toBe(true)
  })

  /** 验证过期时间晚于当前时间的令牌判定为未过期。 */
  it('未到期为假', () => {
    const token = fakeToken({ exp: NOW_MS / 1000 + 600 })
    expect(isTokenExpired(token, 0, NOW_MS)).toBe(false)
  })

  /** 验证省略可选参数时按零缓冲与当前时间判定过期状态。 */
  it('默认参数按当前时间判定已过期令牌', () => {
    const expired = fakeToken({ exp: 1 })
    expect(isTokenExpired(expired)).toBe(true)
  })

  /** 验证过期时间早于当前时间的令牌判定为已过期。 */
  it('已到期为真', () => {
    const token = fakeToken({ exp: NOW_MS / 1000 - 1 })
    expect(isTokenExpired(token, 0, NOW_MS)).toBe(true)
  })

  /** 验证提前量参数会缩短令牌的有效判定窗口。 */
  it('提前量会让临近到期的令牌提前判过期', () => {
    const token = fakeToken({ exp: NOW_MS / 1000 + 30 })
    expect(isTokenExpired(token, 0, NOW_MS)).toBe(false)
    expect(isTokenExpired(token, 60, NOW_MS)).toBe(true)
  })

  /** 验证无法解析过期时间的令牌不判定为已过期。 */
  it('解不出 exp 时不判过期，交给被动 401 兜底', () => {
    expect(isTokenExpired('opaque-token', 60, NOW_MS)).toBe(false)
  })
})
