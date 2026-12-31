/** @fileoverview 校验图片配置控件的来源判别、预览渲染、输入上抛、素材引用解析与素材库选取。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'

import { BizError } from '@/api/client'
import ImageControl from '@/features/dashboard/controls/ImageControl.vue'
import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import {
  __resetAssetImages,
  configureAssetImages,
  imageSourceKind,
} from '@dt/modules'

const api = vi.hoisted(() => ({
  getAsset: vi.fn(),
  listAssets: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
}))

vi.mock('@/api/assets', () => api)

const ID = '0192f0aa-0000-7000-8000-000000000001' // 测试素材标识
const REF = `asset:${ID}` // 测试素材引用串
const ASSET_URL = `/oss/images/${ID}` // 测试素材解析地址

beforeEach(() => {
  api.getAsset.mockResolvedValue({ id: ID, name: '素材' })
})

afterEach(() => {
  __resetAssetImages()
  vi.clearAllMocks()
})

const FIELD: ConfigField = { key: 'bg', label: '背景图', type: 'image' } // 测试用图片字段定义

/**
 * 挂载图片控件测试实例。
 * @param value 初始图片配置值
 */
function mountImage(value: unknown) {
  return mount(ImageControl, { props: { field: FIELD, value } })
}

/**
 * 获取最近一次触发的 update 事件载荷。
 * @param wrapper 组件挂载包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountImage>): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

/** 图片来源判别测试。 */
describe('来源判别', () => {
  /** 验证 CSS 背景简写表达式识别为 css 来源。 */
  it('CSS background 简写认成 css', () => {
    expect(imageSourceKind('var(--fx-decor-topbg)')).toBe('css')
    expect(imageSourceKind('linear-gradient(#000, #fff)')).toBe('css')
    expect(imageSourceKind('url(/a.png) no-repeat')).toBe('css')
  })

  /** 验证常规非空地址识别为 url 来源。 */
  it('其余非空文本认成 url', () => {
    expect(imageSourceKind('https://example.com/a.png')).toBe('url')
    expect(imageSourceKind('/static/a.png')).toBe('url')
  })

  /** 验证空字符串与纯空白识别为空来源。 */
  it('空白与空串认成没填', () => {
    expect(imageSourceKind('')).toBe('empty')
    expect(imageSourceKind('   ')).toBe('empty')
  })
})

/** 图片控件现值显示与预览测试。 */
describe('显示现值', () => {
  /** 验证输入框展示原始配置值。 */
  it('输入框里是配置里存的原值', () => {
    const wrapper = mountImage('https://example.com/a.png')
    const el = wrapper.find('.dt-input__el').element

    expect(el instanceof HTMLInputElement ? el.value : '').toBe(
      'https://example.com/a.png',
    )
  })

  /** 验证 URL 来源通过 img 元素预览。 */
  it('URL 走 img 预览', () => {
    const wrapper = mountImage('https://example.com/a.png')

    expect(wrapper.find('img').attributes('src')).toBe(
      'https://example.com/a.png',
    )
  })

  /** 验证 CSS 背景值通过 background 样式预览而非 img 元素。 */
  it('CSS 值走 background 预览，绝不塞进 img', () => {
    const wrapper = mountImage('linear-gradient(#000, #fff)')

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.html()).toContain('linear-gradient')
  })

  /** 验证未填写时展示占位图标而非空 img 元素。 */
  it('没填时给一个占位图标，不留一个空 img', () => {
    const wrapper = mountImage(undefined)

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('svg').exists()).toBe(true)
  })

  /** 验证非字符串配置值按未填写状态渲染。 */
  it('值不是字符串时按没填画', () => {
    const wrapper = mountImage({ oops: true })

    expect(wrapper.find('img').exists()).toBe(false)
  })
})

/** 图片控件文本输入上抛测试。 */
describe('编辑上抛', () => {
  /** 验证文本输入按连续输入原样上抛。 */
  it('打字算连续输入，原样上抛', async () => {
    const wrapper = mountImage('')

    await wrapper.find('.dt-input__el').setValue('var(--fx-decor-topbg)')

    expect(lastUpdate(wrapper)).toStrictEqual(['var(--fx-decor-topbg)', true])
  })

  /** 验证清空输入同样触发上抛。 */
  it('清空也照样上抛，用户改得回去', async () => {
    const wrapper = mountImage('https://example.com/a.png')

    await wrapper.find('.dt-input__el').setValue('')

    expect(lastUpdate(wrapper)).toStrictEqual(['', true])
  })
})

/** 素材引用预览与名称解析测试。 */
describe('素材引用', () => {
  /** 验证素材引用可解析为地址时通过 img 预览。 */
  it('摊得出地址就走 img，绝不把 asset: 原样塞进去', () => {
    configureAssetImages(() => ASSET_URL)

    expect(mountImage(REF).find('img').attributes('src')).toBe(ASSET_URL)
  })

  /** 验证素材引用无法解析为地址时不渲染 img 元素。 */
  it('摊不出地址时不渲染空 img', () => {
    expect(mountImage(REF).find('img').exists()).toBe(false)
  })

  /** 验证已选素材引用时隐藏手动文本输入框。 */
  it('挑过素材就不摆输入框：那一格里是引用，摆出来只会诱人手改成 URL', () => {
    expect(mountImage(REF).find('.dt-input__el').exists()).toBe(false)
    expect(
      mountImage('https://example.com/a.png').find('.dt-input__el').exists(),
    ).toBe(true)
  })

  /** 验证成功获取素材名称时展示名称，失败时回退展示引用串。 */
  it('问得到名字就显示名字，问不到退回引用串本身', async () => {
    api.getAsset.mockResolvedValueOnce({ id: ID, name: '厂区俯视图.png' })
    const named = mountImage(REF)
    await flushPromises()

    expect(named.text()).toContain('厂区俯视图.png')

    api.getAsset.mockRejectedValueOnce(new Error('网络错误'))
    const bare = mountImage(REF)
    await flushPromises()

    expect(bare.text()).toContain(REF)
  })

  /** 验证素材不存在时显式提示已删除并保留原引用提示属性。 */
  it('素材已被删掉时说出来，而不是只摆一串引用', async () => {
    api.getAsset.mockRejectedValueOnce(
      new BizError(41504, '素材不存在', 404, 't'),
    )
    const wrapper = mountImage(REF)
    await flushPromises()

    expect(wrapper.text()).toContain('素材已被删除')
    expect(wrapper.get('[title]').attributes('title')).toBe(REF)
  })

  /** 验证普通网络异常不误报素材已删除。 */
  it('网络抖动不算被删：只退回引用串', async () => {
    api.getAsset.mockRejectedValueOnce(new Error('网络错误'))
    const wrapper = mountImage(REF)
    await flushPromises()

    expect(wrapper.text()).not.toContain('素材已被删除')
  })

  /** 验证非素材引用值不会发起素材详情查询。 */
  it('不是引用就不去问名字，省掉一次没人要的请求', () => {
    mountImage('https://example.com/a.png')

    expect(api.getAsset).not.toHaveBeenCalled()
  })
})

/** 素材库选取器交互测试。 */
describe('从素材库挑图', () => {
  /** 验证选中素材后抛出的值为素材引用格式。 */
  it('挑中落库的是 asset: 引用，不是 URL', async () => {
    const wrapper = mountImage('')

    wrapper
      .getComponent(AssetPickerDialog)
      .vm.$emit('pick', REF, { name: '厂区俯视图.png' })
    await flushPromises()

    expect(lastUpdate(wrapper)).toStrictEqual([REF, true])
  })

  /** 验证打开挑选器时仅将素材引用作为当前预选项传入。 */
  it('打开挑选器时把当前引用交过去预选', () => {
    expect(
      mountImage(REF).getComponent(AssetPickerDialog).props('current'),
    ).toBe(REF)
    expect(
      mountImage('https://example.com/a.png')
        .getComponent(AssetPickerDialog)
        .props('current'),
    ).toBeUndefined()
  })

  /** 验证素材挑选器限定为图片类型。 */
  it('挑选器只挑图片：挑到模型是配错而不是自由', () => {
    expect(mountImage('').getComponent(AssetPickerDialog).props('kind')).toBe(
      'image',
    )
  })

  /** 验证清除已选素材会抛出空字符串。 */
  it('清除把值写回空串，用户改得回去', async () => {
    const wrapper = mountImage(REF)

    await wrapper.get('button[aria-label="清除素材"]').trigger('click')

    expect(lastUpdate(wrapper)).toStrictEqual(['', true])
  })
})
