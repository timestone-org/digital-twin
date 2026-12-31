/** @fileoverview 验证工作流列表页的加载渲染、分页检索、复制新建、视图切换与权限控制。 */
import { PERMISSION_CODES } from '@dt/contracts'
import { DtInput } from '@dt/ui'
import type {
  ModelingPipeline,
  ModelingPipelineSummary,
  Page,
} from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as modeling from '@/api/modeling'
import PipelinesPage from '@/pages/Modeling/Pipelines/index.vue'
import PipelineFormDialog from '@/pages/Modeling/Pipelines/components/PipelineFormDialog.vue'
import PipelineCard from '@/pages/Modeling/Pipelines/components/PipelineCard.vue'
import PublishTemplateDialog from '@/pages/Modeling/components/PublishTemplateDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { NAV_ITEMS } from '@/components/layout/navItems'

const STAMP = '2026-01-01T00:00:00.000Z' // 示例时间戳
const push = vi.fn() // 路由跳转桩函数

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  useRoute: () => ({ path: '/modeling/pipelines', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造示例工作流摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function pipeline(
  over: Partial<ModelingPipelineSummary> = {},
): ModelingPipelineSummary {
  return {
    id: 'p1',
    code: 'energy_fit',
    name: '能耗回归',
    description: null,
    node_count: 5,
    source_table_codes: ['energy_log'],
    created_by_name: '张三',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造工作流分页响应数据。
 * @param items 当前页工作流条目
 * @param total 工作流总记录数
 */
function page(
  items: ModelingPipelineSummary[],
  total = items.length,
): Page<ModelingPipelineSummary> {
  return { items, page: 1, size: 20, total }
}

/**
 * 为当前登录态写入指定权限集合。
 * @param permissions 授予的权限编码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
    role: { name: 'r', description: '' },
  } as never
  auth.accessToken = 'token'
}

/**
 * 打开工作流更多操作菜单并点击指定菜单项。
 * @param wrapper 已挂载的页面包装器
 * @param label 目标菜单项文本
 */
async function selectMore(wrapper: VueWrapper, label: string): Promise<void> {
  const trigger = wrapper.find('button[aria-label="工作流更多操作"]')
  if (!trigger.exists()) throw new Error('缺少更多操作菜单')
  await trigger.trigger('click')
  await flushPromises()
  const action = wrapper
    .findAll('[role="menuitem"]')
    .find((item) => item.text() === label)
  if (!action) throw new Error(`缺少菜单操作：${label}`)
  await action.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  push.mockClear()
  localStorage.removeItem('dt.view-mode.modeling-pipelines')
  setActivePinia(createPinia())
  vi.spyOn(modeling, 'listModelingPipelineFolders').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 100,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 工作流列表页功能与权限契约。 */
describe('流水线列表', () => {
  /** 验证导入与新建按钮文案清晰且导入入口打开弹窗。 */
  it('导入与新建使用清晰的按钮文字，导入入口打开弹窗', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    const entry = wrapper.get('button[aria-label="导入 JSON"]')
    expect(entry.text()).toBe('导入 JSON')
    expect(
      wrapper.findAll('button').some((item) => item.text() === '新建工作流'),
    ).toBe(true)
    await entry.trigger('click')
    expect(wrapper.text()).toContain('导入工作流 JSON')
    wrapper.unmount()
  })

  /** 验证窄桌面视口下折叠全局主导航为菜单入口并收紧工作流表格最小宽度，同时保留文件夹侧栏。 */
  it('720p 窄桌面视口将主导航收拢至紧凑菜单并收紧表格最小宽', async () => {
    const query = window.matchMedia('(max-width: 1400px)')
    vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.find('button[aria-label="打开主导航"]').exists()).toBe(true)
    expect(wrapper.find('nav[aria-label="工作流文件夹"]').exists()).toBe(true)
    expect(wrapper.get('table').attributes('style')).toContain('55rem')
    const cols = wrapper.findAll('colgroup col')
    expect(cols.at(-2)?.attributes('style')).toContain('10.5rem')
    wrapper.unmount()
  })

  /** 验证具有设计权限时可从现有工作流打开复制表单。 */
  it('有设计权限时可从现有流水线打开复制表单', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await selectMore(wrapper, '复制工作流')
    const dialog = wrapper.getComponent(PipelineFormDialog)
    expect(dialog.props('draft')).toEqual({
      id: null,
      sourcePipelineId: 'p1',
      code: expect.stringMatching(/^model_[a-f0-9]{32}$/),
      name: '能耗回归 副本',
      description: '',
    })
    expect(wrapper.text()).toContain('复制并进入流程图')
    wrapper.unmount()
  })

  /** 验证提交复制表单后创建新工作流并跳转而不改动原件。 */
  it('提交复制表单后打开新副本，原流水线不被更新', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    const source: ModelingPipeline = {
      ...pipeline(),
      graph: { format_version: '1.0', nodes: [], edges: [] },
    }
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(source)
    const create = vi
      .spyOn(modeling, 'createModelingPipeline')
      .mockResolvedValue({
        ...source,
        id: 'copy-1',
        code: 'copy_energy',
        name: '能耗分析改进版',
      })
    const update = vi.spyOn(modeling, 'updateModelingPipeline')
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await selectMore(wrapper, '复制工作流')
    const dialog = wrapper.getComponent(PipelineFormDialog)
    const draft = dialog.props('draft')
    if (!draft) throw new Error('复制表单未打开')
    dialog.vm.$emit(
      'submit',
      { ...draft, code: 'copy_energy', name: '能耗分析改进版' },
      '',
    )
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      code: 'copy_energy',
      name: '能耗分析改进版',
      description: null,
      graph: source.graph,
    })
    expect(update).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/modeling/pipelines/copy-1')
    wrapper.unmount()
  })

  /** 验证仅具查看权限时隐藏复制入口。 */
  it('只读权限不显示已有流水线的复制入口', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    expect(wrapper.text()).toContain('能耗回归')
    expect(wrapper.find('button[aria-label="复制工作流"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证点击打开按钮进入原工作流画布且不触发复制。 */
  it('打开流程图仍进入原流水线，并且不创建副本', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    const create = vi.spyOn(modeling, 'createModelingPipeline')
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    const open = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '打开工作流')
    if (!open) throw new Error('缺少打开流程图按钮')
    await open.trigger('click')
    expect(push).toHaveBeenCalledWith('/modeling/pipelines/p1')
    expect(create).not.toHaveBeenCalled()
    expect(wrapper.getComponent(PipelineFormDialog).props('draft')).toBeNull()
    wrapper.unmount()
  })

  /** 验证复制失败时保留用户输入并在修正编码后可重试成功。 */
  it('复制创建失败保留用户修改，修正编码后重试进入副本', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    const source: ModelingPipeline = {
      ...pipeline(),
      graph: { format_version: '1.0', nodes: [], edges: [] },
    }
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(source)
    const create = vi
      .spyOn(modeling, 'createModelingPipeline')
      .mockRejectedValueOnce(new Error('duplicate code'))
      .mockResolvedValueOnce({ ...source, id: 'copy-retry' })
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await selectMore(wrapper, '复制工作流')
    /**
     * 按标签查找复制表单中的输入框。
     * @param label 输入框显示标签
     */
    function input(label: string) {
      const field = wrapper
        .getComponent(PipelineFormDialog)
        .findAllComponents(DtInput)
        .find((item) => item.props('label') === label)
      if (!field) throw new Error(`缺少输入框：${label}`)
      return field.get('input')
    }
    await input('工作流名称').setValue('修改后的副本')
    await input('编码').setValue('conflicting_code')
    await wrapper.getComponent(PipelineFormDialog).get('form').trigger('submit')
    await flushPromises()
    expect(input('工作流名称').element.value).toBe('修改后的副本')
    expect(input('编码').element.value).toBe('conflicting_code')
    expect(push).not.toHaveBeenCalled()
    await input('编码').setValue('new_copy_code')
    await wrapper.getComponent(PipelineFormDialog).get('form').trigger('submit')
    await flushPromises()
    expect(create).toHaveBeenLastCalledWith({
      code: 'new_copy_code',
      name: '修改后的副本',
      description: null,
      graph: source.graph,
    })
    expect(push).toHaveBeenCalledWith('/modeling/pipelines/copy-retry')
    wrapper.unmount()
  })

  /** 验证工作流入口展示文件夹导航且管理页保持侧栏直达。 */
  it('工作流入口展示文件夹导航，各管理页从侧栏直接进入', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    const folders = wrapper.get('nav[aria-label="工作流文件夹"]')
    expect(folders.text()).toContain('全部工作流')
    expect(folders.text()).toContain('未归类')
    expect(wrapper.get('header.dt-ml-list__header h2').text()).toBe(
      '全部工作流',
    )
    expect(wrapper.text()).toContain('历史实例')
    expect(modeling.listModelingPipelines).toHaveBeenCalledWith(
      {
        page: 1,
        size: 20,
        q: '',
        includeInstances: false,
      },
      expect.any(AbortSignal),
    )
    expect(wrapper.find('nav[aria-label="分析建模导航"]').exists()).toBe(false)
    expect(
      NAV_ITEMS.find((item) => item.key === 'modeling')?.children?.map(
        (item) => item.to,
      ),
    ).toEqual([
      '/modeling/pipelines',
      '/modeling/runs',
      '/modeling/models',
      '/modeling/services',
    ])
    wrapper.unmount()
  })

  /** 验证文件夹与列表为独立卡片且支持收起展开。 */
  it('文件夹和工作流是可独立收起的两张卡片，列表操作留在右卡', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage)
    await flushPromises()

    const leftCard = '[data-pane="folders"] > .dt-card'
    const rightCard = '[data-pane="workflows"] > .dt-card'
    expect(
      wrapper.get(leftCard).find('nav[aria-label="工作流文件夹"]').exists(),
    ).toBe(true)
    const list = wrapper.get(rightCard)
    expect(list.find('button[aria-label="导入 JSON"]').exists()).toBe(true)
    expect(list.find('.dt-data-view__panel.dt-card').exists()).toBe(true)
    expect(list.text()).toContain('共 0 条工作流')
    await list.get('button[aria-expanded="true"]').trigger('click')
    expect(wrapper.find(leftCard).exists()).toBe(false)
    expect(list.find('input[aria-label="搜索工作流"]').exists()).toBe(true)
    await list.get('button[aria-expanded="false"]').trigger('click')
    expect(wrapper.get(leftCard).text()).toContain('全部工作流')
    wrapper.unmount()
  })

  /** 验证卡片与表格视图均支持一致的保存为模板操作。 */
  it('卡片视图使用独立信息卡与底部操作，保存模板入口在两种视图中一致', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline({ description: '按温度和负荷预测能耗' })]),
    )
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage, {
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.get('[aria-label="卡片视图"]').trigger('click')
    const card = wrapper.getComponent(PipelineCard)
    expect(card.text()).toContain('按温度和负荷预测能耗')
    expect(card.get('footer').text()).toContain('打开工作流')
    expect(card.get('.pipeline-card__body').find('button').exists()).toBe(false)
    await selectMore(wrapper, '保存为模板')
    expect(
      wrapper.getComponent(PublishTemplateDialog).props('pipeline'),
    ).toMatchObject({ id: 'p1', name: '能耗回归' })
    wrapper.getComponent(PublishTemplateDialog).vm.$emit('close')
    await flushPromises()
    expect(
      wrapper.getComponent(PublishTemplateDialog).props('pipeline'),
    ).toBeNull()
    await wrapper.get('[aria-label="表格视图"]').trigger('click')
    expect(wrapper.findComponent(PipelineCard).exists()).toBe(false)
    await selectMore(wrapper, '保存为模板')
    expect(
      wrapper.getComponent(PublishTemplateDialog).props('pipeline'),
    ).toMatchObject({ id: 'p1' })
    wrapper.unmount()
  })

  /** 验证选择设计模板创建后直接跳转新建工作流画布。 */
  it('按设计模板创建成功后直接打开返回的流水线画布', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    vi.spyOn(modeling, 'createModelingPipeline').mockResolvedValue({
      ...pipeline(),
      graph: { format_version: '1.0', nodes: [], edges: [] },
    })
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    wrapper.getComponent(PipelineFormDialog).vm.$emit(
      'submit',
      {
        id: null,
        code: 'energy_fit',
        name: '能耗回归',
        description: '',
      },
      'regression',
    )
    await flushPromises()
    expect(push).toHaveBeenCalledWith('/modeling/pipelines/p1')
    expect(modeling.createModelingPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        graph: expect.objectContaining({
          nodes: expect.arrayContaining([
            expect.objectContaining({ operator: 'linear_regression' }),
          ]),
        }),
      }),
    )
    wrapper.unmount()
  })
  /** 验证列表加载后渲染工作流名称及来源台账。 */
  it('取回之后名称与取自的台账都在页面上', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = mount(PipelinesPage)
    await flushPromises()

    expect(wrapper.text()).toContain('能耗回归')
    expect(wrapper.text()).toContain('energy_log')
  })

  /** 验证提交搜索关键词后由后端过滤并完整展示返回结果。 */
  it('后端检索可返回首屏以外的工作流，并按后端结果完整呈现', async () => {
    const list = vi
      .spyOn(modeling, 'listModelingPipelines')
      .mockResolvedValueOnce(page([pipeline()], 350))
      .mockResolvedValueOnce(
        page([
          pipeline({
            id: 'remote-350',
            code: 'server-match',
            name: '后端匹配结果',
          }),
        ]),
      )
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    await wrapper.get('input[type="search"]').setValue('  energy_fit  ')
    expect(list).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('能耗回归')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(
      { page: 1, size: 20, q: 'energy_fit', includeInstances: false },
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('后端匹配结果')
    expect(wrapper.text()).not.toContain('能耗回归')
    wrapper.unmount()
  })

  /** 验证分页组件展示总数并支持翻页拉取后续页数据。 */
  it('分页显示总数，后续资源通过翻页获取', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()], 350),
    )
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = mount(PipelinesPage)
    await flushPromises()
    expect(wrapper.text()).not.toContain('工作流没取回来')
    const next = wrapper
      .findAll('button')
      .find((item) => item.text() === '下一页')
    if (!next) throw new Error('缺少下一页')
    await next.trigger('click')
    await flushPromises()
    expect(modeling.listModelingPipelines).toHaveBeenLastCalledWith(
      { page: 2, size: 20, q: '', includeInstances: false },
      expect.any(AbortSignal),
    )
    wrapper.unmount()
  })

  /** 验证仅有查看权限时隐藏新建入口并展示只读提示。 */
  it('只有读码时不给「新建」，并留一句说明', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = mount(PipelinesPage)
    await flushPromises()

    expect(wrapper.text()).not.toContain('新建工作流')
    expect(wrapper.find('button[aria-label="复制工作流"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
  })

  /** 验证具备管理权限时展示新建工作流按钮。 */
  it('有写码就给「新建」', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])

    const wrapper = mount(PipelinesPage)
    await flushPromises()

    expect(wrapper.text()).toContain('新建工作流')
  })

  /** 验证无工作流数据时展示空态引导。 */
  it('一条都没有时劝人去建，而不是显示一张空表', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(page([]))
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = mount(PipelinesPage)
    await flushPromises()

    expect(wrapper.text()).toContain('暂无工作流')
  })

  /** 验证筛选无匹配结果时不展示首次建项空态引导。 */
  it('筛出来是空的时候不劝人去建——那是关键词的问题', async () => {
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue(
      page([pipeline()]),
    )
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = mount(PipelinesPage)
    await flushPromises()

    await wrapper.find('input[type="search"]').setValue('对不上的词')
    await flushPromises()

    expect(wrapper.text()).not.toContain('暂无工作流')
  })
})
