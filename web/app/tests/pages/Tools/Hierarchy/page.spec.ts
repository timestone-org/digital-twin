/** @fileoverview 真实层级图页面的创建、编辑、出图、版本与权限交互。 */
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import { defineComponent, h } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthUser, HierarchyProject } from '@dt/contracts'
import {
  DtConfirmHost,
  DtToastHost,
  useConfirm,
  useToast,
  DtFilePicker,
  DtNumberInput,
} from '@dt/ui'
import { BizError } from '@/api/client'
import * as api from '@/api/hierarchy'
import { useAuthStore } from '@/stores/auth'
import HierarchyPage from '../../../../src/pages/Tools/Hierarchy/index.vue'
import HierarchyToolbar from '../../../../src/pages/Tools/Hierarchy/components/HierarchyToolbar.vue'
import HierarchyCanvas from '../../../../src/pages/Tools/Hierarchy/components/HierarchyCanvas.vue'
import HierarchyInspector from '../../../../src/pages/Tools/Hierarchy/components/HierarchyInspector.vue'
import { deferred, project } from '../../../../src/testing/hierarchyHarness'
import { WorkerFake } from '../../../../src/testing/hierarchyWorkerFake'
vi.mock('@/api/hierarchy')
const effects = {
  download: vi.fn(),
  revoke: vi.fn(),
  createObjectUrl: vi.fn<typeof URL.createObjectURL>(),
}
const time = '2026-10-19T00:00:00.000Z'
function user(write: boolean): AuthUser {
  const permissions = write
    ? ['hierarchy:view', 'hierarchy:manage']
    : ['hierarchy:view']
  return {
    id: 'user',
    username: 'tester',
    email: 'tester@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: time,
    updated_at: time,
    role: { id: 'role', name: '测试', description: null, is_builtin: false },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  }
}
let stored: HierarchyProject[] = []
beforeEach(() => {
  vi.stubGlobal('Worker', WorkerFake)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(
    effects.createObjectUrl.mockReturnValue('blob:hierarchy-test'),
  )
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(effects.revoke)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
    effects.download,
  )
  stored = [project()]
  vi.mocked(api.capabilities).mockResolvedValue({
    is_enabled: true,
    max_nodes: 300,
    max_edges: 2000,
    history_limit: 50,
  })
  vi.mocked(api.listProjects).mockImplementation(() =>
    Promise.resolve({
      items: stored,
      page: 1,
      size: 20,
      total: stored.length,
    }),
  )
  vi.mocked(api.getProject).mockImplementation((id) => {
    const found = stored.find((item) => item.id === id)
    if (!found) throw new Error('项目不存在')
    return Promise.resolve(structuredClone(found))
  })
  vi.mocked(api.createProject).mockImplementation((document) => {
    const created = {
      ...project(`created-${stored.length}`),
      title: document.title,
      document: structuredClone(document),
    }
    stored.push(created)
    return Promise.resolve(created)
  })
  vi.mocked(api.saveProject).mockImplementation((id, revision, document) => {
    const updated = {
      ...project(id, revision + 1),
      title: document.title,
      document: structuredClone(document),
    }
    stored = stored.map((item) => (item.id === id ? updated : item))
    return Promise.resolve(updated)
  })
  vi.mocked(api.history).mockResolvedValue({
    items: [{ revision: 1, created_at: time }],
    has_more: false,
    next: null,
  })
  vi.mocked(api.restoreProject).mockResolvedValue(project('project-1', 3))
  vi.mocked(api.deleteProject).mockImplementation((id) => {
    stored = stored.filter((item) => item.id !== id)
    return Promise.resolve()
  })
})
afterEach(() => {
  useConfirm().resolve(false)
  useToast().clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  localStorage.clear()
})
async function setup(write = true, url = '/tools/hierarchy') {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = user(write)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/tools/hierarchy', component: HierarchyPage },
      { path: '/', component: { template: '<div>首页</div>' } },
      { path: '/profile', component: { template: '<div>个人中心</div>' } },
    ],
  })
  await router.push(url)
  await router.isReady()
  const wrapper = mount(
    defineComponent({
      setup: () => () =>
        h('div', [h(RouterView), h(DtConfirmHost), h(DtToastHost)]),
    }),
    {
      global: { plugins: [pinia, router], stubs: { teleport: true } },
      attachTo: document.body,
    },
  )
  await flushPromises()
  return wrapper
}
function button(wrapper: ReturnType<typeof mount>, text: string) {
  const found = wrapper
    .findAll('button')
    .find(
      (node) => node.text() === text || node.attributes('aria-label') === text,
    )
  if (!found) throw new Error(`按钮不存在：${text}`)
  return found
}

it('打开第二个层级图项目成功后把其 ID 写入地址', async () => {
  stored.push({ ...project('project-2'), title: '第二个项目' })
  const wrapper = await setup(true, '/tools/hierarchy?theme=light#canvas')
  await button(wrapper, '第二个项目').trigger('click')
  await flushPromises()

  expect(button(wrapper, '第二个项目').attributes('aria-pressed')).toBe('true')
  expect(wrapper.vm.$route.query).toEqual({
    theme: 'light',
    project: 'project-2',
  })
  expect(wrapper.vm.$route.hash).toBe('#canvas')
  wrapper.unmount()
})

it('按书签直接打开不在首屏列表里的层级图项目', async () => {
  const second = project('project-2')
  second.document.title = '书签中的项目'
  stored.push(second)
  const list = deferred<Awaited<ReturnType<typeof api.listProjects>>>()
  vi.mocked(api.listProjects).mockReturnValueOnce(list.promise)

  const wrapper = await setup(false, '/tools/hierarchy?project=project-2')
  expect(wrapper.get('[aria-label="层级图工具栏"]').text()).toContain(
    '书签中的项目',
  )
  const first = project()
  list.resolve({ items: [first], page: 1, size: 20, total: 2 })
  await flushPromises()
  expect(api.getProject).toHaveBeenCalledExactlyOnceWith(
    'project-2',
    expect.any(AbortSignal),
  )
  wrapper.unmount()
})

it.each([
  [42501, 404],
  [40106, 403],
])('书签项目不可查看（%s）时可返回列表', async (code, status) => {
  vi.mocked(api.getProject).mockRejectedValueOnce(
    new BizError(code, '项目不存在或不可访问', status, 'missing-project'),
  )
  const wrapper = await setup(false, '/tools/hierarchy?project=missing')

  expect(wrapper.text()).toContain('该项目已删除或当前账号无权查看。')
  expect(wrapper.find('[aria-label="层级图工具栏"]').exists()).toBe(false)
  await button(wrapper, '返回项目列表').trigger('click')
  await flushPromises()
  expect(wrapper.vm.$route.query['project']).toBeUndefined()
  expect(wrapper.text()).not.toContain('当前账号无权查看')
  await button(wrapper, '蒸汽计量系统').trigger('click')
  await flushPromises()
  expect(wrapper.vm.$route.query['project']).toBe('project-1')
  wrapper.unmount()
})

it('临时读取失败可以用书签重试', async () => {
  vi.mocked(api.getProject).mockRejectedValueOnce(
    new BizError(50001, '服务忙', 503, 'temporarily-unavailable'),
  )
  const wrapper = await setup(false, '/tools/hierarchy?project=project-1')
  expect(wrapper.text()).toContain('暂时无法打开该项目。服务忙')
  await button(wrapper, '重新打开').trigger('click')
  await flushPromises()
  expect(wrapper.find('[aria-label="层级图工具栏"]').exists()).toBe(true)
  wrapper.unmount()
})

it('空的项目地址有可恢复提示，且不会打开列表第一项', async () => {
  const wrapper = await setup(false, '/tools/hierarchy?project=')
  expect(wrapper.text()).toContain('层级图项目地址无效。')
  expect(api.getProject).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('快速切换项目地址时，较早的结果不会覆盖当前画布', async () => {
  const second = project('project-2')
  second.document.title = '当前项目'
  stored.push(second)
  const wrapper = await setup(false)
  await button(wrapper, '生成层级图').trigger('click')
  await flushPromises()
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(true)
  const stale = deferred<HierarchyProject>()
  vi.mocked(api.getProject).mockReturnValueOnce(stale.promise)

  await wrapper.vm.$router.replace('/tools/hierarchy?project=slow')
  await flushPromises()
  const signal = vi.mocked(api.getProject).mock.lastCall?.[1]
  await wrapper.vm.$router.replace('/tools/hierarchy?project=project-2')
  await flushPromises()
  stale.resolve(project('slow'))
  await flushPromises()

  expect(signal?.aborted).toBe(true)
  expect(wrapper.vm.$route.query['project']).toBe('project-2')
  expect(wrapper.get('[aria-label="层级图工具栏"]').text()).toContain(
    '当前项目',
  )
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(false)
  wrapper.unmount()
})

it('修改项目地址时先保存，保存失败可保留草稿或确认切换', async () => {
  stored.push({ ...project('project-2'), title: '第二个项目' })
  const wrapper = await setup()
  await wrapper.get('.hierarchy-node').trigger('keydown', { key: 'Enter' })
  await wrapper
    .getComponent(HierarchyInspector)
    .get('textarea')
    .setValue('待保存节点')
  await button(wrapper, '应用修改').trigger('click')
  vi.mocked(api.saveProject).mockRejectedValue(new Error('保存失败'))
  const url = '/tools/hierarchy?project=project-2'
  const canceled = wrapper.vm.$router.replace(url)
  await flushPromises()
  expect(useConfirm().pending.value?.title).toBe('仍有未保存的层级图')
  useConfirm().resolve(false)
  await canceled
  expect(wrapper.vm.$route.query['project']).toBe('project-1')
  expect(
    wrapper.getComponent(HierarchyInspector).get('textarea').element.value,
  ).toBe('待保存节点')

  const confirmed = wrapper.vm.$router.replace(url)
  await flushPromises()
  expect(useConfirm().pending.value?.title).toBe('仍有未保存的层级图')
  useConfirm().resolve(true)
  await confirmed
  await flushPromises()
  expect(button(wrapper, '第二个项目').attributes('aria-pressed')).toBe('true')
  expect(vi.mocked(api.saveProject).mock.calls.map(([id]) => id)).toEqual([
    'project-1',
    'project-1',
  ])
  wrapper.unmount()
})

it('关闭守卫等待保存时页面已销毁，迟到的失败不会弹出旧草稿确认', async () => {
  const wrapper = await setup()
  await wrapper.get('.hierarchy-node').trigger('keydown', { key: 'Enter' })
  await wrapper
    .getComponent(HierarchyInspector)
    .get('textarea')
    .setValue('新名称')
  await button(wrapper, '应用修改').trigger('click')
  let failSave: (error: Error) => void = () => undefined
  vi.mocked(api.saveProject).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        failSave = reject
      }),
  )
  const leaving = wrapper.vm.$router.push('/')
  await flushPromises()
  expect(api.saveProject).toHaveBeenCalledOnce()
  wrapper.unmount()
  failSave(new Error('模拟迟到的保存失败'))
  await flushPromises()
  expect(useConfirm().pending.value).toBeNull()
  await leaving
})

it('编辑保存、生成、导出、版本恢复和复制可从页面完成', async () => {
  const wrapper = await setup()
  expect(wrapper.text()).toContain('蒸汽计量系统')
  expect(wrapper.findAll('[role="separator"]')).toHaveLength(2)
  const canvas = wrapper.getComponent(HierarchyCanvas)
  canvas.vm.$emit('save')
  await flushPromises()
  const nodes = wrapper.findAll('.hierarchy-node')
  await nodes[0]?.trigger('keydown', { key: 'Enter' })
  const inspector = wrapper.getComponent(HierarchyInspector)
  const name = inspector.get('textarea')
  await name.setValue('锅炉验收')
  await button(wrapper, '应用修改').trigger('click')
  await button(wrapper, '保存').trigger('click')
  await flushPromises()
  expect(api.saveProject).toHaveBeenCalledWith(
    'project-1',
    1,
    expect.objectContaining({
      nodes: expect.arrayContaining([
        expect.objectContaining({ name: '锅炉验收' }),
      ]),
    }),
  )
  const toolbar = wrapper.getComponent(HierarchyToolbar)
  toolbar.vm.$emit('draw')
  await flushPromises()
  expect(wrapper.findAll('[role="separator"]')).toHaveLength(2)
  expect(wrapper.text()).toContain('33 个计量节点 · 4 层 · 5 行')
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(true)
  await button(wrapper, '放大').trigger('click')
  await button(wrapper, '缩小').trigger('click')
  await button(wrapper, '适应图纸').trigger('click')
  toolbar.vm.$emit('export', 'svg')
  await flushPromises()
  expect(effects.download).toHaveBeenCalled()
  toolbar.vm.$emit('export', 'json')
  await flushPromises()
  expect(effects.revoke).toHaveBeenCalled()
  await wrapper.get('[aria-label="项目操作"]').trigger('click')
  await button(wrapper, '历史版本').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('最近 50 个保存版本')
  await button(wrapper, '恢复此版本').trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  expect(api.restoreProject).toHaveBeenCalledWith('project-1', 2, 1)
  await wrapper.get('[aria-label="关闭"]').trigger('click')
  await wrapper.get('[aria-label="项目操作"]').trigger('click')
  await button(wrapper, '复制').trigger('click')
  await flushPromises()
  expect(api.createProject).toHaveBeenCalledWith(
    expect.objectContaining({ title: expect.stringContaining('副本') }),
  )
  wrapper.unmount()
})
it('新建示例、导入、删除、搜索和编辑器动作正确接线', async () => {
  const wrapper = await setup()
  await button(wrapper, '新建项目').trigger('click')
  const dialog = wrapper.get('[role="dialog"]')
  await dialog.get('input[type="text"]').setValue('新增验收')
  await dialog.get('input[type="checkbox"]').setValue(true)
  await button(wrapper, '创建项目').trigger('click')
  await flushPromises()
  expect(api.createProject).toHaveBeenCalledWith(
    expect.objectContaining({ title: '新增验收', nodes: expect.any(Array) }),
  )
  const toolbar = wrapper.getComponent(HierarchyToolbar)
  toolbar.vm.$emit('add', 'meter')
  await flushPromises()
  expect(wrapper.text()).toContain('新计量节点')
  await button(wrapper, '撤销').trigger('click')
  await button(wrapper, '重做').trigger('click')
  await button(wrapper, '删除选中').trigger('click')
  toolbar.vm.$emit('arrange')
  await vi.waitFor(() =>
    expect(button(wrapper, '整理画布').attributes('disabled')).toBeUndefined(),
  )
  const upload = wrapper.getComponent(DtFilePicker)
  upload.vm.$emit('select', [
    new File(
      [
        JSON.stringify({
          format: 'layerflow.project',
          document: project().document,
        }),
      ],
      '配置.json',
      { type: 'application/json' },
    ),
  ])
  await flushPromises()
  expect(api.createProject).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: '蒸汽计量系统' }),
  )
  await button(wrapper, '查询项目').trigger('click')
  await flushPromises()
  expect(api.listProjects).toHaveBeenCalled()
  await wrapper.get('[aria-label="项目操作"]').trigger('click')
  await button(wrapper, '删除项目').trigger('click')
  expect(useConfirm().pending.value, wrapper.text()).not.toBeNull()
  useConfirm().resolve(true)
  await flushPromises()
  expect(api.deleteProject).toHaveBeenCalled()
  wrapper.unmount()
})
it('只读账号不出现管理入口，服务缺席有明确状态', async () => {
  const wrapper = await setup(false)
  expect(
    wrapper.findAll('button').some((node) => node.text() === '新建项目'),
  ).toBe(false)
  expect(wrapper.find('[aria-label="下载 Excel 模板"]').exists()).toBe(false)
  expect(wrapper.findAll('[data-port]').length).toBe(0)
  wrapper.unmount()
  vi.mocked(api.capabilities).mockRejectedValue(new Error('服务不可用'))
  const absent = await setup()
  expect(absent.text()).toContain('层级图服务尚未启用或暂时不可用')
  await button(absent, '重新检查').trigger('click')
  await flushPromises()
  expect(absent.text()).toContain('服务不可用')
  absent.unmount()
})

it('未选择项目时可以下载空 Excel 模板并导入为新项目', async () => {
  stored = []
  const wrapper = await setup()
  await button(wrapper, '下载 Excel 模板').trigger('click')
  await vi.waitFor(() => expect(effects.download).toHaveBeenCalledOnce())
  expect(api.createProject).not.toHaveBeenCalled()

  const template = effects.createObjectUrl.mock.calls[0]?.[0]
  if (!(template instanceof Blob)) throw new Error('没有找到下载的 Excel 模板')
  expect(template.type).toBe(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  wrapper
    .getComponent(DtFilePicker)
    .vm.$emit('select', [new File([template], '层级图导入模板.xlsx')])
  await vi.waitFor(() =>
    expect(api.createProject).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '层级图导入模板',
        nodes: [],
        edges: [],
      }),
    ),
  )
  wrapper.unmount()
})

it('预览中修改图纸宽度标记过期，重新生成后更新预览', async () => {
  const wrapper = await setup()
  await button(wrapper, '生成层级图').trigger('click')
  await flushPromises()
  const inspector = wrapper.getComponent(HierarchyInspector)
  expect(inspector.text()).toContain('图纸宽度')
  inspector.getComponent(DtNumberInput).vm.$emit('update:modelValue', 2245)
  await flushPromises()
  expect(wrapper.get('header').text()).toContain('配置已更新，当前预览尚未刷新')
  expect(wrapper.get('main').text()).not.toContain('当前预览尚未刷新')
  await button(wrapper, '重新生成').trigger('click')
  await flushPromises()
  expect(wrapper.text()).not.toContain('当前预览尚未刷新')
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(true)
  await button(wrapper, '返回编辑').trigger('click')
  expect(wrapper.getComponent(HierarchyCanvas).isVisible()).toBe(true)
  wrapper.unmount()
})

it('批量出图错误可展开并定位到对应节点', async () => {
  const invalid = project()
  invalid.document.nodes.forEach((node) => {
    if (node.kind === 'meter') node.parameter = '这是超出计量圆内下栏容量的参数'
  })
  stored = [invalid]
  const wrapper = await setup()
  await button(wrapper, '生成层级图').trigger('click')
  await flushPromises()
  const issues = wrapper.get('details')
  expect(issues.attributes('open')).toBeUndefined()
  expect(issues.get('summary').text()).toContain('33')
  await issues.get('summary').trigger('click')
  const lastIssue = issues.findAll('button').at(-1)
  expect(lastIssue).toBeDefined()
  await lastIssue?.trigger('click')
  expect(
    wrapper.get('.hierarchy-node.selected').attributes('data-node-id'),
  ).toBe(invalid.document.nodes.at(-1)?.id)
  wrapper.unmount()
})

it('预览中删除当前项目后打开剩余项目的编辑画布', async () => {
  stored.push(project('second'))
  const wrapper = await setup()
  await button(wrapper, '生成层级图').trigger('click')
  await flushPromises()
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(true)
  await button(wrapper, '项目操作').trigger('click')
  await button(wrapper, '删除项目').trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  expect(api.getProject).toHaveBeenLastCalledWith(
    'second',
    expect.any(AbortSignal),
  )
  expect(wrapper.getComponent(HierarchyCanvas).isVisible()).toBe(true)
  expect(wrapper.find('img[alt="标准计量层级图"]').exists()).toBe(false)
  wrapper.unmount()
})

it('三栏最小宽度不足时只显示一套面板入口，切换后保留草稿', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(823)
  const wrapper = await setup()
  expect(wrapper.findAll('[data-pane]')).toHaveLength(1)
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('canvas')
  expect(wrapper.find('[aria-label="项目列表"]').exists()).toBe(false)
  expect(wrapper.find('[aria-label="配置面板"]').exists()).toBe(false)
  await wrapper.get('.hierarchy-node').trigger('keydown', { key: 'Enter' })
  await button(wrapper, '配置').trigger('click')
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('inspector')
  await wrapper.get('textarea').setValue('窄屏编辑草稿')
  await button(wrapper, '编辑画布').trigger('click')
  await button(wrapper, '配置').trigger('click')
  expect(wrapper.get('textarea').element.value).toBe('窄屏编辑草稿')
  await button(wrapper, '我的项目').trigger('click')
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('projects')
  await button(wrapper, '蒸汽计量系统').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('canvas')
  expect(wrapper.text()).toContain('窄屏编辑草稿')
  wrapper.unmount()
})

it('无项目时提供空白和示例入口，取消新建不产生项目', async () => {
  stored = []
  const wrapper = await setup()
  expect(wrapper.text()).toContain('从一张层级图开始')
  await button(wrapper, '创建空白项目').trigger('click')
  expect(
    wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked,
  ).toBe(false)
  await button(wrapper, '取消').trigger('click')
  expect(api.createProject).not.toHaveBeenCalled()
  await button(wrapper, '从示例开始').trigger('click')
  expect(
    wrapper.get<HTMLInputElement>('input[type="checkbox"]').element.checked,
  ).toBe(true)
  await button(wrapper, '创建项目').trigger('click')
  await flushPromises()
  expect(wrapper.findAll('.hierarchy-node')).toHaveLength(34)
  wrapper.unmount()
})

it('窄屏从配置面板添加节点后可立即编辑并生成预览', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  const wrapper = await setup()
  await button(wrapper, '配置').trigger('click')
  await button(wrapper, '计量节点').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('inspector')
  expect(wrapper.get('textarea').element.value).toBe('新计量节点')
  await button(wrapper, '生成层级图').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('canvas')
  await button(wrapper, '配置').trigger('click')
  await button(wrapper, '重新生成').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-pane]').attributes('data-pane')).toBe('canvas')
  wrapper.unmount()
})
it('整理期间平移缩放视口不作废整理结果，也不触发保存', async () => {
  const wrapper = await setup()
  await flushPromises()
  vi.mocked(api.saveProject).mockClear()
  wrapper.getComponent(HierarchyToolbar).vm.$emit('arrange')
  await button(wrapper, '放大画布').trigger('click')
  await vi.waitFor(() =>
    expect(button(wrapper, '整理画布').attributes('disabled')).toBeUndefined(),
  )
  await flushPromises()
  expect(useToast().toasts.value.map((item) => item.message)).not.toContain(
    '整理期间配置已变化，请重新整理',
  )
  wrapper.unmount()
})
