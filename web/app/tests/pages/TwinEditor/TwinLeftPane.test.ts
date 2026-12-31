/**
 * @fileoverview 孪生编辑器左栏测试：验证大纲展示、事件透传与文件夹重命名触发行为。
 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TwinLeftPane from '@/pages/TwinEditor/components/TwinLeftPane.vue'
import TwinOutline from '@/pages/TwinEditor/components/TwinOutline.vue'

/** 构造包含锚点与文件夹的测试配置。 */
function configOf(): TwinConfig {
  return normalizeTwinConfig({
    anchors: [{ id: 'a1', name: '进口' }],
    folders: [{ id: 'f1', kind: 'anchors', name: '温度组', itemIds: [] }],
  })
}

/**
 * 挂载左栏组件。
 * @param renamingFolderId 待进入重命名状态的文件夹标识
 */
function render(renamingFolderId: string | null = null) {
  return mount(TwinLeftPane, {
    props: {
      config: configOf(),
      selection: null,
      flaggedIds: new Set<string>(),
      renamingFolderId,
    },
  })
}

/** 左栏内容渲染测试。 */
describe('左栏', () => {
  /** 验证左栏渲染大纲区域。 */
  it('画的就是大纲', () => {
    expect(render().find('[data-test="twin-outline"]').exists()).toBe(true)
  })
})

/** 左栏大纲事件透传测试。 */
describe('事件透传', () => {
  /** 验证大纲选中事件向父组件透传。 */
  it('大纲的选中一路传上去', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="row-select"]').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'anchors', id: 'a1' },
    ])
  })

  /** 验证初始挂载已带 renamingFolderId 时不触发重命名输入框。 */
  it('挂载时带着 renamingFolderId 不拉起重命名', () => {
    expect(render('f1').find('[data-test="folder-rename"]').exists()).toBe(
      false,
    )
  })

  /** 验证 renamingFolderId 从空变为文件夹 id 时进入就地重命名。 */
  it('renamingFolderId 从 null 变成夹 id 时大纲进入就地重命名', async () => {
    const wrapper = render()

    await wrapper.setProps({ renamingFolderId: 'f1' })

    expect(wrapper.find('[data-test="folder-rename"]').exists()).toBe(true)
  })

  /** 验证条目增删改移、显隐切换与批量添加事件均向父组件透传。 */
  it('大纲的增删改移显隐与批量建各自透传', () => {
    const wrapper = render()
    const outline = wrapper.getComponent(TwinOutline)

    outline.vm.$emit('add', 'anchors')
    outline.vm.$emit('bulkAdd')
    outline.vm.$emit('remove', { kind: 'anchors', id: 'a1' })
    outline.vm.$emit('duplicate', { kind: 'anchors', id: 'a1' })
    outline.vm.$emit('move', { kind: 'anchors', id: 'a1', delta: 1 })
    outline.vm.$emit('toggleEditorVisible', { kind: 'anchors', id: 'a1' })

    expect(wrapper.emitted('add')).toEqual([['anchors']])
    expect(wrapper.emitted('bulkAdd')).toHaveLength(1)
    expect(wrapper.emitted('remove')).toEqual([[{ kind: 'anchors', id: 'a1' }]])
    expect(wrapper.emitted('duplicate')).toEqual([
      [{ kind: 'anchors', id: 'a1' }],
    ])
    expect(wrapper.emitted('move')).toEqual([
      [{ kind: 'anchors', id: 'a1', delta: 1 }],
    ])
    expect(wrapper.emitted('toggleEditorVisible')).toEqual([
      [{ kind: 'anchors', id: 'a1' }],
    ])
  })

  /** 验证文件夹相关事件均向父组件透传。 */
  it('六个文件夹事件一路透传上去', () => {
    const wrapper = render()
    const outline = wrapper.getComponent(TwinOutline)

    outline.vm.$emit('addFolder', 'anchors')
    outline.vm.$emit('renameFolder', { id: 'f1', name: '新名' })
    outline.vm.$emit('removeFolder', 'f1')
    outline.vm.$emit('moveIntoFolder', { folderId: 'f1', id: 'a1' })
    outline.vm.$emit('removeFromFolder', 'a1')
    outline.vm.$emit('createFolderWithItem', { kind: 'anchors', id: 'a1' })

    expect(wrapper.emitted('addFolder')).toEqual([['anchors']])
    expect(wrapper.emitted('renameFolder')).toEqual([
      [{ id: 'f1', name: '新名' }],
    ])
    expect(wrapper.emitted('removeFolder')).toEqual([['f1']])
    expect(wrapper.emitted('moveIntoFolder')).toEqual([
      [{ folderId: 'f1', id: 'a1' }],
    ])
    expect(wrapper.emitted('removeFromFolder')).toEqual([['a1']])
    expect(wrapper.emitted('createFolderWithItem')).toEqual([
      [{ kind: 'anchors', id: 'a1' }],
    ])
  })
})

/** 验证动画区位于能量流后、支持折叠，且仅定位操作触发取景。 */
it('动画位于能量流后，支持折叠，只有定位选中才请求取景', async () => {
  const wrapper = render()
  await wrapper.setProps({
    selection: { kind: 'anchors', id: 'a1' },
    animations: { clips: [], selected: null, status: 'ready' },
  })
  expect(wrapper.html().indexOf('data-key="flows"')).toBeLessThan(
    wrapper.html().indexOf('aria-label="模型动画"'),
  )
  const toggle = wrapper.get('[aria-label="展开或折叠模型动画"]')
  await toggle.trigger('click')
  expect(toggle.attributes('aria-expanded')).toBe('false')
  await wrapper.get('[data-test="row-select"]').trigger('click')
  expect(wrapper.emitted('focus')).toBeUndefined()
  const locate = wrapper
    .findAll('button')
    .find((button) => button.text() === '定位选中')
  await locate?.trigger('click')
  expect(wrapper.emitted('focus')).toEqual([[{ kind: 'anchors', id: 'a1' }]])
  wrapper.unmount()
})
