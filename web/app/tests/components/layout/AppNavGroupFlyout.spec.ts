/** @fileoverview 折叠态导航分组触发器与飞出面板的交互及无障碍属性测试。 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import AppNavGroupFlyout from '@/components/layout/AppNavGroupFlyout.vue'
import type { NavItem } from '@/components/layout/navItems'

vi.mock('vue-router', () => ({
  RouterLink: {
    props: ['to'],
    template: '<a :href="to"><slot /></a>',
  },
}))

// 示例系统管理导航分组
const SYSTEM: NavItem = {
  key: 'system',
  label: '系统管理',
  icon: 'settings',
  children: [
    { key: 'users', label: '用户管理', icon: 'users', to: '/system/users' },
  ],
}

/**
 * 挂载折叠态导航分组组件。
 * @param currentPath 当前路由路径
 */
function render(currentPath: string) {
  return mount(AppNavGroupFlyout, { props: { item: SYSTEM, currentPath } })
}

/** 折叠态导航分组组件测试。 */
describe('AppNavGroupFlyout', () => {
  /** 验证路由位于组内或离开时触发键按压态随之切换。 */
  it('路由在组内时图标键是按压态，离开后弹起', async () => {
    const wrapper = render('/system/users')
    const trigger = wrapper.get('button[aria-label="系统管理"]')
    expect(trigger.attributes('aria-pressed')).toBe('true')
    expect(trigger.classes()).toContain('dt-btn--soft')

    await wrapper.setProps({ currentPath: '/' })
    expect(trigger.attributes('aria-pressed')).toBe('false')
    expect(trigger.classes()).toContain('dt-btn--ghost')
  })

  /** 验证指针悬停与移出时飞出面板显隐与无障碍属性同步变化。 */
  it('悬停飞出、移出收回，aria-hidden 与显隐同源', async () => {
    const wrapper = render('/')
    const flyout = wrapper.get('.nav-flyout')
    expect(flyout.attributes('aria-hidden')).toBe('true')

    await wrapper.trigger('mouseenter')
    expect(flyout.classes()).toContain('is-open')
    expect(flyout.attributes('aria-hidden')).toBe('false')

    await wrapper.trigger('mouseleave')
    expect(flyout.classes()).not.toContain('is-open')
    expect(flyout.attributes('aria-hidden')).toBe('true')
  })

  /** 验证当前子页链接标记当前页无障碍属性。 */
  it('当前子页的链接标 aria-current="page"，其余不落', () => {
    const wrapper = render('/system/users')
    const link = wrapper.get('a[href="/system/users"]')
    expect(link.attributes('aria-current')).toBe('page')
  })

  /** 验证子项路径互为前缀时仅标记最长匹配的子项。 */
  it('子项目标互为前缀时只有一个标 aria-current', () => {
    const wrapper = mount(AppNavGroupFlyout, {
      props: {
        item: {
          key: 'knowledge',
          label: '知识库',
          icon: 'search',
          children: [
            {
              key: 'manage',
              label: '管理',
              icon: 'folder-open',
              to: '/knowledge',
            },
            {
              key: 'chat',
              label: '对话',
              icon: 'sparkles',
              to: '/knowledge/chat',
            },
          ],
        },
        currentPath: '/knowledge/chat',
      },
    })
    const current = wrapper
      .findAll('a')
      .filter((link) => link.attributes('aria-current') === 'page')
    expect(current.map((link) => link.attributes('href'))).toEqual([
      '/knowledge/chat',
    ])
  })
})
