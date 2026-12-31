/**
 * @fileoverview 大屏网格空态在无数据、无权限与搜索无结果场景下的文案与入口契约测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import DashboardGridEmpty from '@/pages/Home/components/DashboardGridEmpty.vue'
import { useAuthStore } from '@/stores/auth'

/**
 * 写入指定权限集合的登录态用户信息。
 * @param codes 授予的权限码列表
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
 * 挂载大屏网格空态组件。
 * @param props 空态组件的搜索词与管理权限属性
 */
function render(props: { search: string; canManage: boolean }): VueWrapper {
  return mount(DashboardGridEmpty, { props })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

/** 验证无大屏数据且有管理权限时的空态展示与事件派发。 */
describe('暂无大屏', () => {
  beforeEach(() => {
    signIn([PERMISSION_CODES.dashboardManage])
  })

  /** 验证空态同时展示新建与导入入口按钮。 */
  it('把新建与导入两个入口摆在空态里', () => {
    const wrapper = render({ search: '', canManage: true })

    expect(wrapper.find('[data-test="empty-create-dashboard"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="empty-import-dashboard"]').exists()).toBe(
      true,
    )
  })

  /** 验证点击新建与导入按钮分别派发 create 与 import 事件。 */
  it('点新建抛 create，点导入抛 import', async () => {
    const wrapper = render({ search: '', canManage: true })

    await wrapper.get('[data-test="empty-create-dashboard"]').trigger('click')
    await wrapper.get('[data-test="empty-import-dashboard"]').trigger('click')

    expect(wrapper.emitted('create')).toHaveLength(1)
    expect(wrapper.emitted('import')).toHaveLength(1)
  })

  /** 验证空态文案随建屏权限在引导与解释之间切换。 */
  it('有建屏权限时文案是引导，没有时是解释', () => {
    const guided = render({ search: '', canManage: true }).text()

    expect(guided).toContain('使用模板')
    expect(render({ search: '', canManage: false }).text()).toContain(
      '联系管理员',
    )
  })
})

/** 验证缺少建屏权限时的空态入口隐藏行为。 */
describe('没有建屏权限', () => {
  beforeEach(() => {
    signIn([PERMISSION_CODES.dashboardView])
  })

  /** 验证无建屏权限时不渲染新建与导入入口。 */
  it('两个入口都不渲染——画出来也是点进去被弹回', () => {
    const wrapper = render({ search: '', canManage: false })

    expect(wrapper.find('[data-test="empty-create-dashboard"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="empty-import-dashboard"]').exists()).toBe(
      false,
    )
  })
})

/** 验证搜索无匹配结果时的回显与操作入口隐藏行为。 */
describe('搜不到', () => {
  beforeEach(() => {
    signIn([PERMISSION_CODES.dashboardManage])
  })

  /** 验证无搜索结果时回显当前搜索词。 */
  it('把搜索词回显出来，用户才知道是这个词没命中', () => {
    expect(render({ search: '总览', canManage: true }).text()).toContain('总览')
  })

  /** 验证无搜索结果时不展示新建与导入入口。 */
  it('搜不到时不给新建与导入入口', () => {
    const wrapper = render({ search: '总览', canManage: true })

    expect(wrapper.find('[data-test="empty-create-dashboard"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="empty-import-dashboard"]').exists()).toBe(
      false,
    )
  })

  /** 验证仅包含空白字符的搜索词按无大屏空态处理。 */
  it('只有空白的搜索词不算在搜索', () => {
    expect(render({ search: '   ', canManage: true }).text()).toContain(
      '暂无大屏',
    )
  })
})
