/**
 * @fileoverview 回归测试：EffectWorkspaceDialog 依赖 DtModal 自身脏态两次 Esc 守卫，不再重复拦截关闭（BUG-314）。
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
  it('DtModal 发出 update:modelValue(false) 时直接向上关闭，不重复触发 requestClose', async () => {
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
            props: ['modelValue', 'dirty', 'title', 'width'],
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
    expect(modal.props('dirty')).toBe(true)
    modal.vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()

    expect(requestCloseMock).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })
})
