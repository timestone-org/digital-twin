/** @fileoverview 路由规则共用展示子组件（方法标签、路径、状态徽标与权限码）测试。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { RouteRule } from '@dt/contracts'

import MethodTag from '@/pages/System/RouteRules/components/MethodTag.vue'
import RuleBadges from '@/pages/System/RouteRules/components/RuleBadges.vue'
import RuleCodes from '@/pages/System/RouteRules/components/RuleCodes.vue'
import RulePattern from '@/pages/System/RouteRules/components/RulePattern.vue'

/**
 * 构造路由规则测试数据。
 *
 * @param over 需要覆盖的规则字段。
 */
function rule(over: Partial<RouteRule> = {}): RouteRule {
  return {
    id: 'x1',
    path_pattern: '/api/v1/auth/sessions*',
    http_method: '*',
    permission_codes: [],
    match_mode: 'all',
    priority: 995,
    is_enabled: true,
    is_builtin: false,
    description: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

/** HTTP 方法标签组件测试。 */
describe('MethodTag', () => {
  /** 验证通配方法保留字面星号并在提示中说明含义。 */
  it('通配方法保留字面 * ，读法挂在 title 上', () => {
    const wrapper = mount(MethodTag, { props: { method: '*' } })
    expect(wrapper.text()).toBe('*')
    expect(wrapper.attributes('title')).toBe('任意方法')
  })

  /** 验证具体 HTTP 方法提示包含请求类型说明。 */
  it('具体方法的 title 说清它是一类请求', () => {
    const wrapper = mount(MethodTag, { props: { method: 'GET' } })
    expect(wrapper.text()).toBe('GET')
    expect(wrapper.attributes('title')).toBe('GET 请求')
  })
})

/** 路由路径模式组件测试。 */
describe('RulePattern', () => {
  /** 验证启用状态路径使用标题色并携带完整提示文本。 */
  it('启用态用标题色', () => {
    const wrapper = mount(RulePattern, { props: { rule: rule() } })
    expect(wrapper.classes()).toContain('text-text-title')
    expect(wrapper.attributes('title')).toBe('/api/v1/auth/sessions*')
  })

  /** 验证停用状态路径使用禁用色样式。 */
  it('停用态只降字色，不叠 opacity', () => {
    const wrapper = mount(RulePattern, {
      props: { rule: rule({ is_enabled: false }) },
    })
    expect(wrapper.classes()).toContain('text-text-disabled')
    expect(wrapper.classes()).not.toContain('opacity-50')
  })
})

/** 路由规则状态徽标组件测试。 */
describe('RuleBadges', () => {
  /** 验证启用与停用状态均展示对应文字标签。 */
  it('状态标签带文字，不靠颜色单独表达', () => {
    expect(mount(RuleBadges, { props: { rule: rule() } }).text()).toContain(
      '已启用',
    )
    expect(
      mount(RuleBadges, {
        props: { rule: rule({ is_enabled: false }) },
      }).text(),
    ).toContain('已停用')
  })

  /** 验证仅在强调模式下放大主状态标签尺寸。 */
  it('只有 emphasis 才把主状态放大到 md', () => {
    const plain = mount(RuleBadges, { props: { rule: rule() } })
    expect(plain.find('.dt-tag--md').exists()).toBe(false)
    const strong = mount(RuleBadges, {
      props: { rule: rule(), emphasis: true },
    })
    expect(strong.find('.dt-tag--md').text()).toBe('已启用')
  })

  /** 验证内置标签仅对内置规则显示且保持小号尺寸。 */
  it('内置标签只对内置规则出现，且恒为 sm', () => {
    expect(mount(RuleBadges, { props: { rule: rule() } }).text()).not.toContain(
      '内置',
    )
    const builtin = mount(RuleBadges, {
      props: { rule: rule({ is_builtin: true }), emphasis: true },
    })
    expect(builtin.text()).toContain('内置')
    expect(builtin.findAll('.dt-tag--md')).toHaveLength(1)
  })
})

/** 路由规则权限码组件测试。 */
describe('RuleCodes', () => {
  /** 验证空权限码集合展示为「任意登录用户」。 */
  it('空码集写成「任意登录用户」而不是留白', () => {
    const wrapper = mount(RuleCodes, { props: { codes: [], mode: 'all' } })
    expect(wrapper.text()).toContain('任意登录用户')
  })

  /** 验证多权限码且为任一匹配模式时展示模式标签。 */
  it('any 且不止一个码时给出读法标签', () => {
    const wrapper = mount(RuleCodes, {
      props: { codes: ['a:view', 'b:view'], mode: 'any' },
    })
    expect(wrapper.text()).toContain('满足其一')
    expect(wrapper.text()).toContain('a:view')
  })

  /** 验证单个权限码时不展示匹配模式标签。 */
  it('只有一个码时不标模式——两种模式结果相同', () => {
    const wrapper = mount(RuleCodes, {
      props: { codes: ['a:view'], mode: 'any' },
    })
    expect(wrapper.text()).not.toContain('满足其一')
  })

  /** 验证全部匹配模式不展示额外模式标签。 */
  it('all 模式不标模式', () => {
    const wrapper = mount(RuleCodes, {
      props: { codes: ['a:view', 'b:view'], mode: 'all' },
    })
    expect(wrapper.text()).not.toContain('满足其一')
  })
})
