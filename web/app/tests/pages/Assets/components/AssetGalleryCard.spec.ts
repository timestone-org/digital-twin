/**
 * @fileoverview 素材画廊卡片与缩略图的分层呈现契约：图标、图片与模型分别走紧凑级尺寸与占位。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Asset } from '@/api/assets'
import AssetGalleryCard from '@/pages/Assets/components/AssetGalleryCard.vue'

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

describe('AssetGalleryCard', () => {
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
