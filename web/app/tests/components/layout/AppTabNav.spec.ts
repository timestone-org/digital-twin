/** @fileoverview 页内分区页签的链接语义、可访问名称与当前页标记测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'

import AppTabNav from '@/components/layout/AppTabNav.vue'
import type { AppTabItem } from '@/components/layout'

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/system/users' }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

// 示例页签配置列表
const ITEMS: AppTabItem[] = [
  { key: 'users', label: '用户', icon: 'users', to: '/system/users' },
  { key: 'roles', label: '角色', icon: 'shield-check', to: '/system/roles' },
]

/**
 * 挂载页签导航组件。
 * @param items 待渲染的页签配置列表
 */
function nav(items: AppTabItem[] = ITEMS) {
  return mount(AppTabNav, { props: { items, label: '系统管理' } })
}

enableAutoUnmount(afterEach)

/** 页签导航语义、可访问性与视觉样式测试。 */
describe('页签是导航', () => {
  /** 验证页签渲染为标准超链接并指向对应路径。 */
  it('⚠ 渲染成 `<a>` 而不是按钮：中键新开与复制链接都该照常可用', () => {
    const links = nav().findAll('a')
    expect(links).toHaveLength(2)
    expect(links[0]?.attributes('href')).toBe('/system/users')
  })

  /** 验证导航容器提供无障碍名称。 */
  it('整条页签有名字，读屏才分得清页面上的多个 nav', () => {
    expect(nav().find('nav').attributes('aria-label')).toBe('系统管理')
  })

  /** 验证仅当前路由对应页签标记当前页属性。 */
  it('当前页签标 aria-current，别的不标', () => {
    const links = nav().findAll('a')
    expect(links[0]?.attributes('aria-current')).toBe('page')
    expect(links[1]?.attributes('aria-current')).toBeUndefined()
  })

  /** 验证页签链接使用中等字重样式。 */
  it('与页内切换控件共用中等字重', () => {
    for (const link of nav().findAll('a')) {
      expect(link.classes()).toContain('font-medium')
    }
  })

  /** 验证每个页签同时渲染图标与文本标签。 */
  it('每个页签都带图标与文字', () => {
    const wrapper = nav()
    expect(wrapper.findAll('svg')).toHaveLength(2)
    expect(wrapper.text()).toContain('用户')
    expect(wrapper.text()).toContain('角色')
  })
})

/** 空页签列表渲染测试。 */
describe('一个页签都没有时', () => {
  /** 验证页签为空时不渲染导航容器。 */
  it('⚠ 整条不渲染——空的 nav 会在页面上留一条没来由的分隔线', () => {
    expect(nav([]).find('nav').exists()).toBe(false)
  })
})
