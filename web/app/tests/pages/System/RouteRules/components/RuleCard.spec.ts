/** @fileoverview 路由规则卡片组件的判定序号、停用态展示、占位文案及操作事件测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { RouteRule } from '@dt/contracts'

import RuleCard from '@/pages/System/RouteRules/components/RuleCard.vue'
import { useAuthStore } from '@/stores/auth'

/**
 * 构造路由规则测试数据。
 *
 * @param over 需要覆盖的规则字段。
 */
function rule(over: Partial<RouteRule> = {}): RouteRule {
  return {
    id: 'x1',
    path_pattern: '/api/v1/auth/sessions*',
    http_method: 'GET',
    permission_codes: ['user:view'],
    match_mode: 'all',
    priority: 995,
    is_enabled: true,
    is_builtin: false,
    description: '登录/刷新/登出',
    created_at: '',
    updated_at: '',
    ...over,
  }
}

/**
 * 挂载路由规则卡片组件。
 *
 * @param over 需要覆盖的规则字段。
 * @param order 规则在判定链中的序号。
 */
function render(over: Partial<RouteRule> = {}, order = 1) {
  return mount(RuleCard, { props: { rule: rule(over), order } })
}

beforeEach(() => {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = {
    permissions: ['route_rule:view', 'route_rule:manage'],
    role: { name: 'admin' },
  } as never
  auth.accessToken = 'token'
})

/** 路由规则卡片组件测试。 */
describe('RuleCard', () => {
  /** 验证卡片根节点使用专属类名。 */
  it('卡片根挂着本页专属类名——插槽名写错时这条会红', () => {
    expect(render().find('.rule-card').exists()).toBe(true)
  })

  /** 验证卡片判定序号严格按传入顺序参数渲染。 */
  it('判定序只认 order 入参，与卡片摆在哪一列无关', () => {
    expect(render({}, 1).find('.rule-card__step').text()).toBe('#1')
    expect(render({}, 14).find('.rule-card__step').text()).toBe('#14')
  })

  /** 验证判定序号与规则优先级数值分别展示。 */
  it('链节说的是「第几个被检查」，与事实区的优先级分开两处', () => {
    const wrapper = render({ priority: 800 }, 7)
    const step = wrapper.find('.rule-card__step')
    expect(step.text()).toBe('#7')
    expect(step.attributes('title')).toBe('第 7 个被检查')
    expect(wrapper.text()).toContain('优先级')
    expect(wrapper.text()).toContain('800')
  })

  /** 验证停用规则在样式、文字与底色上均体现停用状态。 */
  it('停用态同时走形状、文字、颜色与底色四条通道', () => {
    const wrapper = render({ is_enabled: false })
    const card = wrapper.find('.rule-card')
    expect(card.classes()).toContain('rule-card--off')
    expect(wrapper.text()).toContain('不参与判定')
    expect(wrapper.text()).toContain('已停用')
    expect(card.attributes('style')).toContain('--card-bg')
  })

  /** 验证启用规则不设置自定义卡片底色变量。 */
  it('启用态不改卡片底色变量', () => {
    expect(render().find('.rule-card').attributes('style') ?? '').not.toContain(
      '--card-bg',
    )
  })

  /** 验证缺失描述时渲染默认占位文本。 */
  it('没有描述也占一行，卡与卡的链节间距才均匀', () => {
    const wrapper = render({ description: null })
    expect(wrapper.find('p').text()).toBe('未填写描述')
  })

  /** 验证空权限码集合显示为「任意登录用户」。 */
  it('空码集在卡片里同样写成「任意登录用户」', () => {
    expect(render({ permission_codes: [] }).text()).toContain('任意登录用户')
  })

  /** 验证操作按钮均携带当前规则数据触发对应事件。 */
  it('三个操作事件带着本条规则往上抛', async () => {
    const wrapper = render()
    await wrapper.find('[aria-label="编辑规则"]').trigger('click')
    await wrapper.find('[aria-label="停用"]').trigger('click')
    await wrapper.find('[aria-label="删除规则"]').trigger('click')
    expect(wrapper.emitted('edit')?.[0]).toEqual([rule()])
    expect(wrapper.emitted('toggle-enabled')?.[0]).toEqual([rule()])
    expect(wrapper.emitted('remove')?.[0]).toEqual([rule()])
  })

  /** 验证操作栏自带贴底与顶部分隔线样式。 */
  it('操作区自己承担贴底与分隔线，卡片不再包一层容器', () => {
    const actions = render().find('.rule-card [aria-label="删除规则"]')
    const bar = actions.element.closest('.flex')
    expect(bar?.className).toContain('mt-auto')
    expect(bar?.className).toContain('border-t')
    expect(bar?.className).toContain('justify-end')
  })

  /** 验证无管理权限时隐藏操作栏及分隔线。 */
  it('无权限时操作区连同它的分隔线一起不进 DOM', () => {
    const auth = useAuthStore()
    auth.user = {
      permissions: ['route_rule:view'],
      role: { name: 'viewer' },
    } as never
    const wrapper = render()
    expect(wrapper.find('[aria-label="删除规则"]').exists()).toBe(false)
    expect(wrapper.find('.border-t').exists()).toBe(false)
  })
})
