/**
 * @fileoverview 工作台工具条组件的搜索清空、操作入口权限与项目摘要展示契约测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import type { ProjectSummary } from '@/api/dashboardWire'
import WorkbenchToolbar from '@/pages/Home/components/WorkbenchToolbar.vue'
import { useAuthStore } from '@/stores/auth'

// 测试用项目摘要数据
const PROJECT: ProjectSummary = {
  id: 'p-1',
  name: 'A 园区',
  description: '园区能源',
  themeJson: {},
  brandJson: {},
  dashboardCount: 3,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

/**
 * 注入测试用户的登录状态与权限列表。
 * @param codes 赋予的权限编码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

/**
 * 挂载工作台工具条组件。
 * @param search 当前搜索关键词
 */
function render(search = ''): VueWrapper {
  return mount(WorkbenchToolbar, {
    props: { project: PROJECT, total: 3, listed: 3, search },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn([
    PERMISSION_CODES.dashboardView,
    PERMISSION_CODES.dashboardEdit,
    PERMISSION_CODES.dashboardManage,
  ])
})

/** 验证搜索框与清空按钮交互。 */
describe('搜索框', () => {
  /** 验证存在搜索词时显示清空按钮并可清空搜索词。 */
  it('有搜索词时才出清空键，点了把词清成空串', async () => {
    const wrapper = render('总览')

    await wrapper.get('[data-test="clear-search"]').trigger('click')

    expect(wrapper.emitted('update:search')).toEqual([['']])
  })

  /** 验证无搜索词时不显示清空按钮。 */
  it('没有搜索词时不画清空键', () => {
    expect(render('').find('[data-test="clear-search"]').exists()).toBe(false)
  })
})

/** 验证设置、导入与新建大屏操作入口及权限控制。 */
describe('三个入口', () => {
  /** 验证点击设置、导入与新建大屏分别触发对应事件。 */
  it('设置 / 导入 / 新建大屏各自抛自己的事件', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="open-project-settings"]').trigger('click')
    await wrapper.get('[data-test="open-import"]').trigger('click')
    await wrapper.get('[data-test="open-new-dashboard"]').trigger('click')

    expect(wrapper.emitted('settings')).toHaveLength(1)
    expect(wrapper.emitted('import')).toHaveLength(1)
    expect(wrapper.emitted('create')).toHaveLength(1)
  })

  /** 验证仅具查看权限时隐藏新建与导入入口。 */
  it('只有读权限时建屏与导入两个入口都不渲染', () => {
    setActivePinia(createPinia())
    signIn([PERMISSION_CODES.dashboardView])
    const wrapper = render()

    expect(wrapper.find('[data-test="open-import"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="open-new-dashboard"]').exists()).toBe(
      false,
    )
  })
})

/** 验证工具条项目摘要信息展示。 */
describe('项目摘要', () => {
  /** 验证头部展示项目名称与描述。 */
  it('项目名与描述都出现在头部', () => {
    const text = render().text()

    expect(text).toContain('A 园区')
    expect(text).toContain('园区能源')
  })
})
