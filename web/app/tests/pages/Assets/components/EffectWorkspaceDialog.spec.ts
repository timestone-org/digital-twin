/** @fileoverview 特效工作台弹窗关闭守卫测试用例，验证未保存状态下统一执行关闭确认并禁用遮罩关闭。 */
import { mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { DtModal } from '@dt/ui'

const requestCloseMock = vi.fn()

vi.mock('@/pages/Assets/scripts/useEffectWorkspace', () => ({
  useEffectWorkspace: () => ({
    loading: ref(false),
    saving: ref(false),
    error: ref(''),
    isDirty: computed(() => true),
    rightTab: ref('config'),
    warningsDismissed: ref(false),
    single: { detail: ref<null>(null) },
    model: {
      name: ref(''),
      description: ref(''),
      enabled: ref(true),
      pluginSlug: ref(''),
      pluginVersion: ref(''),
      plugins: ref([]),
      versions: ref([]),
      selectedPlugin: computed(() => null),
      selectedVersion: computed(() => null),
      config: ref({}),
      binding: ref({}),
      activeVariables: computed(() => []),
      selectPlugin: vi.fn(),
      selectVersion: vi.fn(),
    },
    currentConfig: computed(() => ({})),
    currentSchema: computed(() => null),
    currentVariables: computed(() => []),
    currentManifest: computed(() => null),
    currentPlugin: computed(() => null),
    currentVersion: computed(() => null),
    updateConfig: vi.fn(),
    requestClose: requestCloseMock,
    requestReturnToModel: vi.fn(),
    save: vi.fn(),
    uploadCover: vi.fn(),
    reload: vi.fn(),
    isCoverUploading: ref(false),
    canSave: computed(() => false),
    securityWarnings: computed(() => []),
  }),
}))

import EffectWorkspaceDialog from '@/pages/Assets/components/EffectWorkspaceDialog.vue'

/** 验证特效工作台弹窗的脏态关闭确认契约。 */
describe('EffectWorkspaceDialog 脏态关闭契约', () => {
  /** 验证未保存状态下禁用遮罩关闭并统一委托关闭确认处理。 */
  it('不启用 DtModal :dirty 双重守卫，脏态禁用遮罩关闭并统一委托 requestClose', async () => {
    requestCloseMock.mockClear()
    const wrapper = mount(EffectWorkspaceDialog, {
      props: {
        modelValue: true,
        mode: 'single',
        pluginId: 'p1',
        asset: null,
        effect: null,
        canManageAssets: true,
      },
      global: {
        stubs: {
          DtModal: {
            name: 'DtModal',
            props: ['modelValue', 'dirty', 'closeOnBackdrop', 'title', 'width'],
            emits: ['update:modelValue'],
            template: '<div><slot /><slot name="footer" /></div>',
          },
          EffectWorkspaceStage: true,
          EffectConfigForm: true,
          EffectBindingForm: true,
          EffectPluginVersionsTab: true,
          EffectPluginInfoTab: true,
        },
      },
    })

    const modal = wrapper.findComponent(DtModal)
    expect(modal.props('dirty')).toBeFalsy()
    expect(modal.props('closeOnBackdrop')).toBe(false)

    modal.vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()
    expect(requestCloseMock).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    modal.vm.$emit('update:modelValue', true)
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:modelValue')).toEqual([[true]])
    wrapper.unmount()
  })
})
