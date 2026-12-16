/** @fileoverview 模型特效文件管理面板组件单测：列表、上传、预览、替换、删除与只读边界。 */
import { DtFilePicker } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Asset, ModelEffect } from '@/api/assets'
import AssetEffectList from '@/pages/Assets/components/AssetEffectList.vue'
import ModelEffectStudioDialog from '@/pages/Assets/components/ModelEffectStudioDialog.vue'

const mocks = vi.hoisted(() => ({
  confirmAsk: vi.fn(),
  toastSuccess: vi.fn(),
  listModelEffects: vi.fn(),
  parseModelEffectFile: vi.fn(),
  createModelEffect: vi.fn(),
  updateModelEffect: vi.fn(),
  deleteModelEffect: vi.fn(),
}))

vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@dt/ui')),
  useConfirm: () => ({ ask: mocks.confirmAsk }),
  useToast: () => ({ success: mocks.toastSuccess, info: vi.fn() }),
}))

vi.mock('@/api/assets', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api/assets')),
  listModelEffects: mocks.listModelEffects,
  parseModelEffectFile: mocks.parseModelEffectFile,
  createModelEffect: mocks.createModelEffect,
  updateModelEffect: mocks.updateModelEffect,
  deleteModelEffect: mocks.deleteModelEffect,
}))

const ASSET: Asset = {
  id: '0192f0aa-0000-7000-8000-000000000001',
  ref: 'asset:0192f0aa-0000-7000-8000-000000000001',
  kind: 'model',
  name: '空调1.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 2048,
  checksum: 'abc',
  createdAt: '2026-12-15T00:00:00Z',
  createdBy: 'admin',
  variants: [],
}

function sampleEffect(
  id = '0192f0aa-0000-7000-8000-000000000002',
): ModelEffect {
  return {
    id,
    assetId: ASSET.id,
    name: 'AHU-01 全息特效',
    description: '带 X-Ray 与风道',
    schemaVersion: 1,
    sizeBytes: 512,
    checksum: 'sum1',
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
    createdBy: 'admin',
    manifest: {
      variables: [],
      themes: [{ key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' }],
      layers: [
        {
          key: 'airflow',
          label: '流体风道',
          kind: 'airflow',
          defaultEnabled: true,
        },
      ],
      hasXray: true,
      cameraPresets: [],
      scenarios: [],
    },
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('AssetEffectList', () => {
  it('展示加载态、空态、失败提示并受 canManage 控制管理入口', async () => {
    mocks.listModelEffects.mockRejectedValueOnce(new Error('服务不可用'))
    const errWrapper = mount(AssetEffectList, {
      props: { asset: ASSET, canManage: false, previewId: null },
    })
    await flushPromises()
    expect(errWrapper.get('[role="alert"]').text()).toContain('服务不可用')
    expect(errWrapper.findComponent(DtFilePicker).exists()).toBe(false)

    mocks.listModelEffects.mockResolvedValueOnce([])
    const emptyWrapper = mount(AssetEffectList, {
      props: { asset: ASSET, canManage: true, previewId: null },
    })
    await flushPromises()
    expect(emptyWrapper.text()).toContain('该模型尚未上传特效文件')
    expect(emptyWrapper.findComponent(DtFilePicker).exists()).toBe(true)
  })

  it('支持上传、预览切换、下载、替换与删除特效', async () => {
    const first = sampleEffect()
    const uploaded = {
      ...first,
      id: '0192f0aa-0000-7000-8000-000000000003',
      name: '新上传特效',
    }
    const replaced = { ...uploaded, name: '已替换特效', checksum: 'sum2' }
    mocks.listModelEffects.mockResolvedValueOnce([first])
    mocks.parseModelEffectFile.mockResolvedValue({
      name: '新上传特效',
      description: '说明',
      definition: { schemaVersion: 1 },
    })
    mocks.createModelEffect.mockResolvedValueOnce(uploaded)
    mocks.updateModelEffect.mockResolvedValueOnce(replaced)
    mocks.deleteModelEffect.mockResolvedValueOnce(undefined)

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})

    const wrapper = mount(AssetEffectList, {
      props: { asset: ASSET, canManage: true, previewId: null },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('AHU-01 全息特效')
    expect(wrapper.text()).toContain('X-Ray')

    const pickers = wrapper.findAllComponents(DtFilePicker)
    pickers[0]?.vm.$emit('select', [
      new File(['{}'], 'new.effect.json', { type: 'application/json' }),
    ])
    await flushPromises()
    expect(mocks.createModelEffect).toHaveBeenCalledOnce()
    expect(wrapper.emitted('preview')?.at(-1)).toEqual([uploaded])

    await wrapper.setProps({ previewId: uploaded.id })
    await wrapper.get('button[aria-label="下载特效文件"]').trigger('click')
    expect(clickSpy).toHaveBeenCalledOnce()

    const updatedPickers = wrapper.findAllComponents(DtFilePicker)
    updatedPickers[1]?.vm.$emit('select', [
      new File(['{}'], 'replace.effect.json', { type: 'application/json' }),
    ])
    await flushPromises()
    expect(mocks.updateModelEffect).toHaveBeenCalledOnce()

    mocks.confirmAsk.mockResolvedValueOnce(false)
    await wrapper.findAll('button[aria-label="删除特效"]')[0]?.trigger('click')
    expect(mocks.deleteModelEffect).not.toHaveBeenCalled()

    mocks.confirmAsk.mockResolvedValueOnce(true)
    await wrapper.findAll('button[aria-label="删除特效"]')[0]?.trigger('click')
    await flushPromises()
    expect(mocks.deleteModelEffect).toHaveBeenCalledWith(ASSET.id, uploaded.id)
    expect(wrapper.emitted('preview')?.at(-1)).toEqual([null])

    await wrapper
      .findAll('button')
      .find((b) => b.text().includes('预览效果'))
      ?.trigger('click')
    expect(wrapper.emitted('preview')?.at(-1)).toEqual([first])
    wrapper.unmount()
  })

  it('支持打开可视化新建/编辑编排台并同步保存结果与预览', async () => {
    const existing = sampleEffect()
    const created = {
      ...existing,
      id: '0192f0aa-0000-7000-8000-000000000009',
      name: '可视化新建 v2 方案',
    }
    const updated = { ...existing, name: '可视化更新后方案' }
    mocks.listModelEffects.mockResolvedValueOnce([existing])

    const wrapper = mount(AssetEffectList, {
      props: { asset: ASSET, canManage: true, previewId: null },
      global: {
        stubs: {
          ModelEffectStudioDialog: {
            name: 'ModelEffectStudioDialog',
            props: ['modelValue', 'effect'],
            emits: ['update:modelValue', 'saved'],
            template:
              '<div data-test="studio-stub" :data-open="String(modelValue)" :data-target="effect?.id ?? \'\'" />',
          },
        },
      },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text().includes('可视化新建特效'))
      ?.trigger('click')
    const studioStub = wrapper.findComponent(ModelEffectStudioDialog)
    expect(studioStub.attributes('data-open')).toBe('true')
    expect(studioStub.attributes('data-target')).toBe('')

    studioStub.vm.$emit('saved', created)
    await flushPromises()
    expect(wrapper.text()).toContain('可视化新建 v2 方案')
    expect(wrapper.emitted('preview')?.at(-1)).toEqual([created])

    await wrapper
      .findAll('button')
      .find((b) => b.text().trim() === '配置')
      ?.trigger('click')
    expect(studioStub.attributes('data-target')).toBe(created.id)

    studioStub.vm.$emit('saved', updated)
    await flushPromises()
    expect(wrapper.text()).toContain('可视化更新后方案')
    expect(wrapper.emitted('preview')?.at(-1)).toEqual([updated])
    wrapper.unmount()
  })
})
