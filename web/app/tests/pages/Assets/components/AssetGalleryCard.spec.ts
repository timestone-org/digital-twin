/** @fileoverview 素材画廊卡片测试用例，覆盖图标、图片与模型三种卡片的展示与交互契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Asset } from '@/api/assets'
import AssetGalleryCard from '@/pages/Assets/components/AssetGalleryCard.vue'

/**
 * 构造示例素材记录。
 * @param over 需要覆盖的素材字段
 */
function makeAsset(over: Partial<Asset> = {}): Asset {
  return {
    id: '0192f0aa-0000-7000-8000-000000000010',
    ref: 'asset:0192f0aa-0000-7000-8000-000000000010',
    kind: 'icon',
    name: '冷水泵图标.svg',
    contentType: 'image/svg+xml',
    sizeBytes: 2450,
    checksum: 'abc',
    createdAt: '2026-08-15T02:00:00.000Z',
    createdBy: 'ops-admin',
    variants: [],
    ...over,
  }
}

/** 验证素材画廊卡片在不同类型素材下的展示与操作。 */
describe('AssetGalleryCard', () => {
  /** 验证矢量图标卡片的紧凑布局、格式标记、体积提示及操作事件。 */
  it('图标卡片走紧凑形态，区分 SVG 矢量标记并在底部保留体积提示与操作', async () => {
    const wrapper = mount(AssetGalleryCard, {
      props: { asset: makeAsset() },
    })

    expect(wrapper.get('article').classes()).toContain('is-icon')
    expect(wrapper.get('.dt-asset-preview').classes()).toContain('is-icon')
    expect(wrapper.get('img').classes()).toContain('is-svg')
    expect(wrapper.text()).toContain('SVG')
    expect(wrapper.text()).toContain('冷水泵图标.svg')
    expect(wrapper.find('.dt-asset-card__meta').exists()).toBe(false)

    const footerMeta = wrapper.get('.dt-asset-card__footer span')
    expect(footerMeta.text()).toContain('KB')
    expect(footerMeta.attributes('title')).toContain('ops-admin')

    await wrapper.get('[aria-label="预览"]').trigger('click')
    await wrapper.get('[aria-label="复制引用"]').trigger('click')
    await wrapper.get('[aria-label="下载原件"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
    expect(wrapper.emitted('copy')).toHaveLength(1)
    expect(wrapper.emitted('download')).toHaveLength(1)
  })

  /** 验证位图图标展示规则及缩略图加载失败时的占位回退。 */
  it('位图图标不加矢量放大标记，缩略图加载失败时退回紧凑占位', async () => {
    const wrapper = mount(AssetGalleryCard, {
      props: {
        asset: makeAsset({
          name: '阀门.png',
          contentType: 'image/png',
        }),
      },
    })

    const img = wrapper.get('img')
    expect(img.classes()).not.toContain('is-svg')
    await img.trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('缩略图不可用')
  })

  /** 验证图片卡片保留元数据并展示格式角标。 */
  it('图片卡片保留体积、上传时间与上传人元数据，并展示格式角标', () => {
    const wrapper = mount(AssetGalleryCard, {
      props: {
        asset: makeAsset({
          kind: 'image',
          name: '厂区鸟瞰图.webp',
          contentType: 'image/webp',
          sizeBytes: 3 * 1024 * 1024,
        }),
      },
    })

    expect(wrapper.get('article').classes()).toContain('is-image')
    expect(wrapper.get('.dt-asset-preview').classes()).toContain('is-image')
    expect(wrapper.text()).toContain('WebP')
    expect(wrapper.text()).toContain('3 MB')
    expect(wrapper.text()).toContain('ops-admin')
    expect(wrapper.find('.dt-asset-card__meta').exists()).toBe(true)
  })

  /** 验证模型卡片使用占位展示并按需呈现特效徽章。 */
  it('模型卡片走蓝图占位并仅在含特效时渲染特效徽章', () => {
    const wrapper = mount(AssetGalleryCard, {
      props: {
        asset: makeAsset({
          kind: 'model',
          name: '主冷机.glb',
          contentType: 'model/gltf-binary',
          effectCount: 3,
        }),
      },
    })

    expect(wrapper.get('article').classes()).toContain('is-model')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('打开三维预览')
    expect(wrapper.text()).toContain('GLB')
    expect(wrapper.text()).toContain('含 3 套特效')
  })
})
