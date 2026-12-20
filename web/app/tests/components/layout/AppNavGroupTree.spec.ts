/** @fileoverview 展开态导航分组的开合行为、状态保持及选中态测试。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import AppNavGroupTree from '@/components/layout/AppNavGroupTree.vue'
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
 * 挂载展开态导航分组组件。
 * @param currentPath 当前路由路径
 */
function render(currentPath: string) {
  return mount(AppNavGroupTree, { props: { item: SYSTEM, currentPath } })
}

beforeEach(() => {
  localStorage.clear()
})

/** 展开态导航分组组件测试。 */
describe('AppNavGroupTree', () => {
  /** 验证路由切入组内时分组自动展开。 */
  it('路由切进组内时自动摊开——否则跳进子页面后看不到自己在哪', async () => {
    const wrapper = render('/')
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(false)

    await wrapper.setProps({ currentPath: '/system/users' })
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(true)
  })

  /** 验证路由离开组内时保持分组展开状态。 */
  it('路由离开组内时不强行合上，用户手动摊开的状态还在', async () => {
    const wrapper = render('/system/users')
    await wrapper.setProps({ currentPath: '/' })
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(true)
  })

  /** 验证手动展开的分组在组件重挂后仍保持展开。 */
  it('手动摊开的组在重挂后仍摊开——切页时侧栏整条重挂', async () => {
    const first = render('/')
    await first.get('[aria-controls="nav-group-system"]').trigger('click')
    first.unmount()

    expect(render('/assets').find('a[href="/system/users"]').exists()).toBe(
      true,
    )
  })

  /** 验证手动收起的分组在组件重挂后仍保持收起。 */
  it('手动合上的组在重挂后仍合上', async () => {
    const first = render('/system/users')
    await first.get('[aria-controls="nav-group-system"]').trigger('click')
    first.unmount()

    expect(render('/').find('a[href="/system/users"]').exists()).toBe(false)
  })

  /** 验证曾访问过的分组在离开并重挂后仍保持展开。 */
  it('路由曾落在组内的那组，离开后重挂仍摊开', () => {
    render('/system/users').unmount()
    expect(render('/').find('a[href="/system/users"]').exists()).toBe(true)
  })

  /** 验证收起分组后子链接从文档树中移除。 */
  it('收起后子链接从 DOM 里摘掉，而不是只是看不见', async () => {
    const wrapper = render('/system/users')
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(true)

    await wrapper.get('[aria-controls="nav-group-system"]').trigger('click')
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(false)
  })

  /** 验证路由位于组内或离开时触发键按压态随之切换。 */
  it('路由在组内时触发键是按压态，离开后弹起', async () => {
    const wrapper = render('/system/users')
    const trigger = wrapper.get('[aria-controls="nav-group-system"]')
    expect(trigger.attributes('aria-pressed')).toBe('true')
    expect(trigger.classes()).toContain('dt-btn--soft')

    await wrapper.setProps({ currentPath: '/' })
    expect(trigger.attributes('aria-pressed')).toBe('false')
    expect(trigger.classes()).toContain('dt-btn--ghost')
  })

  /** 验证子项路径互为前缀时仅标记最长匹配的子项。 */
  it('子项目标互为前缀时只有一个标 aria-current', () => {
    const wrapper = mount(AppNavGroupTree, {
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

  /** 验证子项缺少目标路径时默认回退到工作台链接。 */
  it('子项没有目标时退回工作台，而不是渲染一个死链接', async () => {
    const wrapper = mount(AppNavGroupTree, {
      props: {
        item: {
          key: 'x',
          label: '待接入',
          icon: 'settings',
          children: [{ key: 'y', label: '占位', icon: 'home' }],
        },
        currentPath: '/',
      },
    })
    await wrapper.get('[aria-controls="nav-group-x"]').trigger('click')
    expect(wrapper.get('#nav-group-x a').attributes('href')).toBe('/')
  })
})
