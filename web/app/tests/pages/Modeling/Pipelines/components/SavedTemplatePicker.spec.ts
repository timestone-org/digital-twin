/** @fileoverview 已保存模板的分页、选择和异步生命周期契约。 */
import type { ModelingTemplate, Page } from '@dt/contracts'
import { DtPagination, useConfirm, useToast } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as api from '@/api/modelingTemplates'
import { BizError } from '@/api/client'
import SavedTemplatePicker from '@/pages/Modeling/Pipelines/components/SavedTemplatePicker.vue'

/**
 * 构造测试用已保存模板对象。
 * @param name 模板名称与标识
 * @param isEnabled 模板是否处于启用状态
 */
function template(name: string, isEnabled = true): ModelingTemplate {
  return {
    id: name,
    pipeline_id: 'source',
    code: name,
    name,
    description: `${name}用途`,
    version: 2,
    node_count: 6,
    task: 'regression',
    is_enabled: isEnabled,
    created_by_name: '分析员',
    created_at: '2026-11-03T00:00:00Z',
    updated_at: '2026-11-03T00:00:00Z',
  }
}

/**
 * 构造测试用模板分页响应。
 * @param items 当前页模板列表
 * @param total 模板总数量
 */
function page(
  items: ModelingTemplate[],
  total = items.length,
): Page<ModelingTemplate> {
  return { items, page: 1, size: 20, total }
}

/** 创建可控完成的延时 Promise 包装对象。 */
function deferred<TResult>() {
  let finish: ((value: TResult) => void) | undefined
  const promise = new Promise<TResult>((resolve) => {
    finish = resolve
  })
  return {
    promise,
    /**
     * 以指定结果完成当前延时 Promise。
     * @param value 完成时返回的结果值
     */
    resolve(value: TResult) {
      if (!finish) throw new Error('请求未开始')
      finish(value)
    },
  }
}

afterEach(() => {
  useConfirm().resolve(false)
  useToast().clear()
  vi.restoreAllMocks()
})

/** 验证已保存模板按固定版本可选、停用项不可选并展示总数分页。 */
it('按固定版本选择命名模板，停用模板不可使用并展示总数分页', async () => {
  vi.spyOn(api, 'listTemplates').mockResolvedValue(
    page([template('能耗模板'), template('旧模板', false)], 25),
  )
  const wrapper = mount(SavedTemplatePicker, { props: { selectedKey: '' } })
  await flushPromises()
  expect(wrapper.getComponent(DtPagination).props()).toMatchObject({
    page: 1,
    size: 20,
    total: 25,
  })
  expect(
    wrapper
      .get('button[aria-label="选择模板 旧模板 v2"]')
      .attributes('disabled'),
  ).toBeDefined()
  expect(wrapper.find('button[aria-label^="删除模板"]').exists()).toBe(false)
  await wrapper
    .get('button[aria-label="选择模板 能耗模板 v2"]')
    .trigger('click')
  expect(wrapper.emitted('select')).toEqual([
    [{ key: 'saved:能耗模板', label: '能耗模板 v2' }],
  ])
  wrapper.unmount()
})

/** 验证删除模板须经确认，删除中锁定操作并在末页清空后回退。 */
it('删除须确认，进行中禁用选择和重复删除，成功回到筛选结果的最后一页', async () => {
  const read = vi
    .spyOn(api, 'listTemplates')
    .mockResolvedValueOnce(page([], 0))
    .mockResolvedValueOnce(page([template('其他冷机')], 21))
    .mockResolvedValueOnce(page([template('冷机模板')], 21))
    .mockResolvedValueOnce(page([], 20))
    .mockResolvedValueOnce(page([template('其他冷机')], 20))
  const pending = deferred<void>()
  const remove = vi
    .spyOn(api, 'deleteTemplate')
    .mockReturnValue(pending.promise)
  const wrapper = mount(SavedTemplatePicker, {
    props: { selectedKey: 'saved:冷机模板', canManage: true },
    attachTo: document.body,
  })
  await flushPromises()
  await wrapper.get('input').setValue('冷机')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  wrapper.getComponent(DtPagination).vm.$emit('update:page', 2)
  await flushPromises()
  const button = wrapper.get('button[aria-label="删除模板 冷机模板 v2"]')
  const confirmation = useConfirm()
  await button.trigger('click')
  expect(confirmation.pending.value?.message).toContain('冷机模板 v2')
  expect(confirmation.anchor.value).toBe(button.element)
  confirmation.resolve(false)
  await flushPromises()
  expect(remove).not.toHaveBeenCalled()
  await button.trigger('click')
  confirmation.resolve(true)
  await flushPromises()
  expect(button.attributes('disabled')).toBeDefined()
  expect(
    wrapper
      .get('button[aria-label="选择模板 冷机模板 v2"]')
      .attributes('disabled'),
  ).toBeDefined()
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    '冷机模板',
    expect.any(AbortSignal),
  )
  pending.resolve()
  await flushPromises()
  expect(read.mock.calls.slice(-2).map(([query]) => query)).toEqual([
    { page: 2, size: 20, q: '冷机' },
    { page: 1, size: 20, q: '冷机' },
  ])
  expect(wrapper.emitted('deleted')).toEqual([['saved:冷机模板']])
  expect(wrapper.text()).toContain('其他冷机')
  expect(wrapper.text()).not.toContain('冷机模板')
  wrapper.unmount()
})

/** 验证模板被历史实例引用导致删除失败时提示冲突并保留目录项。 */
it('处理历史实例引用冲突后保留模板和目录', async () => {
  const read = vi
    .spyOn(api, 'listTemplates')
    .mockResolvedValue(page([template('旧模板', false)]))
  vi.spyOn(api, 'deleteTemplate').mockRejectedValue(
    new BizError(42409, '模板仍被历史模型实例引用', 409, ''),
  )
  const wrapper = mount(SavedTemplatePicker, {
    props: { selectedKey: '', canManage: true },
    attachTo: document.body,
  })
  await flushPromises()
  const button = wrapper.get('button[aria-label="删除模板 旧模板 v2"]')
  await button.trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  expect(useToast().toasts.value.at(-1)?.message).toBe(
    '模板仍被历史模型实例引用',
  )
  expect(button.attributes('disabled')).toBeUndefined()
  expect(wrapper.emitted('deleted')).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

/** 验证点击搜索按钮会按当前关键词筛选并重置到第一页。 */
it('点击搜索图标实际筛选并重置分页，按钮使用字段actions插槽', async () => {
  const read = vi
    .spyOn(api, 'listTemplates')
    .mockResolvedValue(page([template('能耗模板')], 25))
  const wrapper = mount(SavedTemplatePicker, { props: { selectedKey: '' } })
  await flushPromises()
  wrapper.getComponent(DtPagination).vm.$emit('update:page', 2)
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith(
    { page: 2, size: 20, q: '' },
    expect.any(AbortSignal),
  )
  await wrapper.get('input[type="search"]').setValue('  能耗  ')
  await wrapper.get('button[aria-label="搜索"]').trigger('click')
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '能耗' },
    expect.any(AbortSignal),
  )
  expect(wrapper.get('button[aria-label="搜索"]').attributes('type')).toBe(
    'button',
  )
  expect(read).toHaveBeenCalledTimes(3)
  expect(wrapper.get('button[aria-label="搜索"]').classes()).toContain(
    'dt-btn--icon-only',
  )
  expect(
    wrapper.get('button[aria-label="搜索"]').element.closest('.dt-field'),
  ).toBe(wrapper.get('input[type="search"]').element.closest('.dt-field'))
  wrapper.unmount()
})

/** 验证真实点击搜索按钮仅触发一次查询且保留表单回车提交能力。 */
it('已挂载表单的真实点击只搜索一次，表单提交入口继续可用', async () => {
  const read = vi.spyOn(api, 'listTemplates').mockResolvedValue(page([]))
  const wrapper = mount(SavedTemplatePicker, {
    props: { selectedKey: '' },
    attachTo: document.body,
  })
  await flushPromises()
  await wrapper.get('input[type="search"]').setValue('能耗')
  const searchButton = wrapper.get('button[aria-label="搜索"]').element
  if (!(searchButton instanceof HTMLButtonElement))
    throw new Error('缺少原生搜索按钮')
  searchButton.click()
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '能耗' },
    expect.any(AbortSignal),
  )
  await wrapper.get('input[type="search"]').setValue('冷机')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(3)
  expect(read).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '冷机' },
    expect.any(AbortSignal),
  )
  wrapper.unmount()
})

/** 验证目录加载失败支持重试，空目录提示保存模板的入口位置。 */
it('加载失败可重试，空目录说明保存模板的位置', async () => {
  vi.spyOn(api, 'listTemplates')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page([]))
  const wrapper = mount(SavedTemplatePicker, { props: { selectedKey: '' } })
  await flushPromises()
  expect(wrapper.text()).toContain('请求失败')
  const retry = wrapper.get('button[aria-label="重试"]')
  expect(retry.classes()).toContain('dt-btn--icon-only')
  await retry.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('还没有已保存模板')
  expect(wrapper.text()).toContain('保存为模板')
  wrapper.unmount()
})

/** 验证较慢返回的旧搜索结果不会覆盖较新的搜索结果。 */
it('较慢的旧搜索不能覆盖较新的搜索结果', async () => {
  const older = deferred<Page<ModelingTemplate>>()
  const newer = deferred<Page<ModelingTemplate>>()
  vi.spyOn(api, 'listTemplates')
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise)
  const wrapper = mount(SavedTemplatePicker, { props: { selectedKey: '' } })
  await wrapper.get('input').setValue('新')
  await wrapper.get('form').trigger('submit')
  newer.resolve(page([template('新模板')]))
  await flushPromises()
  older.resolve(page([template('过期模板')]))
  await flushPromises()
  expect(wrapper.text()).toContain('新模板')
  expect(wrapper.text()).not.toContain('过期模板')
  wrapper.unmount()
})

/** 验证卸载选择器时会中止尚未完成的目录请求。 */
it('关闭选择器中止未完成目录请求', async () => {
  const pending = deferred<Page<ModelingTemplate>>()
  let requestSignal: AbortSignal | undefined
  vi.spyOn(api, 'listTemplates').mockImplementation((_query, signal) => {
    requestSignal = signal
    return pending.promise
  })
  const wrapper = mount(SavedTemplatePicker, { props: { selectedKey: '' } })
  wrapper.unmount()
  expect(requestSignal?.aborted).toBe(true)
  pending.resolve(page([template('晚返回的模板')]))
  await flushPromises()
})
