/**
 * @fileoverview 大纲行组件测试：验证序号与名称展示、命中切片高亮、显隐按钮规则、菜单动作派发及删除确认条。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import OutlineRow from '@/pages/TwinEditor/components/OutlineRow.vue'
import type { TwinOutlineRow } from '@/pages/TwinEditor/scripts/outlineNodes'

/**
 * 构造测试用大纲行数据。
 * @param over 需要覆盖的行字段
 */
function row(over: Partial<TwinOutlineRow> = {}): TwinOutlineRow {
  return {
    key: 'anchors:0:a1',
    id: 'a1',
    kind: 'anchors',
    index: 1,
    label: '进水温度',
    meta: '℃',
    visible: true,
    flagged: false,
    canMoveUp: true,
    canMoveDown: true,
    ...over,
  }
}

/** 大纲行组件属性覆盖项。 */
interface Over {
  row?: Partial<TwinOutlineRow>
  selected?: boolean
  searching?: boolean
  slices?: { before: string; match: string; after: string } | null
  folders?: readonly { id: string; label: string }[]
  folderId?: string | null
  confirmText?: string | null
}

/**
 * 挂载大纲行组件。
 * @param over 覆盖默认属性的配置
 */
function render(over: Over = {}) {
  return mount(OutlineRow, {
    props: {
      row: row(over.row ?? {}),
      selected: over.selected ?? false,
      searching: over.searching ?? false,
      slices: over.slices ?? null,
      folders: over.folders ?? [],
      folderId: over.folderId ?? null,
      confirmText: over.confirmText ?? null,
    },
    attachTo: document.body,
  })
}

/** 已挂载大纲行包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 点击行操作按钮打开菜单。
 * @param wrapper 组件包装器
 */
async function openMenu(wrapper: Wrapper): Promise<void> {
  await wrapper.get('[data-test="row-menu"]').trigger('click')
  await flushPromises()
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

/** 大纲行渲染测试。 */
describe('渲染', () => {
  /** 验证行头显示文档序号及说明提示。 */
  it('序号写在行头，title 点明它是数组绑定的对齐位次', () => {
    const wrapper = render({ row: { index: 3 } })
    const badge = wrapper.get('[title="文档序号，数组绑定按它对齐"]')

    expect(badge.text()).toBe('3')
  })

  /** 验证正文仅展示名称并将附加信息放入悬停提示。 */
  it('名称独占正文，节点数和所属部件只放在悬停提示中', () => {
    const wrapper = render({
      row: { label: '送风机', meta: '7 节点 · 属于 动力中心-风机间' },
    })
    const button = wrapper.get('[data-test="row-select"]')

    expect(button.text()).toContain('送风机')
    expect(button.text()).not.toContain('7 节点')
    expect(button.attributes('title')).toBe(
      '送风机\n7 节点 · 属于 动力中心-风机间',
    )
  })

  /** 验证无附加信息时悬停提示仅显示完整名称。 */
  it('没有附加信息时悬停只显示完整名称', () => {
    const wrapper = render({ row: { meta: '' } })

    expect(wrapper.get('[data-test="row-select"]').attributes('title')).toBe(
      '进水温度',
    )
  })

  /** 验证命中片段使用 mark 标签高亮并拼接前后文。 */
  it('切片命中段包进 <mark>，前后段原样拼接', () => {
    const wrapper = render({
      slices: { before: '进', match: '水温', after: '度' },
    })
    const name = wrapper.get('[data-test="row-select"]')

    expect(name.get('mark').text()).toBe('水温')
    expect(name.text()).toContain('进')
    expect(name.text()).toContain('度')
  })

  /** 验证无匹配切片时显示完整名称且不含高亮标签。 */
  it('没有切片时画完整名字', () => {
    const wrapper = render()

    expect(wrapper.find('mark').exists()).toBe(false)
    expect(wrapper.text()).toContain('进水温度')
  })

  /** 验证问题提示点随 flagged 属性切换显示。 */
  it('诊断红点跟着 flagged 走', () => {
    expect(render().find('[data-test="row-flag"]').exists()).toBe(false)
    expect(
      render({ row: { flagged: true } })
        .find('[data-test="row-flag"]')
        .exists(),
    ).toBe(true)
  })

  /** 验证 visible 为 null 时不渲染显隐切换按钮。 */
  it('visible 为 null 的行不出显隐键', () => {
    expect(
      render({ row: { visible: null } })
        .find('[data-test="row-visible"]')
        .exists(),
    ).toBe(false)
  })
})

/** 大纲行显隐按钮可见性规则测试。 */
describe('显隐键的常驻规则', () => {
  /** 验证可见行在非悬停态隐藏显隐按钮。 */
  it('显示中的行显隐键静息隐藏，悬停现身', () => {
    const button = render().get('[data-test="row-visible"]')

    expect(button.classes()).toContain('opacity-0')
    expect(button.attributes('aria-label')).toBe('在编辑视口隐藏进水温度')
  })

  /** 验证已隐藏行的显隐按钮保持常驻可见。 */
  it('已隐藏的行 eye-off 警示色常驻，不拼隐藏类', () => {
    const button = render({ row: { visible: false } }).get(
      '[data-test="row-visible"]',
    )

    expect(button.classes()).not.toContain('opacity-0')
    expect(button.classes()).toContain('dt-btn--ghost')
    expect(button.attributes('aria-label')).toBe('在编辑视口显示进水温度')
  })

  /** 验证选中行的显隐按钮保持常驻可见。 */
  it('选中行的动作键常驻', () => {
    const wrapper = render({ selected: true })

    expect(wrapper.get('[data-test="row-visible"]').classes()).not.toContain(
      'opacity-0',
    )
  })
})

/** 大纲行动作事件派发测试。 */
describe('动作出口', () => {
  /** 验证点击行名称派发 select 动作。 */
  it('点名字抛 select', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="row-select"]').trigger('click')

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'select' }])
  })

  /** 验证点击显隐按钮派发 toggle-visible 动作。 */
  it('点显隐键抛 toggle-visible', async () => {
    const wrapper = render()

    await wrapper.get('[data-test="row-visible"]').trigger('click')

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'toggle-visible' }])
  })

  /** 验证菜单上移派发带方向的 move 动作。 */
  it('菜单里的上移下移抛带方向的 move', async () => {
    const wrapper = render()

    await openMenu(wrapper)
    menuItem('上移')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'move', delta: -1 }])
  })

  /** 验证菜单复制派发 duplicate 动作。 */
  it('菜单里的复制抛 duplicate', async () => {
    const wrapper = render()

    await openMenu(wrapper)
    menuItem('复制')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'duplicate' }])
  })

  /** 验证菜单删除派发 remove-request 动作。 */
  it('菜单里的删除抛 remove-request，不直接抛确认', async () => {
    const wrapper = render()

    await openMenu(wrapper)
    menuItem('删除')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'remove-request' }])
  })

  /** 验证菜单移入文件夹派发带目标标识的 folder-into 动作。 */
  it('「移入某夹」解析 folder-into 前缀，抛出夹 id', async () => {
    const wrapper = render({
      folders: [{ id: 'f-99', label: '温度组' }],
    })

    await openMenu(wrapper)
    menuItem('移入「温度组」')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([
      { type: 'folder-into', folderId: 'f-99' },
    ])
  })

  /** 验证夹内行菜单移出文件夹派发 folder-out 动作。 */
  it('夹内行的「移出文件夹」抛 folder-out', async () => {
    const wrapper = render({
      folders: [{ id: 'f1', label: '温度组' }],
      folderId: 'f1',
    })

    await openMenu(wrapper)
    menuItem('移出文件夹')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'folder-out' }])
  })

  /** 验证新建文件夹并移入菜单项派发 folder-new 动作。 */
  it('「新建文件夹并移入」抛 folder-new', async () => {
    const wrapper = render()

    await openMenu(wrapper)
    menuItem('新建文件夹并移入')?.click()
    await flushPromises()

    expect(wrapper.emitted('act')?.[0]).toEqual([{ type: 'folder-new' }])
  })

  /** 验证搜索态下上移菜单项禁用且点击不派发动作。 */
  it('搜索态菜单里的上移是禁用项，点了不抛', async () => {
    const wrapper = render({ searching: true })

    await openMenu(wrapper)
    const item = menuItem('上移（搜索中不能重排）')
    expect(item?.hasAttribute('disabled')).toBe(true)

    item?.click()
    await flushPromises()
    expect(wrapper.emitted('act')).toBeUndefined()
  })
})

/** 大纲行删除二次确认条测试。 */
describe('二次确认条', () => {
  /** 验证无确认文案时不渲染确认条。 */
  it('confirmText 为 null 时不画确认条', () => {
    expect(render().find('[data-test="row-remove-confirm"]').exists()).toBe(
      false,
    )
  })

  /** 验证确认条展示行名与连带影响文案。 */
  it('确认条写行名与连带影响文案', () => {
    const wrapper = render({ confirmText: '1 张信息牌会悬空' })
    const bar = wrapper.get('[data-test="row-remove-confirm"]')

    expect(bar.text()).toContain('删除「进水温度」？')
    expect(bar.text()).toContain('1 张信息牌会悬空')
  })

  /** 验证点击确认与取消分别派发对应动作。 */
  it('确认抛 remove-confirm，取消抛 remove-cancel', async () => {
    const wrapper = render({ confirmText: '有连带' })

    await wrapper.get('[data-test="row-remove-yes"]').trigger('click')
    await wrapper.get('[data-test="row-remove-no"]').trigger('click')

    expect(wrapper.emitted('act')).toEqual([
      [{ type: 'remove-confirm' }],
      [{ type: 'remove-cancel' }],
    ])
  })
})
