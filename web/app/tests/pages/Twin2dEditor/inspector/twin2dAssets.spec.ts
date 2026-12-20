/** @fileoverview 2D 底图与图标按类型选择素材，保存稳定引用。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { normalizeTwin2dConfig, normalizePrims } from '@dt/twin2d'
import * as api from '@/api/assets'
import type { Asset } from '@/api/assets'
import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import CanvasInspector from '@/pages/Twin2dEditor/components/inspector/CanvasInspector.vue'
import IcoFields from '@/pages/Twin2dEditor/components/inspector/prim/IcoFields.vue'

const ICON_ID = '0192f0aa-0000-7000-8000-000000000010' // 测试用图标素材 ID
const IMAGE_ID = '0192f0aa-0000-7000-8000-000000000011' // 测试用图片素材 ID
const NAME = '泵房' // 测试用同名素材名称

/**
 * 构造指定 ID 与分类的测试素材对象。
 * @param id 素材 ID
 * @param kind 素材分类
 */
function asset(id: string, kind: Asset['kind']): Asset {
  return {
    id,
    ref: `asset:${id}`,
    kind,
    name: NAME,
    contentType: 'image/png',
    sizeBytes: 100,
    checksum: 'fixture',
    createdAt: '2026-08-15T00:00:00Z',
    createdBy: 'me',
    variants: [],
  }
}

const icon = asset(ICON_ID, 'icon')
const image = asset(IMAGE_ID, 'image')

beforeEach(() => {
  vi.spyOn(api, 'listAssetKinds').mockResolvedValue([])
  vi.spyOn(api, 'listAssets').mockImplementation((kind) =>
    Promise.resolve(kind === 'icon' ? [icon] : [image]),
  )
  vi.spyOn(api, 'getAsset').mockImplementation((id) =>
    Promise.resolve(id === ICON_ID ? icon : image),
  )
})
enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

/**
 * 挂载图标字段检查器组件。
 * @param ref 初始素材引用
 */
function mountIcon(ref = '') {
  const prim = normalizePrims([{ id: 'p1', kind: 'ico' }], 0)[0]
  if (prim?.kind !== 'ico') throw new Error('样例图标无效')
  return mount(IcoFields, {
    props: { modelValue: { ...prim, src: { kind: 'asset', ref } } },
    attachTo: document.body,
  })
}

/** 挂载画布检查器组件。 */
function mountCanvas() {
  return mount(CanvasInspector, {
    props: { config: normalizeTwin2dConfig({}) },
    attachTo: document.body,
  })
}

/**
 * 校验列表项预览并在素材选择弹窗中双击选中。
 * @param path 预期的预览路径片段
 */
async function pickOne(path: string) {
  const button =
    document.body.querySelector<HTMLButtonElement>('.dt-assets__item')
  if (!button) throw new Error('未列出对应素材')
  expect(button.textContent).toContain(NAME)
  expect(button.querySelector('img')?.getAttribute('src')).toContain(path)
  button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await flushPromises()
}

/** 验证图元选择图标素材时写出稳定引用并回显名称与预览。 */
it('图元选择图标分类的同名素材，写出稳定引用并显示名称与预览', async () => {
  const wrapper = mountIcon()
  await wrapper.get('button[aria-label="从素材库选择图标"]').trigger('click')
  await flushPromises()
  expect(api.listAssets).toHaveBeenCalledWith('icon', expect.any(Object))
  const path = `/icons/${ICON_ID}`
  await pickOne(path)
  const written = wrapper.emitted('update:modelValue')?.at(-1)?.[0]
  expect(written).toMatchObject({ src: { kind: 'asset', ref: icon.ref } })
  const reopened = mountIcon(icon.ref)
  await flushPromises()
  expect(api.getAsset).toHaveBeenCalledWith(ICON_ID, expect.any(AbortSignal))
  expect(reopened.text()).toContain(NAME)
  expect(reopened.get('img').attributes('src')).toContain(path)
})

/** 验证底图选择图片素材时仅写出一次配置变更。 */
it('底图选择图片分类的同名素材，写出单次变更', async () => {
  const wrapper = mountCanvas()
  await wrapper.get('button[aria-label="从素材库选择底图"]').trigger('click')
  await flushPromises()
  expect(api.listAssets).toHaveBeenCalledWith('image', expect.any(Object))
  await pickOne(`/images/${IMAGE_ID}`)
  expect(wrapper.emitted('change')).toHaveLength(1)
  expect(wrapper.emitted('change')?.[0]?.[0]).toMatchObject({
    canvas: { background: image.ref },
  })
  expect(wrapper.emitted('merge')).toBeUndefined()
})

/** 验证旧图标字段引用图片素材时提示分类错误且拒绝覆盖。 */
it('旧图标字段若引用图片，说明分类错误并保留手动字段', async () => {
  const wrapper = mountIcon(image.ref)
  await flushPromises()
  expect(wrapper.text()).toContain('请选择图标素材')
  expect(wrapper.find('[data-test="ico-asset"]').exists()).toBe(true)
  await wrapper.get('button[aria-label="从素材库选择图标"]').trigger('click')
  wrapper.getComponent(AssetPickerDialog).vm.$emit('pick', image.ref, image)
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
})

/** 验证素材信息读取失败后可重选，预览失败时保留素材名称。 */
it('素材信息读取失败后仍可重选，预览加载失败时保留素材名称', async () => {
  vi.mocked(api.getAsset).mockRejectedValueOnce(new Error('暂不可用'))
  const wrapper = mountIcon(icon.ref)
  await flushPromises()
  expect(wrapper.text()).toContain('素材信息暂不可用')

  await wrapper.get('button[aria-label="从素材库选择图标"]').trigger('click')
  await flushPromises()
  await pickOne(`/icons/${ICON_ID}`)
  await wrapper.get('img').trigger('error')
  expect(wrapper.text()).toContain(`${NAME}（预览不可用）`)
  expect(wrapper.find('img').exists()).toBe(false)
})
