/**
 * @fileoverview 知识库来源配置弹窗的状态保持、按钮语义与提交期关闭拦截测试。
 */
import type { AuthUser } from '@dt/contracts'
import { DtButton, DtModal } from '@dt/ui'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import * as api from '@/api/knowledge'
import type { KnowledgeBase, KnowledgeSource } from '@/api/knowledge'
import KnowledgeSourceForm from '@/pages/Knowledge/components/KnowledgeSourceForm.vue'
import KnowledgeSourcesDialog from '@/pages/Knowledge/components/KnowledgeSourcesDialog.vue'
import { useAuthStore } from '@/stores/auth'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
})
afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 构造测试用知识库数据对象。
 * @param over 需要覆盖的字段
 */
function base(over: Partial<KnowledgeBase> = {}): KnowledgeBase {
  return {
    id: 'b1',
    name: '库',
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 1,
    createdAt: '',
    ...over,
  }
}

/** 构造具备知识库管理权限的测试账号。 */
function managerUser(): AuthUser {
  return {
    id: 'u1',
    username: 'admin',
    email: 'admin@example.com',
    full_name: '管理员',
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    role: {
      id: 'r1',
      name: 'admin',
      description: null,
      is_builtin: true,
    },
    role_permissions: ['knowledge:manage'],
    direct_permissions: [],
    permissions: ['knowledge:manage'],
  }
}

/** 创建可手动完成的延迟期约对象。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  /** 完成延迟期约。 */
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** 知识库来源配置弹窗相关测试。 */
describe('KnowledgeSourcesDialog', () => {
  /** 验证同标识知识库对象更新时不会重新拉取来源或重置表单。 */
  it('同 id 的库对象被替换时不重拉、不重置', async () => {
    const list = vi.spyOn(api, 'listSources').mockResolvedValue([])
    const wrapper = mount(KnowledgeSourcesDialog, {
      props: { modelValue: true, base: base(), sourceKinds: ['platform'] },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ base: base({ documentCount: 2 }) })
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(1)
  })

  /** 验证页脚关闭按钮使用中性幽灵样式。 */
  it('页脚关闭按钮采用中性幽灵样式', async () => {
    vi.spyOn(api, 'listSources').mockResolvedValue([])
    const wrapper = mount(KnowledgeSourcesDialog, {
      props: { modelValue: true, base: base(), sourceKinds: ['platform'] },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const closeButton = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '关闭')
    expect(closeButton?.props('variant')).toBe('ghost')
    expect(closeButton?.props('intent')).toBe('neutral')
  })

  /** 验证保存来源期间弹窗阻止关闭并在完成后恢复关闭能力。 */
  it('提交来源期间禁止弹窗关闭并禁用关闭按钮，完成后恢复', async () => {
    const auth = useAuthStore()
    auth.user = managerUser()
    auth.accessToken = 'token'
    vi.spyOn(api, 'listSources').mockResolvedValue([])
    const pending = deferred<KnowledgeSource>()
    vi.spyOn(api, 'createSource').mockReturnValueOnce(pending.promise)
    const wrapper = mount(KnowledgeSourcesDialog, {
      props: { modelValue: true, base: base(), sourceKinds: ['platform'] },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    wrapper.getComponent(KnowledgeSourceForm).vm.$emit('submit', '台账来源', {
      path: '/api/v1/platform/items',
      id_field: 'row_id',
      title_field: '',
      page_param: 'page',
      size_param: 'size',
    })
    await flushPromises()

    const closeButton = wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '关闭')
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(closeButton?.props('disabled')).toBe(true)
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    pending.resolve({
      id: 's1',
      baseId: 'b1',
      kind: 'platform',
      name: '台账来源',
      config: { path: '/api/v1/platform/items' },
      lastSyncedAt: null,
      lastError: '',
    })
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    await wrapper
      .findAllComponents(DtButton)
      .find((button) => button.text() === '关闭')
      ?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })
})
