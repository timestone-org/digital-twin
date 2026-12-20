/** @fileoverview 2D 孪生编辑器画布选中与样式编辑焦点双轴状态契约测试。 */
import { describe, expect, it } from 'vitest'

import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { TWIN_2D_SELECT_CANVAS } from '@/pages/Twin2dEditor/scripts/types'

/** 验证画布实体选中的互斥与增删切换规则。 */
describe('画布那一条轴', () => {
  /** 验证单选将选中集合替换为目标实体。 */
  it('单选就是把整条轴换成这一个', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')

    expect(selection.pick.value).toEqual({ kind: 'nodes', ids: ['n1'] })
    expect(selection.isPicked('nodes', 'n1')).toBe(true)
  })

  /** 验证切换选中实体类别时清空原类别选中。 */
  it('选中连线时节点那一批一起让位', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.select('edges', 'e1')

    expect(selection.idsOf('nodes')).toEqual([])
    expect(selection.idsOf('edges')).toEqual(['e1'])
  })

  /** 验证非追加框选会整体替换原有选中列表。 */
  it('框选整批顶替原来的一批', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.selectMany('nodes', ['n2', 'n3'], false)

    expect(selection.idsOf('nodes')).toEqual(['n2', 'n3'])
  })

  /** 验证追加框选对同类实体取去重并集。 */
  it('框选加选取并集，重复的那个不会进两次', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.selectMany('nodes', ['n1', 'n2'], true)

    expect(selection.idsOf('nodes')).toEqual(['n1', 'n2'])
  })

  /** 验证跨类别追加选择仍切换到新类别。 */
  it('加选换了类别时仍然整条轴换过去', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.selectMany('marks', ['m1'], true)

    expect(selection.pick.value).toEqual({ kind: 'marks', ids: ['m1'] })
  })

  /** 验证框选空列表等同于清空选中。 */
  it('框选空表等于没选中', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.selectMany('nodes', [], false)

    expect(selection.pick.value).toBeNull()
  })

  /** 验证切换已选中实体会将其移出选中集合。 */
  it('按住修饰键点已选中的那个是取消它', () => {
    const selection = createTwin2dSelection()

    selection.selectMany('nodes', ['n1', 'n2'], false)
    selection.toggle('nodes', 'n1')

    expect(selection.idsOf('nodes')).toEqual(['n2'])
  })

  /** 验证切换未选中同类实体会将其加入选中集合。 */
  it('按住修饰键点没选中的那个是加进来', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.toggle('nodes', 'n2')

    expect(selection.idsOf('nodes')).toEqual(['n1', 'n2'])
  })

  /** 验证切换另一类别实体会整体切换选中类别。 */
  it('按住修饰键点另一类实体，整条轴换过去', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.toggle('edges', 'e1')

    expect(selection.pick.value).toEqual({ kind: 'edges', ids: ['e1'] })
  })

  /** 验证取消最后一个选中实体后选中状态归空。 */
  it('把最后一个也切掉就等于没选中', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.toggle('nodes', 'n1')

    expect(selection.pick.value).toBeNull()
  })

  /** 验证 clear 会清空画布选中状态。 */
  it('点空白清掉画布那一条', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.clear()

    expect(selection.pick.value).toBeNull()
    expect(selection.isPicked('nodes', 'n1')).toBe(false)
  })
})

/** 验证样式编辑焦点与画布选中的并行独立性。 */
describe('样式那一条轴', () => {
  /** 验证选中节点不会覆盖正在编辑的样式焦点。 */
  it('与画布那一条并行：选中节点不会挤掉正在编辑的样式', () => {
    const selection = createTwin2dSelection()

    selection.focusStyle('styles', 's1')
    selection.select('nodes', 'n1')

    expect(selection.styleFocus.value).toEqual({ kind: 'styles', id: 's1' })
    expect(selection.idsOf('nodes')).toEqual(['n1'])
  })

  /** 验证切换编辑样式不影响画布选中。 */
  it('换编辑另一个样式不动画布那一条', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.focusStyle('edgeStyles', 'es1')

    expect(selection.styleFocus.value).toEqual({
      kind: 'edgeStyles',
      id: 'es1',
    })
    expect(selection.idsOf('nodes')).toEqual(['n1'])
  })

  /** 验证清空样式焦点不影响画布选中。 */
  it('关掉样式面板只清样式那一条', () => {
    const selection = createTwin2dSelection()

    selection.select('nodes', 'n1')
    selection.focusStyle('styles', 's1')
    selection.clearStyleFocus()

    expect(selection.styleFocus.value).toBeNull()
    expect(selection.idsOf('nodes')).toEqual(['n1'])
  })
})

/** 验证右侧检查器目标的计算规则。 */
describe('右栏画哪一段', () => {
  /** 验证无选中时检查器指向画布。 */
  it('一个都没选时落到画布那一段', () => {
    const selection = createTwin2dSelection()

    expect(selection.inspect.value).toEqual(TWIN_2D_SELECT_CANVAS)
  })

  /** 验证多选时检查器指向最后选中的实体。 */
  it('多选时取最后选中的那一个', () => {
    const selection = createTwin2dSelection()

    selection.selectMany('nodes', ['n1', 'n2', 'n3'], false)

    expect(selection.inspect.value).toEqual({ kind: 'nodes', id: 'n3' })
  })

  /** 验证清空选中后检查器回落至画布。 */
  it('清空之后又落回画布那一段', () => {
    const selection = createTwin2dSelection()

    selection.select('marks', 'm1')
    selection.clear()

    expect(selection.inspect.value).toEqual(TWIN_2D_SELECT_CANVAS)
  })
})

/** 验证实体删除后的悬空选中清理行为。 */
describe('实体被删之后', () => {
  /** 验证 prune 仅移除不存在的画布选中 ID。 */
  it('悬空的 id 从画布那一条里摘掉', () => {
    const selection = createTwin2dSelection()

    selection.selectMany('nodes', ['n1', 'n2'], false)
    selection.prune((_kind, id) => id !== 'n1')

    expect(selection.idsOf('nodes')).toEqual(['n2'])
  })

  /** 验证全部选中实体失效时选中状态归空。 */
  it('整批都没了就等于没选中', () => {
    const selection = createTwin2dSelection()

    selection.selectMany('nodes', ['n1', 'n2'], false)
    selection.prune(() => false)

    expect(selection.pick.value).toBeNull()
  })

  /** 验证正在编辑的样式被删除时同步清空样式焦点。 */
  it('正在编辑的样式没了也一起摘掉', () => {
    const selection = createTwin2dSelection()

    selection.focusStyle('styles', 's1')
    selection.prune((kind) => kind !== 'styles')

    expect(selection.styleFocus.value).toBeNull()
  })

  /** 验证样式仍存在时保留样式焦点。 */
  it('样式还在就不动它', () => {
    const selection = createTwin2dSelection()

    selection.focusStyle('styles', 's1')
    selection.prune(() => true)

    expect(selection.styleFocus.value).toEqual({ kind: 'styles', id: 's1' })
  })

  /** 验证无 ID 被剔除时保持选中对象引用不变。 */
  it('一个都没摘就不换引用', () => {
    const selection = createTwin2dSelection()
    selection.selectMany('nodes', ['n1', 'n2'], false)
    const before = selection.pick.value

    selection.prune(() => true)

    expect(selection.pick.value).toBe(before)
  })
})
