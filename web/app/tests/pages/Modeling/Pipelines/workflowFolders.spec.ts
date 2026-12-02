/** @fileoverview 工作流文件夹的展开、目录操作与移动目标选择。 */
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'

import PipelineFolderDialog from '@/pages/Modeling/Pipelines/components/PipelineFolderDialog.vue'
import PipelineFolderRail from '@/pages/Modeling/Pipelines/components/PipelineFolderRail.vue'
import PipelineListHeader from '@/pages/Modeling/Pipelines/components/PipelineListHeader.vue'
import type {
  WorkflowFolder,
  WorkflowFolderOperation,
} from '@/pages/Modeling/Pipelines/scripts/pipelineFolderTree'

const hvac = {
  id: 'hvac',
  name: '空调预测',
  parent_id: null,
  workflow_count: 42,
}
const startup = {
  id: 'startup',
  name: '开机',
  parent_id: hvac.id,
  workflow_count: 0,
}
const stop = { id: 'stop', name: '停机', parent_id: hvac.id, workflow_count: 0 }
const energy = {
  id: 'energy',
  name: '能耗评估',
  parent_id: null,
  workflow_count: 0,
}
const folders: WorkflowFolder[] = [hvac, startup, stop, energy]
const wrappers: VueWrapper[] = []

function rail(view = 'all', canManage = true) {
  const wrapper = mount(PipelineFolderRail, {
    props: { folders, view, canManage, allCount: 46, unfiledCount: 4 },
    global: { stubs: { Teleport: true } },
  })
  wrappers.push(wrapper)
  return wrapper
}

function dialog(operation: WorkflowFolderOperation | null) {
  const wrapper = mount(PipelineFolderDialog, {
    props: { operation, folders, busy: false, error: '' },
    global: { stubs: { Teleport: true } },
    attachTo: document.body,
  })
  wrappers.push(wrapper)
  return wrapper
}

function button(wrapper: VueWrapper, label: string) {
  const element = wrapper
    .findAll('button')
    .find((item) => (item.attributes('aria-label') ?? item.text()) === label)
  if (element === undefined) throw new Error(`找不到按钮 ${label}`)
  return element
}

afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

it('切换固定视图和选中子文件夹，折叠能够独立收起子目录', async () => {
  const wrapper = rail()
  expect(button(wrapper, '全部工作流').text()).toContain('46')
  expect(button(wrapper, '全部工作流').attributes('aria-current')).toBe('page')
  await button(wrapper, '未归类').trigger('click')
  expect(wrapper.emitted('select')).toEqual([['unfiled']])
  expect(wrapper.find('button[aria-label="开机"]').exists()).toBe(false)
  expect(button(wrapper, '展开 空调预测').attributes('aria-expanded')).toBe(
    'false',
  )
  await button(wrapper, '展开 空调预测').trigger('click')
  expect(button(wrapper, '收起 空调预测').attributes('aria-expanded')).toBe(
    'true',
  )
  await button(wrapper, '开机').trigger('click')
  expect(wrapper.emitted('select')).toEqual([['unfiled'], [startup.id]])
  await wrapper.setProps({ view: startup.id })
  expect(button(wrapper, '开机').attributes('aria-current')).toBe('page')
  await button(wrapper, '收起 空调预测').trigger('click')
  expect(wrapper.find('button[aria-label="开机"]').exists()).toBe(false)
})

it('直接进入子文件夹会展开祖先，只读用户只能导航', () => {
  const wrapper = rail(startup.id, false)
  expect(button(wrapper, '收起 空调预测').attributes('aria-expanded')).toBe(
    'true',
  )
  expect(button(wrapper, '开机').attributes('aria-current')).toBe('page')
  expect(wrapper.find('button[aria-label="新建文件夹"]').exists()).toBe(false)
  expect(wrapper.find('button[aria-haspopup="menu"]').exists()).toBe(false)
})

it('父级可保留目录的展开状态，停用页面操作时仍能收起目录', async () => {
  const wrapper = rail()
  await wrapper.setProps({ expanded: new Set([hvac.id]), disabled: true })
  expect(button(wrapper, '空调预测').attributes('disabled')).toBeDefined()
  expect(button(wrapper, '新建文件夹').attributes('disabled')).toBeDefined()
  await button(wrapper, '收起 空调预测').trigger('click')
  expect(wrapper.emitted('update:expanded')).toEqual([[new Set()]])
  expect(wrapper.find('button[aria-label="开机"]').exists()).toBe(false)
})

it('新建和重命名操作可用，非空目录阻止删除', async () => {
  const wrapper = rail()
  await button(wrapper, '新建文件夹').trigger('click')
  await button(wrapper, '空调预测的文件夹操作').trigger('click')
  expect(
    button(wrapper, '删除文件夹（需先清空）').attributes('disabled'),
  ).toBeDefined()
  await button(wrapper, '新建子文件夹').trigger('click')
  expect(wrapper.emitted('create')).toEqual([[null], [hvac.id]])
  await button(wrapper, '空调预测的文件夹操作').trigger('click')
  await button(wrapper, '重命名').trigger('click')
  expect(wrapper.emitted('rename')).toEqual([[hvac]])
  await button(wrapper, '能耗评估的文件夹操作').trigger('click')
  await button(wrapper, '删除文件夹').trigger('click')
  expect(wrapper.emitted('remove')).toEqual([[energy]])
})

it('加载、错误重试和空目录有明确状态', async () => {
  const wrapper = rail()
  await wrapper.setProps({ folders: [], loading: true })
  expect(wrapper.get('[role="status"]').text()).toBe('正在加载文件夹')
  await wrapper.setProps({ loading: false, error: '无法读取文件夹' })
  expect(wrapper.get('[role="alert"]').text()).toBe('无法读取文件夹')
  await button(wrapper, '重试').trigger('click')
  expect(wrapper.emitted('retry')).toEqual([[]])
  await wrapper.setProps({ error: '' })
  expect(wrapper.text()).toContain('暂无文件夹')
})

it('新建子文件夹显示上级路径、提交去空格的名称并保留错误', async () => {
  const wrapper = dialog({ kind: 'create', parentId: hvac.id })
  await flushPromises()
  const field = wrapper.get('input')
  expect(document.activeElement).toBe(field.element)
  expect(wrapper.get('[role="dialog"]').attributes('aria-label')).toBe(
    '新建子文件夹',
  )
  expect(wrapper.text()).toContain('上级文件夹 · 空调预测')
  expect(button(wrapper, '创建文件夹').attributes('disabled')).toBeDefined()
  await field.setValue('  湿度实验  ')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('save')).toEqual([['湿度实验']])
  await wrapper.setProps({ busy: true })
  await button(wrapper, '关闭').trigger('click')
  expect(wrapper.emitted('close')).toBeUndefined()
  await wrapper.setProps({ busy: false, error: '已有同名文件夹' })
  expect(wrapper.get('[role="alert"]').text()).toBe('已有同名文件夹')
  expect(wrapper.get('input').element.value).toBe('  湿度实验  ')
  await button(wrapper, '取消').trigger('click')
  expect(wrapper.emitted('close')).toEqual([[]])
})

it('重命名默认显示旧名称，删除需单独确认', async () => {
  const wrapper = dialog({ kind: 'rename', folder: energy })
  await flushPromises()
  expect(wrapper.get('input').element.value).toBe(energy.name)
  expect(button(wrapper, '保存名称').attributes('disabled')).toBeDefined()
  await wrapper.get('input').setValue('能耗研究')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('save')).toEqual([['能耗研究']])
  await wrapper.setProps({ operation: { kind: 'remove', folder: energy } })
  expect(wrapper.text()).toContain(energy.name)
  await button(wrapper, '删除文件夹').trigger('click')
  expect(wrapper.emitted('remove')).toEqual([[]])
})

it('按名称或上级路径搜索移动目标，禁止选择当前位置，可移到未归类', async () => {
  const wrapper = dialog({ kind: 'move', count: 2, sourceFolderId: hvac.id })
  expect(wrapper.text()).toContain('2 条工作流')
  expect(button(wrapper, '空调预测').attributes('disabled')).toBeDefined()
  expect(button(wrapper, '移动').attributes('disabled')).toBeDefined()
  await wrapper.get('input').setValue('不存在')
  expect(wrapper.text()).toContain('没有匹配的文件夹')
  await wrapper.get('input').setValue('空调预测')
  expect(button(wrapper, '开机').attributes('aria-description')).toBe(
    '空调预测',
  )
  await button(wrapper, '停机').trigger('click')
  expect(button(wrapper, '停机').attributes('aria-pressed')).toBe('true')
  await button(wrapper, '移动').trigger('click')
  await wrapper.get('input').setValue('')
  expect(button(wrapper, '移动').attributes('disabled')).toBeDefined()
  await button(wrapper, '未归类').trigger('click')
  await button(wrapper, '移动').trigger('click')
  expect(wrapper.emitted('move')).toEqual([[stop.id], [null]])
})

it('目录标题显示祖先与零结果，侧栏可以独立收起和恢复', async () => {
  const wrapper = mount(PipelineListHeader, {
    props: {
      view: startup.id,
      title: startup.name,
      count: 0,
      breadcrumbs: [hvac],
      railVisible: true,
    },
  })
  wrappers.push(wrapper)
  expect(wrapper.get('h2').text()).toBe(startup.name)
  expect(wrapper.get('nav').attributes('aria-label')).toBe('工作流所在位置')
  expect(wrapper.text()).toContain('0 条')
  expect(wrapper.text()).not.toContain('全部工作流')
  await button(wrapper, hvac.name).trigger('click')
  expect(wrapper.emitted('select')).toEqual([[hvac.id]])
  await button(wrapper, '隐藏文件夹栏').trigger('click')
  expect(wrapper.emitted('toggleRail')).toEqual([[]])
  await wrapper.setProps({
    view: 'unfiled',
    title: '未归类',
    breadcrumbs: [],
    railVisible: false,
    count: null,
  })
  expect(wrapper.find('nav').exists()).toBe(false)
  expect(wrapper.get('h2').text()).toBe('未归类')
  expect(wrapper.text()).not.toContain('0 条')
  expect(button(wrapper, '显示文件夹栏').attributes('aria-expanded')).toBe(
    'false',
  )
})
