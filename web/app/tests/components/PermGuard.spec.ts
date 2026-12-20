/**
 * @fileoverview PermGuard 权限守卫组件渲染与提示行为测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import { useAuthStore } from '@/stores/auth'
import PermGuard from '@/components/PermGuard.vue'

/**
 * 挂载权限守卫组件并返回包装器。
 * @param codes 所需权限码列表
 * @param mode 权限匹配模式
 */
function mountGuard(codes: string[], mode?: 'all' | 'any') {
  return mount(PermGuard, {
    props: mode ? { codes, mode } : { codes },
    slots: { default: '<b class="ok">内容</b>', fallback: '<i class="no"/>' },
  })
}

/**
 * 为当前认证状态设置权限码列表。
 * @param codes 授予的权限码列表
 */
function grant(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = { permissions: codes } as never
}

beforeEach(() => {
  setActivePinia(createPinia())
})

/** PermGuard 基础权限控制测试。 */
describe('PermGuard', () => {
  /** 验证拥有权限时渲染默认插槽内容。 */
  it('有权限时渲染默认插槽', () => {
    grant(['user:view'])
    expect(mountGuard(['user:view']).find('.ok').exists()).toBe(true)
  })

  /** 验证无权限时默认插槽不渲染到 DOM。 */
  it('无权限时默认插槽完全不进 DOM', () => {
    grant([])
    const wrapper = mountGuard(['user:view'])
    expect(wrapper.find('.ok').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('内容')
  })

  /** 验证无权限时渲染备用插槽内容。 */
  it('无权限时渲染 fallback 插槽', () => {
    grant([])
    expect(mountGuard(['user:view']).find('.no').exists()).toBe(true)
  })

  /** 验证 all 模式要求持有全部权限码。 */
  it('all 模式要求全部持有', () => {
    grant(['user:view'])
    const wrapper = mountGuard(['user:view', 'role:manage'])
    expect(wrapper.find('.ok').exists()).toBe(false)
  })

  /** 验证 any 模式满足任意一个权限码即可渲染。 */
  it('any 模式命中其一即可', () => {
    grant(['user:view'])
    const wrapper = mountGuard(['user:view', 'role:manage'], 'any')
    expect(wrapper.find('.ok').exists()).toBe(true)
  })

  /** 验证未登录状态下不渲染默认插槽内容。 */
  it('未登录（无 user）时一律不渲染', () => {
    expect(mountGuard(['user:view']).find('.ok').exists()).toBe(false)
  })
})

/** PermGuard 只读说明模式测试。 */
describe('explain：主入口被藏掉时留一句话', () => {
  /**
   * 挂载开启说明模式的权限守卫组件。
   * @param codes 所需权限码列表
   * @param slots 可选插槽定义映射
   */
  function mountExplain(codes: string[], slots?: Record<string, string>) {
    return mount(PermGuard, {
      props: { codes, explain: true },
      slots: { default: '<b class="ok">内容</b>', ...slots },
    })
  }

  /** 验证拥有权限时不显示只读提示文案。 */
  it('有权限时不多出一句「只读」', () => {
    grant(['user:view'])
    const wrapper = mountExplain(['user:view'])
    expect(wrapper.find('.ok').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('只读')
  })

  /** 验证无权限且开启说明模式时显示只读提示。 */
  it('无权限时留一句，说清是权限不是缺功能', () => {
    grant([])
    const wrapper = mountExplain(['user:view'])
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('只读')
  })

  /** 验证未开启说明模式时不渲染提示文案。 */
  it('不开 explain 就什么都不留：行内小按钮每个都挂一句是纯噪音', () => {
    grant([])
    const wrapper = mount(PermGuard, {
      props: { codes: ['user:view'] },
      slots: { default: '<b class="ok">内容</b>' },
    })
    expect(wrapper.text()).toBe('')
  })

  /** 验证提供自定义备用插槽时优先渲染该插槽。 */
  it('自带 fallback 时按自己的来，不被这句默认文案盖掉', () => {
    grant([])
    const wrapper = mountExplain(['user:view'], {
      fallback: '<i class="own">这台设备由现场负责人维护</i>',
    })
    expect(wrapper.find('.own').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('只读')
  })
})
