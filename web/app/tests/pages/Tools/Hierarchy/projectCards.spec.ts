/** @fileoverview 项目卡片整卡激活、选中反馈与加载期间禁用。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as api from '@/api/hierarchy'
import Projects from '../../../../src/pages/Tools/Hierarchy/components/HierarchyProjects.vue'
import { useHierarchyDocument } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchyDocument'
import { useHierarchySaving } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchySaving'
import { useHierarchyProjects } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchyProjects'
import {
  deferred,
  harness,
  project,
} from '../../../../src/testing/hierarchyHarness'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

/** 挂载项目列表组件并准备默认项目数据。 */
function setup() {
  const parent = harness(() => {
    const editor = useHierarchyDocument()
    return useHierarchyProjects(useHierarchySaving(editor, () => true))
  })
  parent.state.items.value = [
    {
      id: 'water',
      title: '水',
      node_count: 10,
      revision: 34,
      updated_at: '2026-10-26T00:00:00Z',
    },
  ]
  parent.state.total.value = 1
  const wrapper = mount(Projects, {
    props: { projects: parent.state, selected: 'water' },
  })
  return { parent, wrapper }
}

/** 验证项目卡片整卡可点击且不含嵌套按钮。 */
it('项目卡片自身可点击，名称和版本不再包含独立按钮', async () => {
  const { parent, wrapper } = setup()
  const card = wrapper.get('.dt-data-view__grid > button')
  expect(card.attributes('type')).toBe('button')
  expect(card.attributes('aria-label')).toBe('水')
  expect(card.attributes('aria-pressed')).toBe('true')
  expect(card.text()).toContain('10 个 · v34')
  expect(card.find('button').exists()).toBe(false)
  await card.trigger('click')
  expect(wrapper.emitted('open')).toEqual([['water']])
  await card.get('.project-summary__meta').trigger('click')
  expect(wrapper.emitted('open')).toEqual([['water'], ['water']])
  await wrapper.setProps({ selected: 'another' })
  expect(card.attributes('aria-pressed')).toBe('false')
  wrapper.unmount()
  parent.wrapper.unmount()
})

/** 验证加载期间整卡禁用且表格视图保留核心信息。 */
it('加载期间整卡禁用，表格视图保留项目和版本信息', async () => {
  const { parent, wrapper } = setup()
  const loading = deferred<Awaited<ReturnType<typeof api.getProject>>>()
  vi.spyOn(api, 'getProject').mockReturnValueOnce(loading.promise)
  const opening = parent.state.open('water')
  await wrapper.vm.$nextTick()
  const card = wrapper.get('.dt-data-view__grid > button')
  expect(card.attributes('disabled')).toBeDefined()
  await card.trigger('click')
  expect(wrapper.emitted('open')).toBeUndefined()
  loading.resolve({ ...project('water', 34), title: '水', node_count: 10 })
  await opening
  await wrapper.get('[aria-label="表格视图"]').trigger('click')
  expect(wrapper.text()).toContain('水')
  expect(wrapper.get('tbody').text()).toContain('10 个')
  expect(wrapper.get('tbody').text()).toContain('v34')
  await wrapper.get('tbody button').trigger('click')
  expect(wrapper.emitted('open')).toEqual([['water']])
  wrapper.unmount()
  parent.wrapper.unmount()
})

/** 验证单页隐藏分页条且多页支持翻页。 */
it('单页为项目让出分页空间，多页仍可翻页', async () => {
  const { parent, wrapper } = setup()
  expect(wrapper.find('nav[aria-label="分页"]').exists()).toBe(false)
  parent.state.total.value = 21
  await wrapper.vm.$nextTick()
  const list = vi.spyOn(api, 'listProjects').mockResolvedValue({
    items: [],
    page: 2,
    size: 20,
    total: 21,
  })
  await wrapper
    .get('nav[aria-label="分页"]')
    .findAll('button')
    .find((item) => item.text() === '下一页')
    ?.trigger('click')
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ page: 2 }),
    expect.anything(),
  )
  await flushPromises()
  list.mockResolvedValue({ items: [], page: 1, size: 20, total: 20 })
  parent.state.total.value = 20
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 1 }),
    expect.anything(),
  )
  expect(wrapper.find('nav[aria-label="分页"]').exists()).toBe(false)
  wrapper.unmount()
  parent.wrapper.unmount()
})

/** 验证点击查询按钮和回车均按项目名称检索。 */
it('查询按钮和回车都按当前项目名称查询', async () => {
  const { parent, wrapper } = setup()
  const list = vi.spyOn(api, 'listProjects').mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  const input = wrapper.get('[aria-label="搜索项目"]')
  await input.setValue('蒸汽')
  await wrapper.get('button[aria-label="查询项目"]').trigger('click')
  expect(list).toHaveBeenCalledWith(
    { page: 1, size: 20, q: '蒸汽' },
    expect.anything(),
  )
  await input.setValue('空气')
  await input.trigger('keydown', { key: 'Enter' })
  expect(list).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '空气' },
    expect.anything(),
  )
  wrapper.unmount()
  parent.wrapper.unmount()
})

/** 验证查询在途时展示加载态且不禁用卡片。 */
it('查询项目在途时列表显示加载态，卡片不被禁用', async () => {
  const { parent, wrapper } = setup()
  vi.spyOn(api, 'listProjects').mockReturnValue(new Promise(() => undefined))
  void parent.state.search()
  await wrapper.vm.$nextTick()
  const view = wrapper.findAllComponents({ name: 'DtDataView' })[0]
  expect(view?.props('loading')).toBe(true)
  expect(
    wrapper.get('.dt-data-view__grid > button').attributes('disabled'),
  ).toBeUndefined()
  wrapper.unmount()
  parent.wrapper.unmount()
})
