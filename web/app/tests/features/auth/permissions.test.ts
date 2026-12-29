/**
 * @fileoverview 验证权限集合的全匹配、任一匹配与入口放行判定行为。
 */
import { describe, expect, it } from 'vitest'

import { hasAll, hasAny, isAllowed } from '@/features/auth/permissions'

const held = new Set(['user:view', 'user:manage']) // 测试持有的权限码集合

/** 校验全量权限匹配判定行为。 */
describe('hasAll', () => {
  /** 验证持有全部所需权限时判定通过。 */
  it('持有全部时为真', () => {
    expect(hasAll(held, ['user:view', 'user:manage'])).toBe(true)
  })

  /** 验证缺少任一所需权限时判定不通过。 */
  it('缺一个即为假', () => {
    expect(hasAll(held, ['user:view', 'user:delete'])).toBe(false)
  })

  /** 验证无权限需求时判定通过。 */
  it('空需求视为满足', () => {
    expect(hasAll(held, [])).toBe(true)
  })
})

/** 校验任一权限匹配判定行为。 */
describe('hasAny', () => {
  /** 验证持有任一所需权限时判定通过。 */
  it('命中其一即为真', () => {
    expect(hasAny(held, ['user:delete', 'user:view'])).toBe(true)
  })

  /** 验证未持有任何所需权限时判定不通过。 */
  it('一个都不命中为假', () => {
    expect(hasAny(held, ['role:manage'])).toBe(false)
  })

  /** 验证无权限需求时判定不通过。 */
  it('空需求视为不满足', () => {
    expect(hasAny(held, [])).toBe(false)
  })
})

/** 校验入口放行综合判定行为。 */
describe('isAllowed', () => {
  /** 验证无权限需求的入口在任意权限集下均放行。 */
  it('无需求的入口一律放行', () => {
    expect(isAllowed(new Set(), [])).toBe(true)
  })

  /** 验证未指定匹配模式时默认要求持有全部权限。 */
  it('默认按 all 判定', () => {
    expect(isAllowed(held, ['user:view', 'role:manage'])).toBe(false)
  })

  /** 验证任一匹配模式下命中一项所需权限即放行。 */
  it('显式 any 时命中其一即可', () => {
    expect(isAllowed(held, ['user:view', 'role:manage'], 'any')).toBe(true)
  })

  /** 验证空权限集无法通过存在权限需求的入口判定。 */
  it('空权限集不会误放行有需求的入口', () => {
    expect(isAllowed(new Set(), ['user:view'])).toBe(false)
    expect(isAllowed(new Set(), ['user:view'], 'any')).toBe(false)
  })
})
