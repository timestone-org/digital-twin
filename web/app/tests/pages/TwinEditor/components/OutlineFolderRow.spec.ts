/**
 * @fileoverview 文件夹行组件测试：验证展示、折叠、就地重命名交互及菜单动作派发。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import OutlineFolderRow from '@/pages/TwinEditor/components/OutlineFolderRow.vue'
import type { TwinOutlineFolderView } from '@/pages/TwinEditor/scripts/outlineNodes'

/**
 * 构造测试用文件夹视图数据。
 * @param over 需要覆盖的字段
 */
function folder(
  over: Partial<TwinOutlineFolderView> = {},
): TwinOutlineFolderView {
  return {
    key: 'folder:f1',
    id: 'f1',
    kind: 'anchors',
    label: '温度组',
    rows: [],
    ...over,
  }
}

/** 文件夹行组件渲染属性覆盖项。 */
interface Over {
  folder?: Partial<TwinOutlineFolderView>
  collapsed?: boolean
  renaming?: boolean
  slices?: { before: string; match: string; after: string } | null
  countText?: string
}

/**
 * 挂载文件夹行组件。
 * @param over 覆盖默认属性的配置
 */
function render(over: Over = {}) {
  return mount(OutlineFolderRow, {
    props: {
      folder: folder(over.folder ?? {}),
      collapsed: over.collapsed ?? false,
      renaming: over.renaming ?? false,
      slices: over.slices ?? null,
      countText: over.countText ?? '2',
    },
    attachTo: document.body,
  })
}

/** 已挂载文件夹行包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 切换至就地重命名状态。
 * @param wrapper 组件包装器
 */
async function startRenaming(wrapper: Wrapper): Promise<void> {
  await wrapper.setProps({ renaming: true })
}

/**
 * 查找包含指定文案的菜单项。
 * @param label 菜单项文案片段
 */
function menuItem(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.includes(label) === true,
  )
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 文件夹行展示与折叠测试。 */
describe('展示', () => {
  /** 验证展示文件夹名称、成员计数及展开态开关。 */
  it('夹名、计数与折叠开关都画出来', () => {
    const wrapper = render()

    expect(wrapper.get('[data-test="folder-name"]').text()).toBe('温度组')
    expect(wrapper.get('[data-test="folder-count"]').text()).toBe('2')
    expect(
      wrapper.get('[data-test="folder-toggle"]').attributes('aria-expanded'),
    ).toBe('true')
  })

  /** 验证折叠态下 aria-expanded 为 false。 */
  it('折叠态 aria-expanded 翻成 false', () => {
    expect(
      render({ collapsed: true })
        .get('[data-test="folder-toggle"]')
        .attributes('aria-expanded'),
    ).toBe('false')
  })

  /** 验证点击折叠开关派发 toggle 事件。 */
  it('点折叠开关抛 toggle', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="folder-toggle"]').trigger('click')

    expect(wrapper.emitted('toggle')).toHaveLength(1)
  })

  /** 验证搜索命中片段使用 mark 标签高亮。 */
  it('夹名的命中段包进 <mark>', () => {
    const wrapper = render({
      slices: { before: '', match: '温度', after: '组' },
    })

    expect(wrapper.get('[data-test="folder-name"] mark').text()).toBe('温度')
  })
})

/** 文件夹就地重命名交互测试。 */
describe('就地重命名', () => {
  /** 验证双击文件夹名派发 renameStart 事件。 */
  it('双击夹名抛 renameStart', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="folder-name"]').trigger('dblclick')

    expect(wrapper.emitted('renameStart')).toHaveLength(1)
  })

  /** 验证进入重命名状态后输入框显示当前名称。 */
  it('进入重命名后输入框顶替夹名，草稿带着当前名字', async () => {
    const wrapper = render()
    await startRenaming(wrapper)

    const input = wrapper.get<HTMLInputElement>('[data-test="folder-rename"]')
    expect(input.element.value).toBe('温度组')
    expect(wrapper.find('[data-test="folder-name"]').exists()).toBe(false)
  })

  /** 验证按回车提交新文件夹名称。 */
  it('Enter 落名，抛 renameCommit 带新名字', async () => {
    const wrapper = render()
    await startRenaming(wrapper)

    const input = wrapper.get('[data-test="folder-rename"]')
    await input.setValue('进水段')
    await input.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('renameCommit')).toEqual([['进水段']])
  })

  /** 验证输入框失焦提交新名称。 */
  it('失焦也落名', async () => {
    const wrapper = render()
    await startRenaming(wrapper)

    const input = wrapper.get('[data-test="folder-rename"]')
    await input.setValue('后段')
    await input.trigger('blur')

    expect(wrapper.emitted('renameCommit')).toEqual([['后段']])
  })

  /** 验证按 Esc 取消重命名且不提交。 */
  it('Esc 抛 renameCancel，不落名', async () => {
    const wrapper = render()
    await startRenaming(wrapper)

    const input = wrapper.get('[data-test="folder-rename"]')
    await input.setValue('半途而废')
    await input.trigger('keydown', { key: 'Escape' })

    expect(wrapper.emitted('renameCancel')).toHaveLength(1)
    expect(wrapper.emitted('renameCommit')).toBeUndefined()
  })

  /** 验证输入法组合期间回车不提交，结束后回车才提交。 */
  it('IME 组合期的回车不落名，组合结束后才落', async () => {
    const wrapper = render()
    await startRenaming(wrapper)
    const input = wrapper.get('[data-test="folder-rename"]')

    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('renameCommit')).toBeUndefined()

    await input.setValue('现场组')
    await input.trigger('compositionend')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('renameCommit')).toEqual([['现场组']])
  })

  /** 验证非重命名状态下不渲染输入框。 */
  it('静息态没有重命名输入框', () => {
    expect(render().find('[data-test="folder-rename"]').exists()).toBe(false)
  })
})

/** 文件夹行操作菜单测试。 */
describe('夹头菜单', () => {
  /** 验证点击重命名菜单项派发 renameStart 事件。 */
  it('「重命名」抛 renameStart', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="folder-menu"]').trigger('click')
    await flushPromises()
    menuItem('重命名')?.click()
    await flushPromises()

    expect(wrapper.emitted('renameStart')).toHaveLength(1)
  })

  /** 验证删除文件夹菜单项提示保留成员并派发 remove 事件。 */
  it('「删除文件夹」抛 remove，文案写明不删里面的实体', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="folder-menu"]').trigger('click')
    await flushPromises()
    const item = menuItem('删除文件夹')
    expect(item?.textContent).toContain('保留其中的对象')

    item?.click()
    await flushPromises()
    expect(wrapper.emitted('remove')).toHaveLength(1)
  })
})
