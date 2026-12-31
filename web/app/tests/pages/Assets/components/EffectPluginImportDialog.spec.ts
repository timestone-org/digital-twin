/** @fileoverview 特效插件导入弹窗测试用例，覆盖拖拽校验、模板下载、自动发布与安全提示流转。 */
import type {
  EffectPlugin,
  EffectPluginImportResult,
  EffectPluginVersion,
} from '@dt/contracts'
import { DtButton, DtFilePicker, DtInput, DtModal, DtSwitch } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type * as EffectPluginsApi from '@/api/effectPlugins'
import { MAX_EFFECT_PLUGIN_ZIP_BYTES } from '@/api/effectPlugins'
import EffectPluginImportDialog from '@/pages/Assets/components/EffectPluginImportDialog.vue'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  importEffectPlugin: vi.fn<typeof EffectPluginsApi.importEffectPlugin>(),
}))

vi.mock('@dt/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    info: vi.fn(),
  }),
}))

vi.mock('@/api/effectPlugins', async (importOriginal) => ({
  ...(await importOriginal<typeof EffectPluginsApi>()),
  importEffectPlugin: mocks.importEffectPlugin,
}))

/**
 * 构造示例特效插件记录。
 * @param overrides 需要覆盖的插件字段
 */
function makePlugin(overrides: Partial<EffectPlugin> = {}): EffectPlugin {
  return {
    id: 'p-1',
    slug: 'industrial.tank-level',
    name: '液位着色器',
    description: '三维液位柱效果',
    category: 'fluid',
    source: 'uploaded',
    runtime: 'shader',
    status: 'published',
    latestVersion: '1.0.0',
    tags: ['液位'],
    thumbnailUrl: '',
    referenceCount: 0,
    latestManifest: { entry: 'shader.json' },
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

/**
 * 构造示例特效插件版本记录。
 * @param overrides 需要覆盖的版本字段
 */
function makeVersion(
  overrides: Partial<EffectPluginVersion> = {},
): EffectPluginVersion {
  return {
    id: 'v-1',
    pluginId: 'p-1',
    version: '1.2.0',
    apiVersion: 2,
    runtime: 'shader',
    status: 'published',
    entryFile: 'shader.json',
    packageSizeBytes: 2048,
    checksum: 'sha256-deadbeef',
    manifest: { author: 'dt-team', license: 'MIT' },
    files: [],
    releaseNotes: '首发说明',
    publicBaseUrl: '',
    referenceCount: 0,
    publishedAt: null,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

/** 验证特效插件导入弹窗的校验、模板下载与安全警告流转。 */
describe('EffectPluginImportDialog', () => {
  /** 验证拖拽、大小校验、清除文件、模板下载与安全提示确认流程。 */
  it('支持拖拽、大小校验、清除已选文件、模板清单下载与安全提示确认流转', async () => {
    const createUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:sample-plugin-json')
    const revokeUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)

    const wrapper = mount(EffectPluginImportDialog, {
      props: { modelValue: true, esmEnabled: false },
      global: { stubs: { teleport: true } },
    })

    expect(wrapper.text()).toContain('当前环境暂未启用高级脚本特效')
    expect(wrapper.text()).not.toContain('PLATFORM_EFFECT_PLUGIN_ESM_ENABLED')
    expect(wrapper.text()).not.toContain('pack_effect_plugin.py')
    expect(wrapper.findComponent(DtSwitch).props('modelValue')).toBe(true)

    expect(wrapper.text()).toContain('apiVersion（当前为 1）')
    const templateBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('下载示例包模板'))
    expect(templateBtn).toBeDefined()
    await templateBtn?.trigger('click')
    expect(createUrlSpy).toHaveBeenCalledTimes(1)
    const blobArg = createUrlSpy.mock.calls[0]?.[0]
    expect(blobArg).toBeInstanceOf(Blob)
    if (blobArg instanceof Blob) {
      const parsed = JSON.parse(await blobArg.text()) as {
        apiVersion?: unknown
      }
      expect(parsed.apiVersion).toBe(1)
    }
    expect(clickSpy).toHaveBeenCalledTimes(1)

    const picker = wrapper.findComponent(DtFilePicker)
    picker.vm.$emit('select', [])
    await flushPromises()
    /** 查找导入提交按钮组件。 */
    const submitBtn = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((b) => b.text().includes('校验并导入'))
    expect(submitBtn()?.props('disabled')).toBe(true)

    const huge = new File(
      [new Uint8Array(MAX_EFFECT_PLUGIN_ZIP_BYTES + 1)],
      'huge.dtefx.zip',
    )
    picker.vm.$emit('select', [huge])
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('超出 5 MiB 上限')
    expect(submitBtn()?.props('disabled')).toBe(true)

    const valid = new File(['PK\x03\x04'], 'tank.dtefx.zip', {
      type: 'application/zip',
    })
    const dropzone = wrapper.get('.dt-plugin-import__drop')
    await dropzone.trigger('dragover')
    expect(dropzone.classes()).toContain('is-dragging')
    await dropzone.trigger('drop', { dataTransfer: { files: [valid] } })
    await flushPromises()
    expect(wrapper.text()).toContain('tank.dtefx.zip')
    expect(wrapper.get('.dt-plugin-import__drop').classes()).not.toContain(
      'is-dragging',
    )

    await wrapper.get('button[aria-label="清除已选文件"]').trigger('click')
    await flushPromises()
    expect(submitBtn()?.props('disabled')).toBe(true)

    wrapper.findComponent(DtFilePicker).vm.$emit('select', [valid])
    wrapper.findComponent(DtInput).vm.$emit('update:modelValue', '首发说明')
    await flushPromises()
    mocks.importEffectPlugin.mockRejectedValueOnce(new Error('校验未通过'))
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('校验未通过')

    mocks.importEffectPlugin.mockRejectedValueOnce('raw-err')
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('导入特效包失败')

    const warnResult: EffectPluginImportResult = {
      plugin: makePlugin(),
      version: makeVersion(),
      securityWarnings: ['使用了自定义片元着色器', '包含外部纹理采样'],
    }
    mocks.importEffectPlugin.mockResolvedValueOnce(warnResult)
    await submitBtn()?.trigger('click')
    await flushPromises()

    expect(mocks.importEffectPlugin).toHaveBeenLastCalledWith(valid, {
      autoPublish: true,
      releaseNotes: '首发说明',
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已导入特效「液位着色器」')
    expect(wrapper.emitted('imported')).toEqual([[warnResult]])
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('使用了自定义片元着色器')
    expect(wrapper.text()).toContain('包含外部纹理采样')

    const enterStudioBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('知道了，进入调试工作台'))
    expect(enterStudioBtn).toBeDefined()
    await enterStudioBtn?.trigger('click')
    expect(wrapper.emitted('openStudio')).toEqual([
      [
        {
          pluginId: 'p-1',
          warnings: ['使用了自定义片元着色器', '包含外部纹理采样'],
        },
      ],
    ])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])

    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true, esmEnabled: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('当前环境暂未启用高级脚本特效')
    expect(wrapper.text()).toContain('拖拽到此处')

    wrapper.findComponent(DtFilePicker).vm.$emit('select', [valid])
    await flushPromises()
    const cleanResult: EffectPluginImportResult = {
      plugin: makePlugin({ id: 'p-clean' }),
      version: makeVersion({ pluginId: 'p-clean' }),
      securityWarnings: [],
    }
    mocks.importEffectPlugin.mockResolvedValueOnce(cleanResult)
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('imported')?.at(-1)).toEqual([cleanResult])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])

    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    wrapper.unmount()
    expect(revokeUrlSpy).toHaveBeenCalled()
  })
})
