/** @fileoverview 前端路由规则路径归一化、匹配优先级与访问判定逻辑测试。 */
import { describe, expect, it } from 'vitest'
import type { RouteRule } from '@dt/contracts'

import {
  decide,
  findRule,
  normalizePath,
} from '@/pages/System/RouteRules/scripts/matcher'

/**
 * 构造路由规则测试数据。
 *
 * @param over 需要覆盖的规则字段。
 */
function rule(over: Partial<RouteRule>): RouteRule {
  return {
    id: over.path_pattern ?? 'r',
    path_pattern: '/x',
    http_method: '*',
    permission_codes: [],
    match_mode: 'all',
    priority: 0,
    is_enabled: true,
    is_builtin: false,
    description: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

/** 路径归一化测试。 */
describe('normalizePath', () => {
  /** 验证不同输入路径的归一化结果。 */
  it.each([
    ['/a/b?x=1', '/a/b'],
    ['/a/b/', '/a/b'],
    ['/', '/'],
    ['', '/'],
    ['/a#frag', '/a'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizePath(raw)).toBe(expected)
  })
})

/** 路由规则匹配测试。 */
describe('findRule', () => {
  /** 验证通配符支持跨斜杠匹配多级路径。 */
  it('* 跨斜杠匹配', () => {
    const rules = [
      rule({ path_pattern: '/api/v1/auth/users*', http_method: 'GET' }),
    ]
    expect(
      findRule(rules, '/api/v1/auth/users/1/permissions', 'GET'),
    ).not.toBeNull()
  })

  /** 验证高优先级规则优先命中。 */
  it('高优先级胜出，哪怕它更宽', () => {
    const rules = [
      rule({ path_pattern: '/u/*', priority: 10, permission_codes: ['a'] }),
      rule({ path_pattern: '/u/me*', priority: 99 }),
    ]
    expect(findRule(rules, '/u/me', 'GET')?.priority).toBe(99)
  })

  /** 验证相同优先级下模式更长的规则优先命中。 */
  it('同 priority 时模式更长的先命中', () => {
    const rules = [
      rule({ path_pattern: '/a*', priority: 5 }),
      rule({ path_pattern: '/a/b*', priority: 5 }),
    ]
    expect(findRule(rules, '/a/b', 'GET')?.path_pattern).toBe('/a/b*')
  })

  /** 验证 HTTP 方法不匹配时不会命中规则。 */
  it('方法不符不命中', () => {
    const rules = [rule({ path_pattern: '/x', http_method: 'POST' })]
    expect(findRule(rules, '/x', 'GET')).toBeNull()
  })

  /** 验证已停用的规则不参与匹配。 */
  it('停用的规则不参与判定', () => {
    const rules = [rule({ path_pattern: '/x', is_enabled: false })]
    expect(findRule(rules, '/x', 'GET')).toBeNull()
  })

  /** 验证路径模式中的正则元字符按字面量匹配。 */
  it('模式里的正则元字符按字面量处理', () => {
    const rules = [rule({ path_pattern: '/a.b' })]
    expect(findRule(rules, '/axb', 'GET')).toBeNull()
    expect(findRule(rules, '/a.b', 'GET')).not.toBeNull()
  })
})

/** 路由访问判定测试。 */
describe('decide', () => {
  /** 验证无命中规则时返回拒绝结果。 */
  it('无规则一律拒绝', () => {
    expect(decide([], '/x', 'GET', new Set(['a'])).outcome).toBe('no_rule')
  })

  /** 验证首条命中规则决定最终判定结果。 */
  it('首条命中即终局，不再找更宽松的规则', () => {
    const rules = [
      rule({
        path_pattern: '/x/secret',
        priority: 50,
        permission_codes: ['admin'],
      }),
      rule({ path_pattern: '/x/*', priority: 10 }),
    ]
    expect(decide(rules, '/x/secret', 'GET', new Set()).outcome).toBe(
      'insufficient',
    )
  })

  /** 验证空权限码规则对已登录用户放行。 */
  it('空码放行任意已登录用户', () => {
    const rules = [rule({ path_pattern: '/open' })]
    expect(decide(rules, '/open', 'GET', new Set()).outcome).toBe('granted')
  })

  /** 验证全匹配模式要求同时持有全部权限码。 */
  it('all 要求全部持有', () => {
    const rules = [rule({ path_pattern: '/x', permission_codes: ['a', 'b'] })]
    expect(decide(rules, '/x', 'GET', new Set(['a'])).outcome).toBe(
      'insufficient',
    )
    expect(decide(rules, '/x', 'GET', new Set(['a', 'b'])).outcome).toBe(
      'granted',
    )
  })

  /** 验证任一匹配模式满足单个权限码即可放行。 */
  it('any 命中其一即可', () => {
    const rules = [
      rule({
        path_pattern: '/x',
        permission_codes: ['a', 'b'],
        match_mode: 'any',
      }),
    ]
    expect(decide(rules, '/x', 'GET', new Set(['b'])).outcome).toBe('granted')
  })
})

/** 路径通配符与后端匹配规则一致性测试。 */
describe('glob 与后端 fnmatch 的一致性', () => {
  const CASES: ReadonlyArray<[string, string, boolean]> = [
    ['/api/v1/[ab]/x', '/api/v1/a/x', true],
    ['/api/v1/[ab]/x', '/api/v1/c/x', false],
    ['/api/v1/u[0-9]', '/api/v1/u5', true],
    ['/api/v1/u[0-9]', '/api/v1/ux', false],
    ['/api/v1/[!a]/x', '/api/v1/b/x', true],
    ['/api/v1/[!a]/x', '/api/v1/a/x', false],
    ['/api/v1/u?', '/api/v1/u5', true],
    ['/api/v1/u?', '/api/v1/u55', false],
    ['/api/v1/[abc', '/api/v1/[abc', true],
    ['/api/v1/*', '/api/v1/auth/users', true],
  ]

  /** 验证通配符模式与预期匹配结果一致。 */
  it.each(CASES)('%s vs %s', (pattern, path, expected) => {
    const target = rule({ path_pattern: pattern, permission_codes: [] })
    const hit = findRule([target], path, 'GET')
    expect(hit !== null).toBe(expected)
  })
})
