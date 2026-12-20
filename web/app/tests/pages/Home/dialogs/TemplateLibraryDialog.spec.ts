/**
 * @fileoverview 模板库弹窗的按需加载、空态错误态、事件派发、刷新与关闭路径契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { DashboardTemplateSummary, Page } from '@dt/contracts'

import * as templatesApi from '@/api/dashboardTemplates'
import TemplateLibraryDialog from '@/pages/Home/components/TemplateLibraryDialog.vue'

/**
 * 构造测试用模板摘要数据。
 * @param id 模板标识
 * @param name 模板名称
 */
function template(id: string, name: string): DashboardTemplateSummary {
  return {
    id,
    name,
    description: null,
    category: null,
    thumbnail: null,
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

/**
 * 挂载模板库弹窗组件。
 * @param open 弹窗是否打开
 * @param canDelete 是否允许删除模板
 */
function mountDialog(open: boolean, canDelete = true) {
  return mount(TemplateLibraryDialog, {
    props: { open, canDelete },
    global: { stubs: { Teleport: true } },
  })
}

beforeEach(() => {
  vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(
    page([template('t1', '光伏总览')]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证模板库列表按需加载、空态、错误态与手动刷新。 */
describe('取数', () => {
  /** 验证弹窗关闭时不请求模板列表。 */
  it('关着的时候不取数', () => {
    mountDialog(false)

    expect(templatesApi.listDashboardTemplates).not.toHaveBeenCalled()
  })

  /** 验证弹窗打开时加载并展示模板列表。 */
  it('打开时取一次并把模板列出来', async () => {
    const wrapper = mountDialog(false)

    await wrapper.setProps({ open: true })
    await flushPromises()

    expect(templatesApi.listDashboardTemplates).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('光伏总览')
  })

  /** 验证无模板时展示空状态文案。 */
  it('一张模板都没有时给空态而不是空白', async () => {
    vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(page([]))
    const wrapper = mountDialog(true)

    await flushPromises()

    expect(wrapper.text()).toContain('暂无大屏模板')
  })

  /** 验证加载失败时展示错误信息。 */
  it('取数失败时把原因摆出来', async () => {
    vi.spyOn(templatesApi, 'listDashboardTemplates').mockRejectedValue(
      new Error('网关炸了'),
    )
    const wrapper = mountDialog(true)

    await flushPromises()

    expect(wrapper.text()).toContain('网关炸了')
  })

  /** 验证外部触发刷新时会重新请求模板列表。 */
  it('父页面删完调 reload，会再取一次', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    wrapper.vm.reload()
    await flushPromises()

    expect(templatesApi.listDashboardTemplates).toHaveBeenCalledTimes(2)
  })
})

/** 验证模板选用、删除事件与删除权限控制。 */
describe('事件', () => {
  /** 验证点击模板卡片触发使用模板事件。 */
  it('点模板卡片抛 use', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    const card = wrapper
      .findAll('button')
      .find((button) => button.text().includes('光伏总览'))
    await card?.trigger('click')

    expect(wrapper.emitted('use')?.[0]?.[0]).toMatchObject({ id: 't1' })
  })

  /** 验证点击删除按钮触发删除模板事件。 */
  it('点删除键抛 delete', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await wrapper.find('[aria-label="删除模板"]').trigger('click')

    expect(wrapper.emitted('delete')?.[0]?.[0]).toMatchObject({ id: 't1' })
  })

  /** 验证无删除权限时隐藏删除按钮及相关提示。 */
  it('没有删除码时不渲染删除键，也不承诺右上角可删', async () => {
    const wrapper = mountDialog(true, false)
    await flushPromises()

    expect(wrapper.find('[aria-label="删除模板"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('可删除模板')
  })
})

/** 验证弹窗关闭按钮与页脚关闭路径。 */
describe('弹窗自带的关闭路径', () => {
  /** 验证右上角关闭按钮触发弹窗关闭事件。 */
  it('点弹窗右上角的关闭键把 update:open(false) 转出去', async () => {
    const wrapper = mountDialog(true)

    await wrapper.find('[aria-label="关闭"]').trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  /** 验证页脚关闭按钮使用幽灵样式并触发关闭事件。 */
  it('页脚关闭按钮使用中性幽灵样式并关闭弹窗', async () => {
    const wrapper = mountDialog(true)
    const closeBtn = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '关闭')

    expect(closeBtn?.classes()).toContain('dt-btn--ghost')
    await closeBtn?.trigger('click')
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
