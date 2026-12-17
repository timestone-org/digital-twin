/** @fileoverview 路由规则页的快捷筛选（启停状态、HTTP 方法、规则来源与重置）。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RouteRule } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import * as admin from '@/api/admin'
import RouteRulesPage from '@/pages/System/RouteRules/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/route-rules', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

function rule(over: Partial<RouteRule> = {}): RouteRule {
  return {
    id: 'r1',
    path_pattern: '/api/v1/dashboards',
    http_method: 'GET',
    permission_codes: ['dashboard:view'],
    match_mode: 'any',
    priority: 100,
    is_enabled: true,
    is_builtin: true,
    description: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  }
}

const RULES: RouteRule[] = [
  rule({
    id: 'r1',
    http_method: 'GET',
    path_pattern: '/api/v1/dashboards',
    is_builtin: true,
  }),
  rule({
    id: 'r2',
    http_method: 'POST',
    path_pattern: '/api/v1/custom-hooks',
    is_builtin: false,
  }),
]

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: ['route_rule:view', 'route_rule:manage'],
    direct_permissions: [],
    permissions: ['route_rule:view', 'route_rule:manage'],
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('RouteRules 快捷筛选', () => {
  it('支持按启停状态服务端筛选、按 HTTP 方法与来源页内筛选及一键重置', async () => {
    const listSpy = vi.spyOn(admin, 'listRouteRules').mockResolvedValue({
      items: RULES,
      page: 1,
      size: 20,
      total: RULES.length,
    })

    const wrapper = mount(RouteRulesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('/api/v1/dashboards')
    expect(wrapper.text()).toContain('/api/v1/custom-hooks')

    const selects = wrapper.findAllComponents(DtSelect)
    const statusSelect = selects.find((s) =>
      s.find('[aria-label="按启停状态筛选"]').exists(),
    )
    const methodSelect = selects.find((s) =>
      s.find('[aria-label="按 HTTP 方法筛选"]').exists(),
    )
    const originSelect = selects.find((s) =>
      s.find('[aria-label="按规则来源筛选"]').exists(),
    )
    expect(statusSelect).toBeDefined()
    expect(methodSelect).toBeDefined()
    expect(originSelect).toBeDefined()

    // 启停状态发往服务端
    statusSelect?.vm.$emit('update:modelValue', 'enabled')
    await flushPromises()
    expect(listSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ is_enabled: true }),
    )

    // HTTP 方法页内筛选
    methodSelect?.vm.$emit('update:modelValue', 'POST')
    await flushPromises()
    expect(wrapper.text()).toContain('/api/v1/custom-hooks')
    expect(wrapper.text()).not.toContain('/api/v1/dashboards')
    expect(wrapper.text()).toContain('本页匹配 1 / 2 条')

    // 来源页内筛选：自定义规则保留 POST 项，内置规则匹配 0 条
    originSelect?.vm.$emit('update:modelValue', 'custom')
    await flushPromises()
    expect(wrapper.text()).toContain('本页匹配 1 / 2 条')

    originSelect?.vm.$emit('update:modelValue', 'builtin')
    await flushPromises()
    expect(wrapper.text()).toContain('本页匹配 0 / 2 条')

    // 重置筛选恢复全量
    await wrapper.get('[data-test="route-rules-reset"]').trigger('click')
    await flushPromises()
    expect(listSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ is_enabled: undefined }),
    )
    expect(wrapper.text()).toContain('/api/v1/dashboards')
    expect(wrapper.text()).toContain('/api/v1/custom-hooks')
  })
})
