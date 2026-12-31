/** @fileoverview 运行参数页的跨模块全局搜索与跳转契约。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'
import { useToast } from '@dt/ui'

import * as runtimeApi from '@/api/runtimeParams'
import { runtimeGroups } from '@/config/runtimeGroups'
import RuntimeParamsPage from '@/pages/System/RuntimeParams/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/runtime-params', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

/**
 * 构造运行参数测试项。
 *
 * @param section 参数所属分组标识。
 * @param key 参数键名。
 * @param label 参数展示名称。
 * @param envName 对应的环境变量名。
 */
function param(
  section: RuntimeParamSection,
  key: string,
  label: string,
  envName: string,
): RuntimeParamItem {
  return {
    section,
    key,
    envName,
    writeCode: 'system:manage',
    label,
    hint: `${label}说明`,
    kind: 'int',
    unit: 's',
    step: 1,
    minimum: 1,
    maximum: 3600,
    tier: 'instant',
    danger: null,
    value: 30,
    defaultValue: 30,
    overridden: false,
    updatedBy: null,
    updatedAt: null,
    previousValue: null,
  }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  const perms = runtimeGroups.map((g) => g.permission)
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: [...perms, 'system:manage'],
    direct_permissions: [],
    permissions: [...perms, 'system:manage'],
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  useToast().clear()
  vi.restoreAllMocks()
})

/** 运行参数页跨模块全局搜索测试。 */
describe('RuntimeParams 跨模块全局搜索', () => {
  /** 验证全局搜索跨模块命中并支持点击切换模块与定位参数。 */
  it('按关键词检索全部业务模块参数，点击结果后直接切换模块并定位到该参数', async () => {
    const first = runtimeGroups[0]
    const second = runtimeGroups[1]
    if (!first || !second) throw new Error('runtimeGroups 至少需要两个分组')

    const spy = vi
      .spyOn(runtimeApi, 'listRuntimeParams')
      .mockImplementation((section) => {
        if (section === first.section) {
          return Promise.resolve([
            param(first.section, 'first_timeout', '首组超时', 'FIRST_TIMEOUT'),
          ])
        }
        if (section === second.section) {
          return Promise.resolve([
            param(
              second.section,
              'cross_token_ttl',
              '跨模块令牌有效期',
              'CROSS_TOKEN_TTL',
            ),
          ])
        }
        return Promise.resolve([])
      })

    const wrapper = mount(RuntimeParamsPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(first.section, expect.any(AbortSignal))

    const input = wrapper.get('[data-test="runtime-global-search-input"]')
    await input.setValue('CROSS_TOKEN_TTL')
    await flushPromises()

    const hits = wrapper.findAll('[data-test="runtime-global-hit"]')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.text()).toContain('跨模块令牌有效期')
    expect(hits[0]?.text()).toContain(second.label)

    await hits[0]?.trigger('click')
    await flushPromises()
    expect(
      wrapper.find('[data-test="runtime-global-search-results"]').exists(),
    ).toBe(false)
    expect(wrapper.text()).toContain('跨模块令牌有效期')

    await input.setValue('CROSS_TOKEN_TTL')
    await flushPromises()
    await wrapper.get('[data-test="runtime-global-hit"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('跨模块令牌有效期')

    await input.setValue('NO_SUCH_RUNTIME_PARAM')
    await flushPromises()
    expect(wrapper.text()).toContain('均未找到')
  })

  /** 验证参数列表中环境变量名使用按词断行与下划线断点，避免 720p 下 break-all 硬拆孤字。 */
  it('环境变量名使用 break-words 与 wbr 下划线断点并收紧右侧固定列宽', async () => {
    const first = runtimeGroups[0]
    if (!first) throw new Error('runtimeGroups 至少需要一个分组')
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      param(
        first.section,
        'embedding_dimensions',
        '知识库嵌入维数',
        'KNOWLEDGE_EMBEDDING_DIMENSIONS',
      ),
    ])

    const wrapper = mount(RuntimeParamsPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const code = wrapper.get('table code')
    expect(code.text()).toBe('KNOWLEDGE_EMBEDDING_DIMENSIONS')
    expect(code.classes()).toContain('break-words')
    expect(code.classes()).not.toContain('break-all')
    expect(code.findAll('wbr')).toHaveLength(2)

    const colWidths = wrapper
      .findAll('colgroup col')
      .map((col) => col.attributes('style') ?? '')
    expect(colWidths).toContain('width: 9.5rem;')
    expect(colWidths).toContain('width: 4.5rem;')
  })

  /** 验证跨模块索引加载失败时展示明确错误提示与消息通知，不再误报全部模块无匹配。 */
  it('跨模块索引加载失败时展示错误提示与通知，不误报全部模块均未找到', async () => {
    const first = runtimeGroups[0]
    const second = runtimeGroups[1]
    if (!first || !second) throw new Error('runtimeGroups 至少需要两个分组')

    let shouldFail = true
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockImplementation((section) => {
      if (section === first.section) {
        return Promise.resolve([
          param(first.section, 'first_timeout', '首组超时', 'FIRST_TIMEOUT'),
        ])
      }
      if (shouldFail) {
        return Promise.reject(new Error('服务连接失败'))
      }
      if (section === second.section) {
        return Promise.resolve([
          param(
            second.section,
            'cross_token_ttl',
            '跨模块令牌有效期',
            'CROSS_TOKEN_TTL',
          ),
        ])
      }
      return Promise.resolve([])
    })

    const wrapper = mount(RuntimeParamsPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const input = wrapper.get('[data-test="runtime-global-search-input"]')
    await input.setValue('CROSS_TOKEN_TTL')
    await flushPromises()

    const errorNotice = wrapper.find(
      '[data-test="runtime-global-search-error"]',
    )
    expect(errorNotice.exists()).toBe(true)
    expect(errorNotice.text()).toContain(second.label)
    expect(wrapper.text()).toContain('跨模块检索失败')
    expect(wrapper.text()).not.toContain('全部模块中均未找到')
    expect(
      useToast().toasts.value.some(
        (toast) =>
          toast.intent === 'danger' && toast.message.includes(second.label),
      ),
    ).toBe(true)

    shouldFail = false
    await input.setValue('CROSS_TOKEN')
    await flushPromises()

    expect(
      wrapper.find('[data-test="runtime-global-search-error"]').exists(),
    ).toBe(false)
    expect(wrapper.findAll('[data-test="runtime-global-hit"]')).toHaveLength(1)
  })
})
