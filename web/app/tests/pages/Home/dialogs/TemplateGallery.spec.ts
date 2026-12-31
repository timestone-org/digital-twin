/**
 * @fileoverview 模板画廊组件的缩略图、占位格、选中态、默认分类与防竞态契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { DashboardTemplateSummary, Page } from '@dt/contracts'

import * as templatesApi from '@/api/dashboardTemplates'
import TemplateGallery from '@/pages/Home/components/TemplateGallery.vue'

/**
 * 构造测试用模板摘要数据。
 * @param id 模板标识
 * @param name 模板名称
 * @param thumbnail 模板缩略图地址
 */
function template(
  id: string,
  name: string,
  thumbnail: string | null = null,
): DashboardTemplateSummary {
  return {
    id,
    name,
    description: null,
    category: null,
    thumbnail,
    sourceProjectId: null,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 构造测试用模板分页结果。
 * @param items 当前页模板列表
 */
function page(
  items: DashboardTemplateSummary[],
): Page<DashboardTemplateSummary> {
  return { items, total: items.length, page: 1, size: 100 }
}

beforeEach(() => {
  vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(
    page([template('t1', '光伏总览')]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证模板卡片的缩略图、选中态与分类占位展示。 */
describe('呈现', () => {
  /** 验证存在缩略图数据时渲染图片。 */
  it('有缩略图就画缩略图', async () => {
    vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(
      page([template('t1', '光伏总览', 'data:image/png;base64,AAA')]),
    )
    const wrapper = mount(TemplateGallery, { props: { active: true } })
    await flushPromises()

    expect(wrapper.find('img').attributes('src')).toBe(
      'data:image/png;base64,AAA',
    )
  })

  /** 验证无缩略图数据时展示占位格。 */
  it('没有缩略图时给占位格而不是破图', async () => {
    const wrapper = mount(TemplateGallery, { props: { active: true } })
    await flushPromises()

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('.dt-tpl__shot--blank').exists()).toBe(true)
  })

  /** 验证当前选中模板渲染选中标识。 */
  it('选中的那张标出来，供新建大屏时看清挑了谁', async () => {
    const wrapper = mount(TemplateGallery, {
      props: { active: true, selectedId: 't1' },
    })
    await flushPromises()

    expect(wrapper.find('.dt-tpl--on').exists()).toBe(true)
    expect(wrapper.find('[aria-current="true"]').exists()).toBe(true)
  })

  /** 验证模板缺少分类时展示未分类文案。 */
  it('分类为空时写「未分类」，不是留一行空白', async () => {
    const wrapper = mount(TemplateGallery, { props: { active: true } })
    await flushPromises()

    expect(wrapper.text()).toContain('未分类')
  })
})

/** 验证连续加载模板列表时的并发竞态防护。 */
describe('防竞态', () => {
  /** 验证先发起但较晚返回的列表请求不会覆盖新结果。 */
  it('先发的那次后返回也不许盖掉后发的结果', async () => {
    const slow = page([template('old', '旧结果')])
    const fast = page([template('new', '新结果')])
    /** 释放挂起的旧列表请求。 */
    let releaseSlow: () => void = () => undefined
    vi.spyOn(templatesApi, 'listDashboardTemplates')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseSlow = () => resolve(slow)
          }),
      )
      .mockResolvedValueOnce(fast)

    const wrapper = mount(TemplateGallery, { props: { active: true } })
    wrapper.vm.reload()
    await flushPromises()
    releaseSlow()
    await flushPromises()

    expect(wrapper.text()).toContain('新结果')
    expect(wrapper.text()).not.toContain('旧结果')
  })
})
