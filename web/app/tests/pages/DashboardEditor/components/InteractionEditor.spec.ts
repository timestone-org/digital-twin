/**
 * @fileoverview 验证联动规则编辑器的事件源过滤、增删改上抛、跨屏跳转校验与按选中节点过滤行为。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  DashboardNodePayload,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import InteractionEditor from '@/pages/DashboardEditor/components/InteractionEditor.vue'

/**
 * 构造测试用模块清单。
 * @param over 需要覆盖的清单字段
 */
function manifest(over: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    type: 'plain',
    displayName: '纯展示',
    category: '演示',
    icon: 'building',
    defaultSize: { width: 10, height: 10 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
    ...over,
  }
}

// 不可交互的纯展示模块清单
const PLAIN = manifest()
// 整块可点击的模块清单
const CLICKABLE = manifest({
  type: 'clickable',
  displayName: '整块可点',
  hostClickable: true,
})
// 支持多类交互事件的模块清单
const EMITTER = manifest({
  type: 'emitter',
  displayName: '分段切换',
  emitsInteractions: true,
  interactionEvents: ['click', 'select'],
})

// 仅支持选项点击事件的模块清单
const SELECTOR = manifest({
  type: 'selector',
  displayName: '页签栏',
  emitsInteractions: true,
  interactionEvents: ['select'],
})

/**
 * 按模块类型返回测试清单样例。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'clickable') return CLICKABLE
  if (moduleType === 'emitter') return EMITTER
  if (moduleType === 'plain') return PLAIN
  if (moduleType === 'selector') return SELECTOR
  return undefined
}

/**
 * 构造测试用大屏节点。
 * @param id 节点标识
 * @param moduleType 节点模块类型
 */
function node(id: string, moduleType: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

// 默认测试画布节点列表
const NODES = [
  node('n1', 'clickable'),
  node('n2', 'emitter'),
  node('n3', 'plain'),
]

/**
 * 构造测试用联动规则。
 * @param over 需要覆盖的规则字段
 */
function rule(over: Partial<InteractionRule> = {}): InteractionRule {
  return {
    id: 'r1',
    source: { nodeId: 'n1', event: 'click' },
    action: { type: 'show', targets: ['n3'] },
    ...over,
  }
}

/**
 * 挂载联动规则编辑器测试实例。
 * @param rules 初始规则列表
 * @param nodes 初始节点列表
 */
function mountEditor(
  rules: InteractionRule[] = [rule()],
  nodes: DashboardNodePayload[] = NODES,
) {
  return mount(InteractionEditor, { props: { rules, nodes, getManifest } })
}

/** 联动规则编辑器挂载包装器类型。 */
type Editor = ReturnType<typeof mountEditor>

/**
 * 按无障碍标签查找下拉选择组件。
 * @param wrapper 编辑器挂载包装器
 * @param ariaLabel 目标下拉的无障碍标签
 */
function selectOf(wrapper: Editor, ariaLabel: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('ariaLabel') === ariaLabel)
  if (found === undefined) throw new Error(`没有「${ariaLabel}」这个下拉`)
  return found
}

/**
 * 获取最近一次上抛的完整规则列表。
 * @param wrapper 编辑器挂载包装器
 */
function lastRules(wrapper: Editor): InteractionRule[] {
  const last = wrapper.emitted<[InteractionRule[]]>('update:rules')?.at(-1)?.[0]
  if (last === undefined) throw new Error('没有上抛 update:rules')
  return last
}

/**
 * 获取最近一次上抛规则列表中的首条动作。
 * @param wrapper 编辑器挂载包装器
 */
function firstAction(wrapper: Editor) {
  const first = lastRules(wrapper)[0]
  if (first === undefined) throw new Error('上抛的规则表是空的')
  return first.action
}

/** 验证触发事件选项按源模块声明过滤。 */
describe('触发事件按源模块声明过滤', () => {
  /** 验证源模块未声明事件清单时仅提供点击事件。 */
  it('源清单没声明 interactionEvents 时只剩「点击」', () => {
    const wrapper = mountEditor()

    expect(selectOf(wrapper, '触发事件').props('options')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })

  /** 验证存量无效事件被保留并附带提示文案。 */
  it('存量 change 规则不被吞：选项保留且标注源发不出', () => {
    const wrapper = mountEditor([
      rule({ source: { nodeId: 'n1', event: 'change' } }),
    ])
    const control = selectOf(wrapper, '触发事件')

    expect(control.props('modelValue')).toBe('change')
    expect(control.props('options')).toEqual([
      { value: 'click', label: '点击' },
      { value: 'change', label: '变化（该模块不会发出此事件）' },
    ])
  })

  /** 验证切换事件源时触发事件选项同步更新。 */
  it('换到声明了更多事件的源节点，选项集跟着切换', async () => {
    const wrapper = mountEditor([
      rule({ source: { nodeId: 'n2', event: 'click' } }),
    ])
    expect(selectOf(wrapper, '触发事件').props('options')).toEqual([
      { value: 'click', label: '点击' },
      { value: 'select', label: '选项点击' },
    ])

    selectOf(wrapper, '事件源').vm.$emit('update:modelValue', 'n1')
    await wrapper.setProps({ rules: lastRules(wrapper) })

    expect(selectOf(wrapper, '触发事件').props('options')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })
})

/** 验证联动规则的增删改与校验展示。 */
describe('联动规则编辑面', () => {
  /** 验证事件源下拉仅包含声明为可交互的节点。 */
  it('事件源只列清单标了可交互的节点', () => {
    const wrapper = mountEditor()

    expect(selectOf(wrapper, '事件源').props('options')).toEqual([
      { value: 'n1', label: '整块可点' },
      { value: 'n2', label: '分段切换' },
    ])
  })

  /** 验证目标节点列表包含全部画布节点。 */
  it('目标节点不做可交互过滤，画布上的都能被控制', () => {
    const wrapper = mountEditor()

    expect(wrapper.findAll('[data-test^="ix-target-"]')).toHaveLength(3)
  })

  /** 验证新增规则时以首个可交互节点为源并整包上抛。 */
  it('新增规则整包上抛，新那条挂在第一个可交互节点上', async () => {
    const wrapper = mountEditor()

    await wrapper.find('[data-test="ix-add"]').trigger('click')

    const rules = lastRules(wrapper)
    expect(rules).toHaveLength(2)
    expect(rules[0]).toEqual(rule())
    expect(rules[1]?.source).toEqual({ nodeId: 'n1', event: 'click' })
    expect(rules[1]?.action).toEqual({ type: 'show', targets: [] })
  })

  /** 验证新增规则默认选用源模块声明的首个事件。 */
  it('新规则的事件取源模块自报的第一档，不是恒给 click', async () => {
    const nodes = [node('n4', 'selector'), ...NODES]
    const wrapper = mount(InteractionEditor, {
      props: { rules: [], nodes, getManifest },
    })

    await wrapper.find('[data-test="ix-add"]').trigger('click')

    expect(lastRules(wrapper)[0]?.source).toEqual({
      nodeId: 'n4',
      event: 'select',
    })
  })

  /** 验证新增规则会生成互不相同的标识。 */
  it('新增规则各自拿到 uuid 形状且互不相同的 id', async () => {
    const wrapper = mountEditor([])

    await wrapper.find('[data-test="ix-add"]').trigger('click')
    const first = lastRules(wrapper)[0]?.id
    await wrapper.find('[data-test="ix-add"]').trigger('click')
    const second = lastRules(wrapper)[0]?.id

    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).not.toBe(first)
  })

  /** 验证删除规则仅移除目标条并保持其余规则不变。 */
  it('删除规则只摘自己那条，其余原样上抛', async () => {
    const wrapper = mountEditor([rule(), rule({ id: 'r2' })])

    await wrapper.findAll('[data-test="ix-remove"]')[1]?.trigger('click')

    expect(lastRules(wrapper).map((item) => item.id)).toEqual(['r1'])
  })

  /** 验证切换动作类型时保留已配置的目标节点列表。 */
  it('换动作类型时保住已配的目标表', () => {
    const wrapper = mountEditor()

    selectOf(wrapper, '动作类型').vm.$emit('update:modelValue', 'hide')

    expect(firstAction(wrapper)).toEqual({ type: 'hide', targets: ['n3'] })
  })

  /** 验证勾选目标节点后上抛更新后的目标列表。 */
  it('勾选目标节点后整包上抛新的目标表', async () => {
    const wrapper = mountEditor()

    await wrapper.find('[data-test="ix-target-n2"] input').setValue(true)

    expect(firstAction(wrapper)).toEqual({
      type: 'show',
      targets: ['n3', 'n2'],
    })
  })

  /** 验证互斥切换动作支持新增空配置分组。 */
  it('互斥切换添一组给出空值空目标的新组', async () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'setActive', groups: [] } }),
    ])

    await wrapper.find('[data-test="ix-group-add"]').trigger('click')

    expect(firstAction(wrapper)).toEqual({
      type: 'setActive',
      groups: [{ value: '', targets: [] }],
    })
  })

  /** 验证删除中间分组不影响其余分组数据。 */
  it('删中间一组不动其余组的取值与目标', async () => {
    const groups = [
      { value: 'a', targets: ['n1'] },
      { value: 'b', targets: ['n2'] },
      { value: 'c', targets: ['n3'] },
    ]
    const wrapper = mountEditor([
      rule({ action: { type: 'setActive', groups } }),
    ])

    await wrapper.findAll('[data-test="ix-group-remove"]')[1]?.trigger('click')

    expect(firstAction(wrapper)).toEqual({
      type: 'setActive',
      groups: [groups[0], groups[2]],
    })
  })

  /** 验证修改分组匹配值仅更新对应分组。 */
  it('改组的选中值只改那一组', async () => {
    const groups = [
      { value: 'a', targets: ['n1'] },
      { value: 'b', targets: ['n2'] },
    ]
    const wrapper = mountEditor([
      rule({ action: { type: 'setActive', groups } }),
    ])

    await wrapper
      .findAll('[data-test="ix-group-value"]')[1]
      ?.setValue('1 号锅炉')

    expect(firstAction(wrapper)).toEqual({
      type: 'setActive',
      groups: [groups[0], { value: '1 号锅炉', targets: ['n2'] }],
    })
  })

  /** 验证填写弹窗标题时会写入对应字段。 */
  it('弹窗标题填了就落 title 键', async () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'openModal', target: 'n2' } }),
    ])

    await wrapper.find('[data-test="ix-modal-title"]').setValue('设备详情')

    expect(firstAction(wrapper)).toStrictEqual({
      type: 'openModal',
      target: 'n2',
      title: '设备详情',
    })
  })

  /** 验证弹窗标题为空白时不写入标题字段。 */
  it('弹窗标题留空不落 title 键', async () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'openModal', target: 'n2', title: '设备详情' } }),
    ])

    await wrapper.find('[data-test="ix-modal-title"]').setValue('   ')

    expect(firstAction(wrapper)).toStrictEqual({
      type: 'openModal',
      target: 'n2',
    })
  })

  /** 验证选择目标大屏后上抛跳转动作配置。 */
  it('挑了目标大屏之后整条动作上抛 navigate', async () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'navigate', target: '' } }),
    ])

    await wrapper.find('[data-test="ix-navigate-target"] input').setValue('d-2')

    expect(firstAction(wrapper)).toEqual({ type: 'navigate', target: 'd-2' })
  })

  /** 验证未选择目标大屏时展示未选提示。 */
  it('还没挑目标就说出来——这条规则点了不会跳', () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'navigate', target: '' } }),
    ])

    expect(wrapper.text()).toContain('未选择目标大屏')
  })

  /** 验证按值跳转动作支持新增空路由项。 */
  it('按值跳转添一条给出空值空目标的新路由', async () => {
    const wrapper = mountEditor([
      rule({ action: { type: 'navigateByValue', routes: [] } }),
    ])

    await wrapper.find('[data-test="ix-route-add"]').trigger('click')

    expect(firstAction(wrapper)).toEqual({
      type: 'navigateByValue',
      routes: [{ value: '', target: '' }],
    })
  })

  /** 验证空值与重复值路由均会显示告警提示。 */
  it('值留空与值重复的路由都标成永不命中', () => {
    const routes = [
      { value: '', target: 'd-1' },
      { value: 'pv', target: 'd-2' },
      { value: 'pv', target: 'd-3' },
    ]
    const wrapper = mountEditor([
      rule({ action: { type: 'navigateByValue', routes } }),
    ])

    const warnings = wrapper
      .findAll('[data-test="ix-route-warning"]')
      .map((item) => item.text())

    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('匹配值为空')
    expect(warnings[1]).toContain('重复')
  })

  /** 验证修改单条路由目标不影响其他路由。 */
  it('给某一条路由挑目标只改那一条', async () => {
    const routes = [
      { value: 'pv', target: '' },
      { value: 'ac', target: '' },
    ]
    const wrapper = mountEditor([
      rule({ action: { type: 'navigateByValue', routes } }),
    ])

    await wrapper
      .findAll('[data-test="ix-route-target"] input')[1]
      ?.setValue('d-ac')

    expect(firstAction(wrapper)).toEqual({
      type: 'navigateByValue',
      routes: [routes[0], { value: 'ac', target: 'd-ac' }],
    })
  })

  /** 验证删除中间路由保持其余路由不变。 */
  it('删中间一条路由不动其余条', async () => {
    const routes = [
      { value: 'a', target: 'd-1' },
      { value: 'b', target: 'd-2' },
      { value: 'c', target: 'd-3' },
    ]
    const wrapper = mountEditor([
      rule({ action: { type: 'navigateByValue', routes } }),
    ])

    await wrapper.findAll('[data-test="ix-route-remove"]')[1]?.trigger('click')

    expect(firstAction(wrapper)).toEqual({
      type: 'navigateByValue',
      routes: [routes[0], routes[2]],
    })
  })

  /** 验证关闭弹窗动作不渲染额外配置字段。 */
  it('关闭弹窗不出任何字段', () => {
    const wrapper = mountEditor([rule({ action: { type: 'closeModal' } })])

    expect(wrapper.find('[data-test="ix-modal-title"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-test^="ix-target-"]')).toHaveLength(0)
  })

  /** 验证无可交互节点时仅展示空态提示。 */
  it('没有可交互节点时只给空态，不摆空下拉', () => {
    const wrapper = mountEditor([], [node('n3', 'plain')])

    expect(wrapper.find('[data-test="ix-empty"]').text()).toContain(
      '添加支持交互的模块',
    )
    expect(wrapper.findAllComponents(DtSelect)).toHaveLength(0)
    expect(wrapper.find('[data-test="ix-add"]').exists()).toBe(false)
  })

  /** 验证规则摘要完整展示源节点、事件与动作信息。 */
  it('规则摘要报出源节点名、事件与动作', () => {
    const wrapper = mountEditor()

    expect(wrapper.find('[data-test="ix-summary"]').text()).toBe(
      '整块可点 · 点击 → 显示目标（1 个）',
    )
  })
})

/** 验证按选中节点过滤联动规则的行为。 */
describe('按选中节点过滤', () => {
  const OTHER = rule({
    id: 'r2',
    source: { nodeId: 'n2', event: 'change' },
    action: { type: 'hide', targets: ['n2'] },
  })

  /**
   * 以指定聚焦节点挂载联动规则编辑器。
   * @param nodeId 当前聚焦的节点标识
   */
  function mountFocused(nodeId: string) {
    return mount(InteractionEditor, {
      props: {
        rules: [rule(), OTHER],
        nodes: NODES,
        getManifest,
        focusNodeId: nodeId,
      },
    })
  }

  /** 验证包含当前节点作为触发源的规则。 */
  it('当触发源的规则列出来', () => {
    expect(mountFocused('n1').findAll('[data-test="ix-rule"]')).toHaveLength(1)
  })

  /** 验证包含当前节点作为受控目标的规则。 */
  it('被别人控制的规则也列出来——它自己不能当触发源也一样', () => {
    const wrapper = mountFocused('n3')

    expect(wrapper.findAll('[data-test="ix-rule"]')).toHaveLength(1)
    expect(wrapper.find('[data-test="ix-empty"]').exists()).toBe(false)
  })

  /** 验证隐藏与当前节点无关的规则。 */
  it('与自己无关的规则不列', () => {
    const summaries = mountFocused('n3')
      .findAll('[data-test="ix-summary"]')
      .map((item) => item.text())

    expect(summaries).toEqual(['整块可点 · 点击 → 显示目标（1 个）'])
  })

  /** 验证删除可见规则时完整保留其余被过滤规则。 */
  it('删掉可见的那条时，别的节点的规则原样留着', async () => {
    const wrapper = mountFocused('n1')

    await wrapper.get('[data-test="ix-remove"]').trigger('click')

    expect(lastRules(wrapper).map((item) => item.id)).toEqual(['r2'])
  })

  /** 验证过滤状态下新增规则默认绑定当前选中节点。 */
  it('新规则默认从选中的这个节点出发', async () => {
    const wrapper = mountFocused('n2')

    await wrapper.get('[data-test="ix-add"]').trigger('click')

    expect(lastRules(wrapper).at(-1)?.source.nodeId).toBe('n2')
  })
})
