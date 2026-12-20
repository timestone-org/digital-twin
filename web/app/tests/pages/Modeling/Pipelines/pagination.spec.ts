/** @fileoverview 工作流后端页检索的取消与写后末页纠正。 */
import { deletionImpact } from '@/testing/modelingDeletionFixtures'
import type { ModelingPipelineSummary, Page } from '@dt/contracts'
import * as ui from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import * as modeling from '@/api/modeling'
import * as workflow from '@/api/modelingWorkflow'
import Pipelines from '@/pages/Modeling/Pipelines/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
  useRoute: () => route,
  RouterLink: { template: '<a><slot /></a>' },
}))
const route = reactive<{
  path: string
  query: { folder: string | undefined }
}>({ path: '/modeling/pipelines', query: { folder: undefined } })
const replace = vi.fn(({ query }: { query: typeof route.query }) => {
  route.query = query
  return Promise.resolve()
})
const wrappers: VueWrapper[] = []
const folderId = '019782a0-da36-7667-84ff-196d84e75808'
/**
 * 构造测试用工作流摘要对象。
 * @param id 工作流标识
 */
function row(id: string): ModelingPipelineSummary {
  return {
    id,
    code: id,
    name: id,
    description: null,
    node_count: 1,
    source_table_codes: [],
    created_by_name: null,
    created_at: '2026-11-04T00:00:00Z',
    updated_at: '2026-11-04T00:00:00Z',
  }
}
/**
 * 构造测试用工作流分页响应。
 * @param id 当前页唯一工作流标识
 * @param total 工作流总数量
 */
function page(id: string, total = 350): Page<ModelingPipelineSummary> {
  return { items: [row(id)], page: 1, size: 20, total }
}
/** 挂载工作流列表页面并等待首次数据加载完成。 */
async function open() {
  const wrapper = mount(Pipelines, {
    global: {
      stubs: {
        Teleport: true,
        AppShell: {
          template: '<section><slot name="sidebar" /><slot /></section>',
        },
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}
/**
 * 按显示文案查找页面中的按钮。
 * @param wrapper 组件测试包装器
 * @param text 按钮显示文案
 */
function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`缺少按钮：${text}`)
  return found
}
/**
 * 输入关键词并提交工作流检索表单。
 * @param wrapper 组件测试包装器
 * @param q 搜索关键词
 */
async function search(wrapper: VueWrapper, q: string): Promise<void> {
  await wrapper.get('input[type="search"]').setValue(q)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}
beforeEach(() => {
  route.query.folder = undefined
  replace.mockClear()
  vi.spyOn(workflow, 'getModelingDeletionImpact').mockResolvedValue(
    deletionImpact(),
  )

  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.spyOn(ui, 'useConfirm').mockReturnValue({
    ...ui.useConfirm(),
    ask: vi.fn().mockResolvedValue(true),
  })
  vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page('first'))
  vi.spyOn(modeling, 'listModelingPipelineFolders').mockResolvedValue({
    items: [
      {
        id: folderId,
        name: '项目文件夹',
        parent_id: null,
        workflow_count: 4,
        created_at: '2026-11-04T00:00:00Z',
        updated_at: '2026-11-04T00:00:00Z',
      },
    ],
    page: 1,
    size: 100,
    total: 1,
  })
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.restoreAllMocks()
})

/** 验证搜索与翻页使用独立请求信号，旧结果不覆盖且卸载时中止读取。 */
it('搜索和翻页使用新读取信号，旧搜索迟到不会覆盖，卸载取消当前请求', async () => {
  const list = vi.mocked(modeling.listModelingPipelines)
  const wrapper = await open()
  await button(wrapper, '下一页').trigger('click')
  await flushPromises()
  let finish: ((result: Page<ModelingPipelineSummary>) => void) | undefined
  list
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValueOnce(page('new'))
  await search(wrapper, 'old')
  const oldSignal = list.mock.calls.at(-1)?.[1]
  await search(wrapper, 'new')
  expect(oldSignal?.aborted).toBe(true)
  finish?.(page('old'))
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: 'new', includeInstances: false },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('new')
  expect(wrapper.text()).not.toContain('old')
  list.mockImplementationOnce(() => new Promise(() => {}))
  await search(wrapper, 'pending')
  const signal = list.mock.calls.at(-1)?.[1]
  wrapper.unmount()
  wrappers.splice(wrappers.indexOf(wrapper), 1)
  expect(signal?.aborted).toBe(true)
})

/** 验证批量删空末页后先刷新当页再回退并保留当前后端检索条件。 */
it('批量删完末页后先刷新该页再回退，保留后端检索条件', async () => {
  const list = vi.mocked(modeling.listModelingPipelines)
  let deleted = false
  list.mockImplementation((query = {}) =>
    Promise.resolve({
      items: query.page === 2 ? (deleted ? [] : [row('last')]) : [row('kept')],
      total: deleted ? 20 : 21,
      page: query.page ?? 1,
      size: 20,
    }),
  )
  vi.spyOn(modeling, 'deleteModelingPipeline').mockImplementation(() => {
    deleted = true
    return Promise.resolve()
  })
  const wrapper = await open()
  await search(wrapper, '  kept-server-scope  ')
  await button(wrapper, '下一页').trigger('click')
  await flushPromises()
  await wrapper.get('input[aria-label="选择本页"]').setValue(true)
  await button(wrapper, '批量删除工作流').trigger('click')
  await flushPromises()
  expect(modeling.deleteModelingPipeline).toHaveBeenCalledExactlyOnceWith(
    'last',
    deletionImpact().confirmation_token,
  )
  expect(list.mock.calls.map(([query]) => query?.page)).toEqual([1, 1, 2, 2, 1])
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: 'kept-server-scope', includeInstances: false },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('kept')
  expect(wrapper.text()).toContain('已选择 0 项')
  expect(button(wrapper, '批量删除工作流').attributes('disabled')).toBeDefined()
})

/** 验证切换文件夹重置到第一页并将当前目录范围同步到路由查询参数。 */
it('切换文件夹从第一页查询并将范围写入地址栏', async () => {
  const list = vi.mocked(modeling.listModelingPipelines)
  const wrapper = await open()
  await button(wrapper, '下一页').trigger('click')
  await flushPromises()
  await wrapper.get('button[aria-label="项目文件夹"]').trigger('click')
  await flushPromises()
  expect(replace).toHaveBeenLastCalledWith({ query: { folder: folderId } })
  expect(
    wrapper.get('button[aria-label="项目文件夹"]').attributes('aria-current'),
  ).toBeDefined()
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '', includeInstances: false, folderId },
    expect.any(AbortSignal),
  )
  await wrapper.get('button[aria-label="未归类"]').trigger('click')
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '', includeInstances: false, folderId: 'root' },
    expect.any(AbortSignal),
  )
  await wrapper.get('button[aria-label="全部工作流"]').trigger('click')
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '', includeInstances: false },
    expect.any(AbortSignal),
  )
})
