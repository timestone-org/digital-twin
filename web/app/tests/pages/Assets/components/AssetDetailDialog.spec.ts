/** @fileoverview 素材详情弹窗测试用例，覆盖未保存改名拦截、忙碌态禁用、保存与模型特效事件转发。 */
import { DtInput } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Asset, ModelEffect } from '@/api/assets'
import AssetDetailDialog from '@/pages/Assets/components/AssetDetailDialog.vue'
import AssetEffectList from '@/pages/Assets/components/AssetEffectList.vue'

const confirmAsk = vi.hoisted(() => vi.fn())
vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@dt/ui')),
  useConfirm: () => ({ ask: confirmAsk }),
}))

// 示例图标素材数据
const ASSET: Asset = {
  id: 'a1',
  ref: 'asset:a1',
  kind: 'icon',
  name: '泵.svg',
  contentType: 'image/svg+xml',
  sizeBytes: 10,
  checksum: 'x',
  createdAt: '2026-08-15T00:00:00.000Z',
  createdBy: 'me',
  variants: [],
}

afterEach(() => {
  confirmAsk.mockReset()
  document.body.innerHTML = ''
})

/**
 * 按按钮可见文本查找页面中的按钮元素。
 * @param text 目标按钮文本
 */
function buttonByText(text: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (one) => (one.textContent ?? '').trim() === text,
  )
}

/** 挂载素材详情弹窗并制造未保存的名称修改状态。 */
async function renderDirty() {
  const wrapper = mount(AssetDetailDialog, {
    props: {
      modelValue: true,
      asset: ASSET,
      canManage: true,
      kindLabel: '图标',
      isRecompressing: false,
    },
    attachTo: document.body,
  })
  await flushPromises()
  const input = document.body.querySelector('input[type="text"]')
  if (!(input instanceof HTMLInputElement)) throw new Error('没有改名输入框')
  input.value = '新泵.svg'
  input.dispatchEvent(new Event('input'))
  await flushPromises()
  return wrapper
}

/** 验证素材详情弹窗在未保存改名及事件转发场景下的行为。 */
describe('AssetDetailDialog 的未存改名', () => {
  /** 验证取消放弃修改时关闭弹窗会被阻止。 */
  it('点关闭先问；不放弃就不关', async () => {
    confirmAsk.mockResolvedValue(false)
    const wrapper = await renderDirty()
    buttonByText('关闭')?.click()
    await flushPromises()
    expect(confirmAsk).toHaveBeenCalledOnce()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证点击页脚保存按钮会发出改名事件。 */
  it('页脚给出保存键，点了发改名', async () => {
    const wrapper = await renderDirty()
    buttonByText('保存名称')?.click()
    await flushPromises()
    expect(wrapper.emitted('rename')).toEqual([['新泵.svg']])
    wrapper.unmount()
  })

  /** 验证刷新同标识素材数据时未保存的新名称得以保留。 */
  it('轮询换上同 id 的新对象时，没存的新名字留着', async () => {
    const wrapper = await renderDirty()
    await wrapper.setProps({ asset: { ...ASSET, variants: [] } })
    await flushPromises()
    const input = document.body.querySelector('input[type="text"]')
    expect(input instanceof HTMLInputElement ? input.value : '').toBe(
      '新泵.svg',
    )
    wrapper.unmount()
  })

  /** 验证弹窗向父级转发模型特效的新建与编辑事件。 */
  it('向父级转发模型特效的 createEffect 与 editEffect 切换事件', async () => {
    const modelAsset: Asset = { ...ASSET, kind: 'model', name: '冷水机.glb' }
    const wrapper = mount(AssetDetailDialog, {
      props: {
        modelValue: true,
        asset: modelAsset,
        canManage: true,
        kindLabel: '三维模型',
        isRecompressing: false,
      },
      global: {
        stubs: {
          teleport: true,
          AssetPreviewStage: true,
          AssetEffectList: {
            name: 'AssetEffectList',
            emits: ['createEffect', 'editEffect', 'preview'],
            template: '<div data-test="effect-list-stub" />',
          },
        },
      },
    })
    await flushPromises()
    const list = wrapper.findComponent(AssetEffectList)
    const sampleEffect = { id: 'efx-1', name: '方案A' } as ModelEffect
    list.vm.$emit('createEffect')
    list.vm.$emit('editEffect', sampleEffect)
    expect(wrapper.emitted('createEffect')).toEqual([[]])
    expect(wrapper.emitted('editEffect')).toEqual([[sampleEffect]])
    wrapper.unmount()
  })

  /** 验证弹窗向父级转发模型特效列表的同步刷新事件。 */
  it('向父级转发模型特效的 effectsChanged 同步事件', async () => {
    const modelAsset: Asset = { ...ASSET, kind: 'model', name: '冷水机.glb' }
    const wrapper = mount(AssetDetailDialog, {
      props: {
        modelValue: true,
        asset: modelAsset,
        canManage: true,
        kindLabel: '三维模型',
        isRecompressing: false,
      },
      global: {
        stubs: {
          teleport: true,
          AssetPreviewStage: true,
          AssetEffectList: {
            name: 'AssetEffectList',
            emits: ['createEffect', 'editEffect', 'effectsChanged', 'preview'],
            template: '<div data-test="effect-list-stub" />',
          },
        },
      },
    })
    await flushPromises()
    wrapper.findComponent(AssetEffectList).vm.$emit('effectsChanged')
    expect(wrapper.emitted('effectsChanged')).toEqual([[]])
    wrapper.unmount()
  })

  /** 验证改名与删除忙碌状态下禁用对应控件并阻断回车重复提交。 */
  it('改名或删除进行中禁用输入与操作按钮并拦截回车重复提交', async () => {
    const wrapper = await renderDirty()
    await wrapper.setProps({ isRenaming: true })
    await flushPromises()

    const input = document.body.querySelector('input[type="text"]')
    const saveButton = document.body.querySelector('[aria-label="保存名称"]')
    const deleteButton = document.body.querySelector('[aria-label="删除"]')
    expect(input?.hasAttribute('disabled')).toBe(true)
    expect(saveButton?.hasAttribute('disabled')).toBe(true)
    expect(saveButton?.getAttribute('aria-busy')).toBe('true')
    expect(deleteButton?.hasAttribute('disabled')).toBe(true)

    wrapper.findComponent(DtInput).vm.$emit('enter')
    await flushPromises()
    expect(wrapper.emitted('rename')).toBeUndefined()

    await wrapper.setProps({ isRenaming: false, isRemoving: true })
    await flushPromises()
    expect(input?.hasAttribute('disabled')).toBe(true)
    expect(saveButton?.hasAttribute('disabled')).toBe(true)
    expect(deleteButton?.hasAttribute('disabled')).toBe(true)
    expect(deleteButton?.getAttribute('aria-busy')).toBe('true')
    wrapper.unmount()
  })
})
