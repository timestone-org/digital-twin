/** @fileoverview 模型与绑定的后端分页检索、查询取消及批量未知结果保护。 */
import { deletionImpact } from '@/testing/modelingDeletionFixtures'
import type {
  ModelingBinding,
  ModelingVersionSummary,
  Page,
} from '@dt/contracts'
import * as ui from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TransportError } from '@/api/client'
import * as hierarchy from '@/api/hierarchy'
import * as modeling from '@/api/modeling'
import * as workflow from '@/api/modelingWorkflow'
import { AppShell } from '@/components/layout'
import ModelsPage from '@/pages/Modeling/Models/index.vue'
import {
  version as modelVersion,
  versionSummary,
} from '@/testing/modelingTemplateFixtures'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/modeling/models', query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: { template: '<a><slot /></a>' },
}))
const wrappers: VueWrapper[] = []
const ask = vi.fn().mockResolvedValue(true)
/**
 * 构造分页响应测试对象。
 * @param items 当前页数据项列表
 * @param total 服务端总条数
 */
function page<TRow>(items: TRow[], total = items.length): Page<TRow> {
  return { items, page: 1, size: 20, total }
}
/**
 * 构造模型版本摘要测试数据。
 * @param id 版本标识
 * @param name 版本名称
 */
function version(id = 'v1', name = '普通模型'): ModelingVersionSummary {
  return { ...versionSummary, id, name }
}
/** 构造引用非当前页版本的公式绑定测试数据。 */
function binding(): ModelingBinding {
  return {
    id: 'b1',
    fx_code: 'some_formula',
    model_version_id: 'not-on-version-page',
    model_name: '其他页的模型',
    model_version: 7,
    param_map: [],
    is_enabled: true,
    is_orphaned: false,
    created_by_name: null,
    created_at: versionSummary.created_at,
    updated_at: versionSummary.created_at,
  }
}
/** 挂载模型管理页面测试组件。 */
function open() {
  const wrapper = mount(ModelsPage, { global: { stubs: { Teleport: true } } })
  wrappers.push(wrapper)
  return wrapper
}
/**
 * 按精确文案查找组件内的按钮。
 * @param wrapper 组件包装器
 * @param label 目标按钮文案
 */
function button(wrapper: VueWrapper, label: string) {
  const target = wrapper.findAll('button').find((item) => item.text() === label)
  if (!target) throw new Error(`没有按钮${label}`)
  return target
}
beforeEach(() => {
  vi.spyOn(workflow, 'getModelingDeletionImpact').mockResolvedValue(
    deletionImpact(),
  )

  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.spyOn(hierarchy, 'capabilities').mockRejectedValue(new Error('未启用'))
  const confirm = ui.useConfirm()
  ask.mockReset().mockResolvedValue(true)
  vi.spyOn(ui, 'useConfirm').mockReturnValue({ ...confirm, ask })
  vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue(
    page([version()], 201),
  )
  vi.spyOn(modeling, 'listModelingBindings').mockResolvedValue(
    page([binding()], 83),
  )
  vi.spyOn(workflow, 'deleteModelingVersion').mockResolvedValue()
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  ui.useToast().clear()
  vi.restoreAllMocks()
})
/** 校验两个列表默认按每页 20 条查询并直接展示绑定模型名。 */
it('两个列表默认20条并使用服务端总数，绑定名称无需扫版本或N+1', async () => {
  const get = vi.spyOn(modeling, 'getModelingVersion')
  const wrapper = open()
  await flushPromises()
  expect(modeling.listModelingVersions).toHaveBeenCalledWith(
    { page: 1, size: 20, q: '', pipelineId: undefined },
    expect.any(AbortSignal),
  )
  expect(modeling.listModelingBindings).toHaveBeenCalledWith(
    { page: 1, size: 20, q: '' },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('共 201 条')
  expect(wrapper.text()).toContain('共 83 条')
  expect(wrapper.text()).toContain('其他页的模型 v7')
  expect(get).not.toHaveBeenCalled()
})
/** 校验单个列表加载失败后重试仅重新请求该列表。 */
it.each([
  { fetch: 'listModelingVersions', tab: null, recovered: '普通模型' },
  { fetch: 'listModelingBindings', tab: '公式绑定', recovered: 'some_formula' },
] as const)('$fetch 失败时重试只重读该列表', async (test) => {
  const list = vi.mocked(modeling[test.fetch])
  const other = vi.mocked(
    test.fetch === 'listModelingVersions'
      ? modeling.listModelingBindings
      : modeling.listModelingVersions,
  )
  list.mockRejectedValueOnce(new Error('列表暂不可用'))
  const wrapper = open()
  await flushPromises()
  if (test.tab !== null) await button(wrapper, test.tab).trigger('click')
  expect(wrapper.text()).toContain('加载失败')

  await button(wrapper, '重试').trigger('click')
  await flushPromises()

  expect(list).toHaveBeenCalledTimes(2)
  expect(other).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain(test.recovered)
  expect(wrapper.text()).not.toContain('加载失败')
})
/** 校验版本搜索提交至后端并回到第一页。 */
it('检索提交到后端且回第一页，不对服务端匹配结果再本地过滤', async () => {
  vi.mocked(modeling.listModelingVersions).mockImplementation((query) =>
    Promise.resolve(
      page([version('remote', query?.q ? '名称不含关键词' : '初始模型')], 201),
    ),
  )
  const wrapper = open()
  await flushPromises()
  const block = wrapper.findAll('.dt-ml-models__block')[0]
  await block
    ?.findAll('button')
    .find((item) => item.text() === '下一页')
    ?.trigger('click')
  await flushPromises()
  await wrapper
    .get('input[aria-label="搜索模型版本"]')
    .setValue('  工作流远端匹配  ')
  await wrapper.get('button[aria-label="搜索模型版本"]').trigger('click')
  await flushPromises()
  expect(modeling.listModelingVersions).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '工作流远端匹配', pipelineId: undefined },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('名称不含关键词')
  expect(
    wrapper.get('input[aria-label="搜索模型版本"]').attributes('maxlength'),
  ).toBe('128')
})
/** 校验公式绑定独立向后端检索且不触发版本列表查询。 */
it('公式绑定独立后端检索，不改变版本列表查询', async () => {
  const wrapper = open()
  await flushPromises()
  vi.mocked(modeling.listModelingVersions).mockClear()
  await wrapper
    .get('input[aria-label="搜索公式绑定"]')
    .setValue('  绑定模型名称  ')
  await wrapper.get('button[aria-label="搜索公式绑定"]').trigger('click')
  await flushPromises()
  expect(modeling.listModelingBindings).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '绑定模型名称' },
    expect.any(AbortSignal),
  )
  expect(modeling.listModelingVersions).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('some_formula')
})
/** 校验新检索取消在途旧请求且迟到响应不覆盖新结果。 */
it('新检索取消旧请求且迟到结果不覆盖当前匹配', async () => {
  let finish: ((result: Page<ModelingVersionSummary>) => void) | undefined
  let signal: AbortSignal | undefined
  vi.mocked(modeling.listModelingVersions).mockImplementation((query, given) =>
    query?.q === 'slow'
      ? new Promise((resolve) => {
          finish = resolve
          signal = given
        })
      : Promise.resolve(
          page(
            [version('fresh', query?.q === 'fast' ? '新结果' : '初始结果')],
            1,
          ),
        ),
  )
  const wrapper = open()
  await flushPromises()
  await wrapper.get('input[aria-label="搜索模型版本"]').setValue('slow')
  await wrapper.get('button[aria-label="搜索模型版本"]').trigger('click')
  await flushPromises()
  await wrapper.get('input[aria-label="搜索模型版本"]').setValue('fast')
  await wrapper.get('button[aria-label="搜索模型版本"]').trigger('click')
  await flushPromises()
  expect(signal?.aborted).toBe(true)
  finish?.(page([version('stale', '迟到旧结果')]))
  await flushPromises()
  expect(wrapper.text()).toContain('新结果')
  expect(wrapper.text()).not.toContain('迟到旧结果')
})
/** 校验删除末页最后一项后按真实总数回退到有效末页。 */
it('删除最后一页最后模型后按真实总数回到有效末页', async () => {
  let deleted = false
  vi.mocked(modeling.listModelingVersions).mockImplementation((query) =>
    Promise.resolve(
      page(
        query?.page === 2 ? (deleted ? [] : [version('last')]) : [version()],
        deleted ? 20 : 21,
      ),
    ),
  )
  vi.mocked(workflow.deleteModelingVersion).mockImplementation(() => {
    deleted = true
    return Promise.resolve()
  })
  const wrapper = open()
  await flushPromises()
  const block = wrapper.findAll('.dt-ml-models__block')[0]
  await block
    ?.findAll('button')
    .find((item) => item.text() === '下一页')
    ?.trigger('click')
  await flushPromises()
  await block?.get('button[aria-label="模型更多操作"]').trigger('click')
  await flushPromises()
  const removeItem = wrapper
    .findAll('[role="menuitem"]')
    .find((node) => node.text().trim() === '删除')
  await removeItem?.trigger('click')
  await flushPromises()
  expect(workflow.deleteModelingVersion).toHaveBeenCalledWith(
    'last',
    deletionImpact().confirmation_token,
  )
  expect(modeling.listModelingVersions).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '', pipelineId: undefined },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('普通模型')
})
/** 校验变更检索范围会清空选择但保留未知写入锁。 */
it('改变后端检索范围清除选择，但不会解除未知写入锁', async () => {
  vi.mocked(workflow.deleteModelingVersion).mockRejectedValueOnce(
    new TransportError(0, '回执丢失'),
  )
  const wrapper = open()
  await flushPromises()
  await wrapper.get('input[aria-label="选择 模型 普通模型 v1"]').setValue(true)
  await button(wrapper, '批量删除模型').trigger('click')
  await flushPromises()
  await wrapper.get('input[aria-label="搜索模型版本"]').setValue('另一个查询')
  await wrapper.get('button[aria-label="搜索模型版本"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('结果待核查')
  expect(
    wrapper.get('button[aria-label="模型更多操作"]').attributes('disabled'),
  ).toBeDefined()
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="选择 模型 普通模型 v1"]')
      .element.checked,
  ).toBe(false)
})

/** 校验两个工具条均不占标签行且保留搜索可访问名称。 */
it('两个工具条都不占标签行，搜索仍有可访问名称', async () => {
  const wrapper = open()
  await flushPromises()
  for (const toolbar of wrapper.findAll('.dt-data-view__toolbar')) {
    expect(toolbar.find('.dt-field__label').exists()).toBe(false)
  }
  expect(wrapper.find('input[aria-label="搜索模型版本"]').exists()).toBe(true)
  expect(wrapper.find('input[aria-label="搜索公式绑定"]').exists()).toBe(true)
})

/** 校验页签切换模型版本与公式绑定且同一时间仅显示一张表。 */
it('用页签切换模型版本与公式绑定，同一时间只显示一张表', async () => {
  const wrapper = open()
  await flushPromises()
  const blocks = wrapper.findAll<HTMLElement>('.dt-ml-models__block')
  const tabs = wrapper.get('[aria-label="模型分区"]')
  /** 返回两个分区块当前的可见状态。 */
  const shown = () =>
    blocks.map((block) => block.element.style.display !== 'none')
  expect(tabs.findAll('button').map((item) => item.text())).toEqual([
    '模型版本',
    '公式绑定',
  ])
  expect(shown()).toEqual([true, false])
  await button(wrapper, '公式绑定').trigger('click')
  expect(shown()).toEqual([false, true])
  await button(wrapper, '模型版本').trigger('click')
  expect(shown()).toEqual([true, false])
})

/** 校验切换页签保留另一张表的搜索词且不重新请求数据。 */
it('切换页签保留另一张表的搜索词，不重新取数', async () => {
  const wrapper = open()
  await flushPromises()
  const input = wrapper.get<HTMLInputElement>(
    'input[aria-label="搜索模型版本"]',
  )
  await input.setValue('冷机')
  const list = vi.mocked(modeling.listModelingVersions)
  const calls = list.mock.calls.length
  await button(wrapper, '公式绑定').trigger('click')
  await button(wrapper, '模型版本').trigger('click')
  await flushPromises()
  expect(input.element.value).toBe('冷机')
  expect(list.mock.calls.length).toBe(calls)
})

/** 校验文件夹分页控件保留每页 12 项请求上限。 */
it('模型文件夹使用通用页码选择，保留每页 12 个的请求上限', async () => {
  const list = vi
    .spyOn(modeling, 'listModelingVersionFolders')
    .mockResolvedValue(page([{ id: 'south', name: '南区模型' }], 36))
  const wrapper = open()
  await flushPromises()
  await wrapper.get('button[aria-label="模型文件夹"]').trigger('click')
  await flushPromises()
  const pager = wrapper.get('nav.dt-pagination[aria-label="模型文件夹分页"]')
  expect(pager.findAll('.dt-pagination__page')).toHaveLength(3)
  await pager.findAll('.dt-pagination__page')[2]?.trigger('click')
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    { page: 3, size: 12 },
    expect.any(AbortSignal),
  )
})

/** 校验按文件夹服务端筛选分页以及将模型移出文件夹。 */
it('用文件夹筛选服务器分页，也能把模型从文件夹移出', async () => {
  vi.spyOn(modeling, 'listModelingVersionFolders').mockResolvedValue(
    page([{ id: 'south', name: '南区模型' }]),
  )
  const update = vi
    .spyOn(modeling, 'updateModelingVersion')
    .mockResolvedValue({ ...modelVersion, folder_id: null })
  const wrapper = open()
  await flushPromises()
  await wrapper.get('button[aria-label="模型文件夹"]').trigger('click')
  await flushPromises()
  await button(wrapper, '南区模型').trigger('click')
  await flushPromises()
  expect(modeling.listModelingVersions).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '', pipelineId: undefined, folderId: 'south' },
    expect.any(AbortSignal),
  )
  await wrapper.get('button[aria-label="模型更多操作"]').trigger('click')
  await flushPromises()
  const moveItem = wrapper
    .findAll('[role="menuitem"]')
    .find((node) => node.text().trim() === '移动到文件夹')
  await moveItem?.trigger('click')
  await flushPromises()
  await button(wrapper, '移出文件夹').trigger('click')
  await flushPromises()
  expect(update).toHaveBeenCalledWith('v1', { folder_id: null })
  expect(wrapper.text()).not.toContain('移出文件夹')
})

/** 校验模型库页面在窄桌面视口下自动收起主导航以完整展示时间列与操作列。 */
it('窄桌面视口下自动收起主导航，保证模型版本表生成时间与操作列不被遮挡', async () => {
  const wrapper = open()
  await flushPromises()
  expect(wrapper.getComponent(AppShell).props('compactNavigationAt')).toBe(1400)
})
