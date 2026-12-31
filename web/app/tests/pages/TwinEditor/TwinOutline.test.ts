/**
 * @fileoverview 大纲树组件测试：验证场景与分组渲染、搜索筛选、菜单动作分发、拖拽入夹及删除确认行为。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfig } from '@dt/twin-config'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import TwinOutline from '@/pages/TwinEditor/components/TwinOutline.vue'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'

/**
 * 构造大纲测试用场景配置。
 * @param over 需要覆盖的配置字段
 */
function makeConfig(over: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    parts: [{ id: 'p1', name: '主机', nodes: ['n1'] }],
    anchors: [
      { id: 'a1', name: '进水温度' },
      { id: 'a2', name: '回水温度' },
      { id: 'a3', name: '流量' },
    ],
    cameras: [{ id: 'c1', name: '全景' }],
    viewpoints: { items: ['c1'] },
    panels: [{ id: 'pl1', name: '牌一', anchorId: 'a1', fields: [] }],
    arrows: [{ id: 'ar1', name: '流向' }],
    flows: [{ id: 'fl1', name: '蒸汽', pathAnchors: ['a1', 'a2'] }],
    folders: [
      { id: 'f1', kind: 'anchors', name: '温度组', itemIds: ['a1', 'a2'] },
      { id: 'f2', kind: 'anchors', name: '备用组', itemIds: [] },
    ],
    ...over,
  })
}

/**
 * 挂载大纲组件。
 * @param config 场景配置
 * @param selection 当前选中项
 * @param flaggedIds 存在问题的实体标识集合
 */
function mountOutline(
  config: TwinConfig = makeConfig(),
  selection: TwinSelection | null = null,
  flaggedIds: ReadonlySet<string> = new Set<string>(),
) {
  return mount(TwinOutline, {
    props: { config, selection, flaggedIds },
    attachTo: document.body,
  })
}

/** 已挂载大纲包装器类型。 */
type Wrapper = ReturnType<typeof mountOutline>

/**
 * 查找指定标识的大纲行。
 * @param wrapper 大纲包装器
 * @param id 实体标识
 */
function rowOf(wrapper: Wrapper, id: string) {
  const row = wrapper
    .findAll('[data-test="outline-row"]')
    .find((item) => item.attributes('data-id') === id)
  if (row === undefined) throw new Error(`缺少行 ${id}`)
  return row
}

/**
 * 查找指定集合的大纲分组。
 * @param wrapper 大纲包装器
 * @param kind 实体集合名
 */
function sectionOf(wrapper: Wrapper, kind: string) {
  return wrapper.get(`[data-test="outline-section"][data-key="${kind}"]`)
}

/**
 * 查找指定标识的文件夹节点。
 * @param wrapper 大纲包装器
 * @param id 文件夹标识
 */
function folderOf(wrapper: Wrapper, id: string) {
  return wrapper.get(`[data-test="outline-folder"][data-id="${id}"]`)
}

/**
 * 在大纲搜索框中输入查询词。
 * @param wrapper 大纲包装器
 * @param query 搜索关键词
 */
async function search(wrapper: Wrapper, query: string): Promise<void> {
  await wrapper.get('[data-test="outline-search"] input').setValue(query)
}

/**
 * 点击触发器打开下拉菜单。
 * @param trigger 菜单触发元素
 */
async function openMenuAt(trigger: ReturnType<Wrapper['get']>): Promise<void> {
  await trigger.trigger('click')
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

/**
 * 打开菜单并点击匹配文案的菜单项。
 * @param trigger 菜单触发元素
 * @param label 目标菜单项文案片段
 */
async function clickMenu(
  trigger: ReturnType<Wrapper['get']>,
  label: string,
): Promise<void> {
  await openMenuAt(trigger)
  const item = menuItem(label)
  if (item === undefined) throw new Error(`菜单里没有「${label}」`)
  item.click()
  await flushPromises()
}

/**
 * 获取大纲行外层的拖拽容器。
 * @param wrapper 大纲包装器
 * @param id 实体标识
 */
function dragWrapOf(wrapper: Wrapper, id: string) {
  const host = rowOf(wrapper, id).element.parentElement
  if (host === null) throw new Error(`行 ${id} 外没有拖拽壳`)
  return new DOMWrapper(host)
}

/**
 * 获取文件夹外层的拖放容器。
 * @param wrapper 大纲包装器
 * @param id 文件夹标识
 */
function folderZoneOf(wrapper: Wrapper, id: string) {
  const host = folderOf(wrapper, id).element.parentElement
  if (host === null) throw new Error(`夹 ${id} 外没有落区`)
  return new DOMWrapper(host)
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 大纲树渲染测试。 */
describe('渲染', () => {
  /** 验证实体分组与场景入口各具对应的 data-key。 */
  it('实体段各成一节带 data-key，「场景」区三行带自己的 data-key', () => {
    const wrapper = mountOutline()

    expect(
      wrapper
        .findAll('[data-test="outline-section"]')
        .map((item) => item.attributes('data-key')),
    ).toEqual(['parts', 'anchors', 'cameras', 'panels', 'arrows', 'flows'])
    expect(
      wrapper
        .findAll('[data-test="outline-single"]')
        .map((item) => item.attributes('data-key')),
    ).toEqual(['model', 'viewpoints', 'roam'])
  })

  /** 验证文件夹与散行的显示顺序及行序。 */
  it('夹在前散行在后，夹内行按文档序', () => {
    const wrapper = mountOutline()
    const anchorRows = wrapper
      .findAll('[data-test="outline-row"]')
      .map((item) => item.attributes('data-id'))
      .filter((id) => ['a1', 'a2', 'a3'].includes(id ?? ''))

    expect(anchorRows).toEqual(['a1', 'a2', 'a3'])
    expect(
      wrapper.find('[data-test="outline-folder"][data-id="f1"]').exists(),
    ).toBe(true)
  })

  /** 验证每一行显示文档序号且不因分组重排。 */
  it('每一行标出文档序号，夹内也不重排', () => {
    expect(rowOf(mountOutline(), 'a2').text()).toContain('2')
    expect(rowOf(mountOutline(), 'a3').text()).toContain('3')
  })

  /** 验证名称为空的行回退显示实体标识。 */
  it('名字空着的行显示 id，不留白', () => {
    const config = makeConfig({
      anchors: [{ id: 'a1', name: '' }],
      folders: [],
    })

    expect(rowOf(mountOutline(config), 'a1').text()).toContain('a1')
  })

  /** 验证分组计数包含文件夹内成员。 */
  it('组标题上带条数，夹内的也算', () => {
    expect(
      sectionOf(mountOutline(), 'anchors')
        .get('[data-test="section-count"]')
        .text(),
    ).toBe('3')
  })

  /** 验证文件夹标题显示成员数且空文件夹显示空。 */
  it('夹头带成员数，空夹写「空」', () => {
    const wrapper = mountOutline()

    expect(
      folderOf(wrapper, 'f1').get('[data-test="folder-count"]').text(),
    ).toBe('2')
    expect(
      folderOf(wrapper, 'f2').get('[data-test="folder-count"]').text(),
    ).toBe('空')
  })

  /** 验证空分组显示占位文案与新建入口。 */
  it('空的组给一句占位与新建入口', async () => {
    const wrapper = mountOutline(makeConfig({ arrows: [] }))

    expect(wrapper.text()).toContain('还没有箭头')
    await wrapper.get('[data-test="section-empty-add"]').trigger('click')
    expect(wrapper.emitted('add')?.[0]).toEqual(['arrows'])
  })

  /** 验证选中的实体行应用高亮样式。 */
  it('选中的行挂上选中样式', () => {
    const wrapper = mountOutline(makeConfig(), { kind: 'anchors', id: 'a2' })

    expect(rowOf(wrapper, 'a2').classes()).toContain('bg-surface-raised')
    expect(rowOf(wrapper, 'a1').classes()).not.toContain('bg-surface-raised')
  })

  /** 验证选中场景单例入口时仅高亮该项。 */
  it('选中单例段时只有它高亮', () => {
    const wrapper = mountOutline(makeConfig(), { kind: 'model' })
    const singles = wrapper.findAll('[data-test="outline-single"]')

    expect(singles[0]?.classes()).toContain('bg-surface-raised')
    expect(singles[1]?.classes()).not.toContain('bg-surface-raised')
  })

  /** 验证标记问题的实体行显示提示点。 */
  it('诊断点到的行打红点', () => {
    const wrapper = mountOutline(makeConfig(), null, new Set(['a1']))

    expect(rowOf(wrapper, 'a1').find('[data-test="row-flag"]').exists()).toBe(
      true,
    )
    expect(rowOf(wrapper, 'a2').find('[data-test="row-flag"]').exists()).toBe(
      false,
    )
  })

  /** 验证视点行不显示显隐切换按钮。 */
  it('视点行不出显隐键', () => {
    const wrapper = mountOutline()

    expect(
      rowOf(wrapper, 'c1').find('[data-test="row-visible"]').exists(),
    ).toBe(false)
    expect(
      rowOf(wrapper, 'a1').find('[data-test="row-visible"]').exists(),
    ).toBe(true)
  })

  /** 验证场景入口与文件夹图标均正常渲染。 */
  it('场景行与夹头的图标都真的画出来了', () => {
    const wrapper = mountOutline()
    const spots = [
      ...wrapper.findAll('[data-test="outline-single"]'),
      ...wrapper.findAll('[data-test="outline-folder"]'),
    ]

    expect(spots.length).toBeGreaterThan(0)
    expect(spots.every((spot) => spot.find('.dt-icon').exists())).toBe(true)
  })
})

/** 大纲分组与文件夹折叠测试。 */
describe('折叠', () => {
  /** 验证折叠分组后隐藏其下文件夹与行。 */
  it('折叠一组后它的夹与行都不再出现', async () => {
    const wrapper = mountOutline()
    const toggle = sectionOf(wrapper, 'anchors').get('button')

    expect(toggle.attributes('aria-expanded')).toBe('true')
    await toggle.trigger('click')

    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-test="outline-folder"]').exists()).toBe(false)
    expect(
      wrapper
        .findAll('[data-test="outline-row"]')
        .some((row) => row.attributes('data-id') === 'a1'),
    ).toBe(false)
  })

  /** 验证折叠文件夹仅隐藏其内部成员。 */
  it('折叠一个夹只藏它自己的行，散行还在', async () => {
    const wrapper = mountOutline()

    await folderOf(wrapper, 'f1')
      .get('[data-test="folder-toggle"]')
      .trigger('click')

    expect(wrapper.find('[data-id="a1"]').exists()).toBe(false)
    expect(wrapper.find('[data-id="a3"]').exists()).toBe(true)
  })
})

/** 大纲选中与动作事件测试。 */
describe('选中与动作出口', () => {
  /** 验证点击场景单例入口派发对应选中值。 */
  it('点单例段抛的是它自己的选中值', async () => {
    const wrapper = mountOutline()

    await wrapper.findAll('[data-test="outline-single"]')[1]?.trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([{ kind: 'viewpoints' }])
  })

  /** 验证点击实体行派发带集合名与标识的选中事件。 */
  it('点一行抛 select，带集合名与 id', async () => {
    const wrapper = mountOutline()

    await rowOf(wrapper, 'a2').find('[data-test="row-select"]').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'anchors', id: 'a2' },
    ])
  })

  /** 验证点击分组新增按钮派发 add 事件。 */
  it('组标题上的「+」抛 add，带集合名', async () => {
    const wrapper = mountOutline()

    await sectionOf(wrapper, 'panels')
      .get('[data-test="section-add"]')
      .trigger('click')

    expect(wrapper.emitted('add')?.[0]).toEqual(['panels'])
  })

  /** 验证点击显隐切换按钮派发 toggleEditorVisible 事件。 */
  it('切编辑视口显隐抛 toggleEditorVisible', async () => {
    const wrapper = mountOutline()

    await rowOf(wrapper, 'a1')
      .find('[data-test="row-visible"]')
      .trigger('click')

    expect(wrapper.emitted('toggleEditorVisible')?.[0]).toEqual([
      { kind: 'anchors', id: 'a1' },
    ])
  })

  /** 验证行菜单上移操作派发 move(-1)。 */
  it('行菜单的上移抛 -1', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a2').get('[data-test="row-menu"]'), '上移')

    expect(wrapper.emitted('move')?.[0]).toEqual([
      { kind: 'anchors', id: 'a2', delta: -1 },
    ])
  })

  /** 验证行菜单复制操作派发 duplicate 事件。 */
  it('行菜单的复制抛 duplicate', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'pl1').get('[data-test="row-menu"]'), '复制')

    expect(wrapper.emitted('duplicate')?.[0]).toEqual([
      { kind: 'panels', id: 'pl1' },
    ])
  })

  /** 验证首行上移禁用而下移可用。 */
  it('头一行的上移与末一行的下移在菜单里是禁用的', async () => {
    const wrapper = mountOutline()

    await openMenuAt(rowOf(wrapper, 'a1').get('[data-test="row-menu"]'))

    expect(menuItem('上移')?.hasAttribute('disabled')).toBe(true)
    expect(menuItem('下移')?.hasAttribute('disabled')).toBe(false)
  })
})

/** 批量新建部件菜单入口测试。 */
describe('批量建部件入口', () => {
  /** 验证非 parts 分组菜单不包含批量新建入口。 */
  it('只有 parts 段菜单给批量入口', async () => {
    const wrapper = mountOutline()

    await openMenuAt(
      sectionOf(wrapper, 'anchors').get('[data-test="section-menu"]'),
    )
    expect(menuItem('从模型节点批量建')).toBeUndefined()
  })

  /** 验证点击批量新建菜单项派发 bulkAdd 事件。 */
  it('点了抛 bulkAdd，由页面去开挑选面', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      sectionOf(wrapper, 'parts').get('[data-test="section-menu"]'),
      '从模型节点批量建',
    )

    expect(wrapper.emitted('bulkAdd')).toHaveLength(1)
  })
})

/** 文件夹增删改移与重命名测试。 */
describe('文件夹动作', () => {
  /** 验证分组菜单新建文件夹派发 addFolder 事件。 */
  it('段菜单的「新建文件夹」抛 addFolder 带集合名', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      sectionOf(wrapper, 'anchors').get('[data-test="section-menu"]'),
      '新建文件夹',
    )

    expect(wrapper.emitted('addFolder')?.[0]).toEqual(['anchors'])
  })

  /** 验证散行菜单移入文件夹派发 moveIntoFolder 事件。 */
  it('散行菜单的「移入某夹」抛 moveIntoFolder 带夹 id', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      rowOf(wrapper, 'a3').get('[data-test="row-menu"]'),
      '移入「温度组」',
    )

    expect(wrapper.emitted('moveIntoFolder')?.[0]).toEqual([
      { folderId: 'f1', id: 'a3' },
    ])
  })

  /** 验证夹内行菜单移出文件夹派发 removeFromFolder 事件。 */
  it('夹内行的「移出文件夹」抛 removeFromFolder', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      rowOf(wrapper, 'a1').get('[data-test="row-menu"]'),
      '移出文件夹',
    )

    expect(wrapper.emitted('removeFromFolder')?.[0]).toEqual(['a1'])
  })

  /** 验证新建文件夹并移入菜单项派发 createFolderWithItem 事件。 */
  it('「新建文件夹并移入」抛 createFolderWithItem', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      rowOf(wrapper, 'a3').get('[data-test="row-menu"]'),
      '新建文件夹并移入',
    )

    expect(wrapper.emitted('createFolderWithItem')?.[0]).toEqual([
      { kind: 'anchors', id: 'a3' },
    ])
  })

  /** 验证夹头菜单删除文件夹派发 removeFolder 事件。 */
  it('夹头菜单的「删除文件夹」抛 removeFolder', async () => {
    const wrapper = mountOutline()

    await clickMenu(
      folderOf(wrapper, 'f1').get('[data-test="folder-menu"]'),
      '删除文件夹',
    )

    expect(wrapper.emitted('removeFolder')?.[0]).toEqual(['f1'])
  })

  /** 验证设置 renamingFolderId 后进入就地重命名并支持回车提交。 */
  it('上层置 renamingFolderId 后那个夹立刻进入就地重命名', async () => {
    const wrapper = mountOutline()

    await wrapper.setProps({ renamingFolderId: 'f2' })
    const input = folderOf(wrapper, 'f2').get('[data-test="folder-rename"]')
    await input.setValue('现场组')
    await input.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('renameFolder')?.[0]).toEqual([
      { id: 'f2', name: '现场组' },
    ])
    expect(wrapper.find('[data-test="folder-rename"]').exists()).toBe(false)
  })

  /** 验证重命名期间按 Esc 关闭输入框且不提交更改。 */
  it('重命名里 Esc 只收输入框，不抛 renameFolder', async () => {
    const wrapper = mountOutline()

    await wrapper.setProps({ renamingFolderId: 'f2' })
    await wrapper
      .get('[data-test="folder-rename"]')
      .trigger('keydown', { key: 'Escape' })

    expect(wrapper.emitted('renameFolder')).toBeUndefined()
    expect(wrapper.find('[data-test="folder-rename"]').exists()).toBe(false)
  })
})

/** 大纲搜索筛选与高亮测试。 */
describe('搜索', () => {
  /** 验证搜索仅保留命中行并高亮匹配文本。 */
  it('命中的行留下并高亮命中段，没命中的段整个隐藏', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '回水')

    expect(
      wrapper
        .findAll('[data-test="outline-row"]')
        .map((row) => row.attributes('data-id')),
    ).toEqual(['a2'])
    expect(rowOf(wrapper, 'a2').get('mark').text()).toBe('回水')
    expect(wrapper.find('[data-test="outline-single"]').exists()).toBe(false)
  })

  /** 验证搜索态下分组与文件夹计数显示命中数与总数。 */
  it('段计数变成「命中/总数」，夹计数也是', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '回水')

    expect(
      sectionOf(wrapper, 'anchors').get('[data-test="section-count"]').text(),
    ).toBe('1/3')
    expect(
      folderOf(wrapper, 'f1').get('[data-test="folder-count"]').text(),
    ).toBe('1/2')
  })

  /** 验证文件夹名命中时保留整个文件夹成员并高亮夹名。 */
  it('夹名命中整夹放行', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '温度组')

    expect(
      wrapper
        .findAll('[data-test="outline-row"]')
        .map((row) => row.attributes('data-id')),
    ).toEqual(['a1', 'a2'])
    expect(folderOf(wrapper, 'f1').get('mark').text()).toBe('温度组')
  })

  /** 验证分组标题命中时保留该组全部成员。 */
  it('段标题命中整段放行', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '锚点')

    expect(
      wrapper
        .findAll('[data-test="outline-row"]')
        .map((row) => row.attributes('data-id')),
    ).toEqual(['a1', 'a2', 'a3'])
  })

  /** 验证搜索时自动展开命中内容并在清空搜索后恢复原有折叠态。 */
  it('搜索不污染折叠态：搜时全展开，清词逐项复原', async () => {
    const wrapper = mountOutline()
    await sectionOf(wrapper, 'parts').get('button').trigger('click')
    await folderOf(wrapper, 'f1')
      .get('[data-test="folder-toggle"]')
      .trigger('click')
    expect(wrapper.find('[data-id="p1"]').exists()).toBe(false)
    expect(wrapper.find('[data-id="a1"]').exists()).toBe(false)

    await search(wrapper, '主')
    expect(wrapper.find('[data-id="p1"]').exists()).toBe(true)
    await search(wrapper, '进水')
    expect(wrapper.find('[data-id="a1"]').exists()).toBe(true)

    await search(wrapper, '')
    expect(wrapper.find('[data-id="p1"]').exists()).toBe(false)
    expect(wrapper.find('[data-id="a1"]').exists()).toBe(false)
    expect(wrapper.find('[data-id="a3"]').exists()).toBe(true)
  })

  /** 验证无匹配结果时显示空状态并提供清除搜索按钮。 */
  it('谁都不命中时给空态，一键清词恢复', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '不存在的东西')
    expect(wrapper.find('[data-test="outline-search-empty"]').exists()).toBe(
      true,
    )

    const clear = wrapper
      .findAll('button')
      .find((button) => button.text() === '清除搜索')
    await clear?.trigger('click')

    expect(wrapper.find('[data-test="outline-search-empty"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-id="a1"]').exists()).toBe(true)
  })

  /** 验证搜索框按 Esc 清空查询词。 */
  it('搜索框里 Esc 清词', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '回水')
    await wrapper
      .get('[data-test="outline-search"] input')
      .trigger('keydown', { key: 'Escape' })

    expect(wrapper.find('[data-id="a1"]').exists()).toBe(true)
  })

  /** 验证搜索态下重排菜单项禁用并提示原因。 */
  it('搜索态行菜单的上移禁用并点明原因', async () => {
    const wrapper = mountOutline()

    await search(wrapper, '回水')
    await openMenuAt(rowOf(wrapper, 'a2').get('[data-test="row-menu"]'))

    const item = menuItem('上移（搜索中不能重排）')
    expect(item?.hasAttribute('disabled')).toBe(true)
  })
})

/** 大纲实体删除确认行为测试。 */
describe('删除的口径', () => {
  /** 验证删除被引用的实体时展示连带影响确认条。 */
  it('有连带影响才就地问一句，文案点名会悬空的信息牌与能量流', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a1').get('[data-test="row-menu"]'), '删除')

    expect(wrapper.emitted('remove')).toBeUndefined()
    const text = wrapper.get('[data-test="row-remove-confirm"]').text()
    expect(text).toContain('1 张信息牌')
    expect(text).toContain('1 条能量流')
  })

  /** 验证确认删除后派发 remove 事件并收起确认条。 */
  it('确认之后才抛 remove，确认条收起', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a1').get('[data-test="row-menu"]'), '删除')
    await wrapper.get('[data-test="row-remove-yes"]').trigger('click')

    expect(wrapper.emitted('remove')?.[0]).toEqual([
      { kind: 'anchors', id: 'a1' },
    ])
    expect(wrapper.find('[data-test="row-remove-confirm"]').exists()).toBe(
      false,
    )
  })

  /** 验证取消删除后收起确认条且不派发 remove 事件。 */
  it('取消之后确认条收起，一条 remove 都不抛', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a1').get('[data-test="row-menu"]'), '删除')
    await wrapper.get('[data-test="row-remove-no"]').trigger('click')

    expect(wrapper.emitted('remove')).toBeUndefined()
    expect(wrapper.find('[data-test="row-remove-confirm"]').exists()).toBe(
      false,
    )
  })

  /** 验证同一时刻仅显示一行的删除确认条。 */
  it('同一时刻只问一行', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a1').get('[data-test="row-menu"]'), '删除')
    await clickMenu(rowOf(wrapper, 'c1').get('[data-test="row-menu"]'), '删除')

    expect(wrapper.findAll('[data-test="row-remove-confirm"]')).toHaveLength(1)
  })

  /** 验证删除无引用的实体时直接派发 remove 事件。 */
  it('没人引用的实体直接删，不出确认条', async () => {
    const wrapper = mountOutline()

    await clickMenu(rowOf(wrapper, 'a3').get('[data-test="row-menu"]'), '删除')

    expect(wrapper.emitted('remove')?.[0]).toEqual([
      { kind: 'anchors', id: 'a3' },
    ])
    expect(wrapper.find('[data-test="row-remove-confirm"]').exists()).toBe(
      false,
    )
  })
})

/** 大纲拖拽入夹测试。 */
describe('拖行入夹', () => {
  /** 验证散行拖入同组文件夹时高亮落区并派发 moveIntoFolder 事件。 */
  it('拖散行悬到同段的夹上亮环，落下抛 moveIntoFolder', async () => {
    const wrapper = mountOutline()
    const zone = folderZoneOf(wrapper, 'f1')

    await dragWrapOf(wrapper, 'a3').trigger('dragstart')
    await zone.trigger('dragover')
    expect(zone.classes()).toContain('ring-accent-primary')

    await zone.trigger('drop')
    expect(wrapper.emitted('moveIntoFolder')?.[0]).toEqual([
      { folderId: 'f1', id: 'a3' },
    ])
  })

  /** 验证跨分组拖拽不触发高亮或入夹事件。 */
  it('别的段的行悬上去不亮环、落下不抛', async () => {
    const wrapper = mountOutline()
    const zone = folderZoneOf(wrapper, 'f1')

    await dragWrapOf(wrapper, 'p1').trigger('dragstart')
    await zone.trigger('dragover')
    expect(zone.classes()).not.toContain('ring-accent-primary')

    await zone.trigger('drop')
    expect(wrapper.emitted('moveIntoFolder')).toBeUndefined()
  })

  /** 验证拖回原夹不派发事件而拖入其他文件夹正常派发。 */
  it('拖回原夹是空操作，拖去别的夹照常落', async () => {
    const wrapper = mountOutline()

    await dragWrapOf(wrapper, 'a1').trigger('dragstart')
    await folderZoneOf(wrapper, 'f1').trigger('drop')
    expect(wrapper.emitted('moveIntoFolder')).toBeUndefined()

    await dragWrapOf(wrapper, 'a1').trigger('dragstart')
    await folderZoneOf(wrapper, 'f2').trigger('drop')
    expect(wrapper.emitted('moveIntoFolder')?.[0]).toEqual([
      { folderId: 'f2', id: 'a1' },
    ])
  })

  /** 验证拖拽结束后再次放置不沿用上次拖拽源。 */
  it('dragend 后再落不借用上一次的起点', async () => {
    const wrapper = mountOutline()

    await dragWrapOf(wrapper, 'a3').trigger('dragstart')
    await dragWrapOf(wrapper, 'a3').trigger('dragend')
    await folderZoneOf(wrapper, 'f1').trigger('drop')

    expect(wrapper.emitted('moveIntoFolder')).toBeUndefined()
  })
})

/** 拖拽排序放置与夹内新建测试。 */
describe('直接放置与夹内新建', () => {
  /** 验证拖拽到目标行上下半区时派发对应位置排序事件且不触发入夹。 */
  it.each([
    [-1, 'before'],
    [1, 'after'],
  ])('拖到高度 %s 插到 %s，不冒泡入夹', async (clientY, position) => {
    const wrapper = mountOutline()
    await dragWrapOf(wrapper, 'a3').trigger('dragstart')
    await dragWrapOf(wrapper, 'a1').trigger('dragover', { clientY })
    await dragWrapOf(wrapper, 'a1').trigger('drop')
    expect(wrapper.emitted('place')).toEqual([
      [{ kind: 'anchors', id: 'a3', targetId: 'a1', position }],
    ])
    expect(wrapper.emitted('moveIntoFolder')).toBeUndefined()
    wrapper.unmount()
  })
  /** 验证点击夹内新建时展开文件夹并派发归属信息。 */
  it('夹内新建会展开文件夹并携带归属', async () => {
    const wrapper = mountOutline()
    await folderOf(wrapper, 'f1')
      .get('[data-test="folder-toggle"]')
      .trigger('click')
    await folderOf(wrapper, 'f1')
      .get('[data-test="folder-add"]')
      .trigger('click')
    expect(wrapper.emitted('addInFolder')).toEqual([
      [{ kind: 'anchors', folderId: 'f1' }],
    ])
    expect(rowOf(wrapper, 'a1').exists()).toBe(true)
    wrapper.unmount()
  })
})

/** 验证跨类型、自身及已取消的拖拽不触发排序放置事件。 */
it('异类实体、自己和已取消的拖动不能作为排序落点', async () => {
  const wrapper = mountOutline()
  await dragWrapOf(wrapper, 'p1').trigger('dragstart')
  await dragWrapOf(wrapper, 'a1').trigger('dragover', { clientY: 1 })
  await dragWrapOf(wrapper, 'a1').trigger('drop')
  await dragWrapOf(wrapper, 'a1').trigger('dragstart')
  await dragWrapOf(wrapper, 'a1').trigger('dragover', { clientY: 1 })
  await dragWrapOf(wrapper, 'a1').trigger('drop')
  await dragWrapOf(wrapper, 'a3').trigger('dragstart')
  await dragWrapOf(wrapper, 'a1').trigger('dragover', { clientY: 1 })
  await dragWrapOf(wrapper, 'a3').trigger('dragend')
  await dragWrapOf(wrapper, 'a1').trigger('drop')
  expect(wrapper.emitted('place')).toBeUndefined()
  wrapper.unmount()
})
/** 验证外部选中对象时自动展开所属文件夹并请求重置不匹配筛选。 */
it('从其他位置选中对象时展开所属文件夹并清除不匹配搜索', async () => {
  const wrapper = mountOutline()
  await folderOf(wrapper, 'f1')
    .get('[data-test="folder-toggle"]')
    .trigger('click')
  await search(wrapper, '不存在')
  await wrapper.setProps({ selection: { kind: 'anchors', id: 'a2' } })
  await flushPromises()
  expect(rowOf(wrapper, 'a2').exists()).toBe(true)
  expect(wrapper.emitted('resetFilters')).toBeDefined()
  wrapper.unmount()
})
/** 验证切换分类视图时保留各列表滚动位置。 */
it('分类切换保留各列表的滚动位置', async () => {
  const wrapper = mountOutline()
  const area = wrapper.get(
    '[data-test="outline-section-scroll"][data-kind="anchors"]',
  ).element
  area.scrollTop = 80
  await wrapper
    .get('[data-test="outline-section-scroll"][data-kind="anchors"]')
    .trigger('scroll')
  await wrapper.setProps({ kind: 'parts' })
  await wrapper.setProps({ kind: 'anchors' })
  expect(
    wrapper.get('[data-test="outline-section-scroll"][data-kind="anchors"]')
      .element.scrollTop,
  ).toBe(80)
  wrapper.unmount()
})
/** 验证单一分类视图解除限高裁切而全部视图保留分段限高。 */
it('切到单一分类视图时解除定高裁切，全部视图仍保持分段限高', async () => {
  const wrapper = mountOutline()
  const allSection = wrapper.get(
    '[data-test="outline-section-scroll"][data-kind="panels"]',
  )
  expect(allSection.classes()).toContain('max-h-[min(40dvh,320px)]')

  await wrapper.setProps({ kind: 'panels' })
  const singleSection = wrapper.get(
    '[data-test="outline-section-scroll"][data-kind="panels"]',
  )
  expect(singleSection.classes()).not.toContain('max-h-[min(40dvh,320px)]')
  wrapper.unmount()
})
