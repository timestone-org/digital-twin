/**
 * @fileoverview 回归测试：EffectWorkspaceDialog 统一使用 requestClose 确认守卫，不叠加 DtModal :dirty 双重拦截（BUG-314）。
 */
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

describe('EffectWorkspaceDialog 脏态关闭契约', () => {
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
