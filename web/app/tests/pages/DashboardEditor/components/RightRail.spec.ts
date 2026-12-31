/** @fileoverview 验证编辑器右栏的面板切换、批量与联动事件转发及选中路径导航行为。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import RightRail from '@/pages/DashboardEditor/components/RightRail.vue'

/**
 * 创建可转发指定事件的占位组件。
 * @param testId 占位节点的测试标识
 * @param emits 允许触发的事件名列表
 */
function stub(testId: string, emits: string[]) {
  return defineComponent({ emits, template: `<div data-test="${testId}" />` })
}

const InspectorStub = stub('inspector', [
  'config',
  'geometry',
  'visible',
  'rename',
  'order',
  'preset',
  'interactions',
  'write',
  'drop',
  'bind',
  'pick',
  'add-row',
  'remove-row',
])
const ChromeStub = stub('chrome', [
  'set-field',
  'set-snap',
  'set-grid',
  'set-card',
  'set-theme',
  'set-theme-json',
  'set-interactions',
])
const MultiStub = stub('multi', [
  'align',
  'distribute',
  'remove-all',
  'config',
  'preset',
  'select-type',
  'visible-batch',
  'size-batch',
])
// 右栏子面板占位组件映射
const STUBS = {
  MultiSelectPanel: MultiStub,
  InspectorPane: InspectorStub,
  ChromePanel: ChromeStub,
}

/**
 * 挂载指定选中节点列表对应的右栏组件。
 * @param selectedIds 当前选中的节点标识列表
 */
function render(selectedIds: string[]) {
  return mount(RightRail, {
    props: {
      selectedIds,
      selected: null,
      nodes: [],
      getManifest: () => undefined,
      rules: [],
      draft: null,
      snap: { enabled: true, mode: 'px' as const, step: 8, guides: true },
      grid: { cols: 24, rows: 30, marginX: 8, marginY: 8 },
      alignReady: false,
      distributeReady: false,
    },
    global: { stubs: STUBS },
  })
}

/** 验证右栏根据选中节点数量切换对应子面板。 */
describe('按选中的个数三选一', () => {
  /** 验证无选中节点时显示页面设置面板。 */
  it('没选中时落到页面面板，而不是留一块空白栏', () => {
    const wrapper = render([])

    expect(wrapper.find('[data-test="chrome"]').exists()).toBe(true)
  })

  /** 验证单选节点时显示属性面板。 */
  it('选中一个时是属性面板', () => {
    const wrapper = render(['n1'])

    expect(wrapper.find('[data-test="inspector"]').exists()).toBe(true)
  })

  /** 验证多选节点时显示多选面板。 */
  it('选中多个时是多选面板', () => {
    const wrapper = render(['n1', 'n2'])

    expect(wrapper.find('[data-test="multi"]').exists()).toBe(true)
  })

  /** 验证任意选中数量下有且仅有一个面板渲染。 */
  it('任何选中数下都只有一个面板在', () => {
    for (const ids of [[], ['n1'], ['n1', 'n2']]) {
      const wrapper = render(ids)
      const shown = ['multi', 'inspector', 'chrome'].filter((name) =>
        wrapper.find(`[data-test="${name}"]`).exists(),
      )
      expect(shown).toHaveLength(1)
    }
  })
})

/** 验证多选面板触发的批量操作事件透传。 */
describe('多选面板的批量事件逐个转发', () => {
  /** 验证配置、预设、按类型选择与统一尺寸事件原样转发。 */
  it('config / preset / select-type / size-batch 原样转出', () => {
    const wrapper = render(['n1', 'n2'])
    const multi = wrapper.findComponent(MultiStub)

    multi.vm.$emit('config', ['title'], '值', true)
    multi.vm.$emit('preset', { id: 'p', label: '预', config: {} })
    multi.vm.$emit('select-type', ['n1'])
    multi.vm.$emit('size-batch', 'both')

    expect(wrapper.emitted('config')).toEqual([[['title'], '值', true]])
    expect(wrapper.emitted('preset')).toEqual([
      [{ id: 'p', label: '预', config: {} }],
    ])
    expect(wrapper.emitted('select-type')).toEqual([[['n1']]])
    expect(wrapper.emitted('size-batch')).toEqual([['both']])
  })

  /** 验证批量显隐事件汇总转发为显隐事件。 */
  it('批量显隐并进单选的 visible 出口——页面侧本就写整个选中集', () => {
    const wrapper = render(['n1', 'n2'])

    wrapper.findComponent(MultiStub).vm.$emit('visible-batch', false)

    expect(wrapper.emitted('visible')).toEqual([[false]])
  })
})

/** 验证单选与页面面板的事件统一出口透传。 */
describe('两个面板的联动改动走同一个出口', () => {
  /** 验证页面主题变更事件透传预设标识与空值。 */
  it('页面主题变更透传预设 id 和跟随系统的 null', () => {
    const wrapper = render([])
    const chrome = wrapper.getComponent(ChromeStub)
    chrome.vm.$emit('set-theme', 'light')
    chrome.vm.$emit('set-theme', null)

    expect(wrapper.emitted('set-theme')).toEqual([['light'], [null]])
    wrapper.unmount()
  })

  /** 验证属性面板与页面面板的联动事件均统一向外转发。 */
  it('属性面板与页面面板的联动都抛成 interactions', () => {
    const single = render(['n1'])
    single.findComponent(InspectorStub).vm.$emit('interactions', [])
    const none = render([])
    none.findComponent(ChromeStub).vm.$emit('set-interactions', [])

    expect(single.emitted('interactions')).toHaveLength(1)
    expect(none.emitted('interactions')).toHaveLength(1)
  })

  /** 验证多选、单选与页面面板的所有操作事件正确透传。 */
  it('透传多选对齐/分布/删除、属性面板与页面设置面板的全部事件', () => {
    const multiWrap = render(['n1', 'n2'])
    const multi = multiWrap.getComponent(MultiStub)
    multi.vm.$emit('align', 'left')
    multi.vm.$emit('distribute', 'x')
    multi.vm.$emit('remove-all')
    expect(multiWrap.emitted('align')).toEqual([['left']])
    expect(multiWrap.emitted('distribute')).toEqual([['x']])
    expect(multiWrap.emitted('remove-all')).toHaveLength(1)

    const singleWrap = render(['n1'])
    const insp = singleWrap.getComponent(InspectorStub)
    insp.vm.$emit('config', ['a'], 1, false)
    insp.vm.$emit('geometry', { x: 1, y: 2, w: 3, h: 4 }, false)
    insp.vm.$emit('visible', false)
    insp.vm.$emit('rename', '新名')
    insp.vm.$emit('order', 'front')
    insp.vm.$emit('preset', { id: 'p', label: 'P', config: {} })
    insp.vm.$emit('write', { id: 'b1' })
    insp.vm.$emit('drop', 'value')
    insp.vm.$emit('bind', 'value')
    insp.vm.$emit('pick', 'value')
    insp.vm.$emit('add-row', 'rows')
    insp.vm.$emit('remove-row', 'rows', 1)
    expect(singleWrap.emitted('geometry')).toHaveLength(1)
    expect(singleWrap.emitted('rename')).toEqual([['新名']])
    expect(singleWrap.emitted('order')).toEqual([['front']])
    expect(singleWrap.emitted('addRow')).toEqual([['rows']])
    expect(singleWrap.emitted('removeRow')).toEqual([['rows', 1]])

    const noneWrap = render([])
    const chrome = noneWrap.getComponent(ChromeStub)
    chrome.vm.$emit('set-field', 'name', '总览')
    chrome.vm.$emit('set-snap', { enabled: false })
    chrome.vm.$emit('set-grid', { cols: 24 })
    chrome.vm.$emit('set-card', { borderRadius: 4 })
    chrome.vm.$emit('set-theme-json', { mode: 'dark' })
    expect(noneWrap.emitted('set-field')).toEqual([['name', '总览']])
    expect(noneWrap.emitted('set-snap')).toEqual([[{ enabled: false }]])
    expect(noneWrap.emitted('set-grid')).toEqual([[{ cols: 24 }]])
    expect(noneWrap.emitted('set-card')).toEqual([[{ borderRadius: 4 }]])
    expect(noneWrap.emitted('set-theme-json')).toEqual([[{ mode: 'dark' }]])
  })
})

/** 验证右栏顶部选中路径导航与切回画布交互。 */
describe('选中路径导航与切回画布', () => {
  const BOX: ModuleManifest = {
    type: 'box',
    displayName: '容器',
    category: '布局',
    isContainer: true,
    defaultSize: { width: 200, height: 200 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
  }
  const CARD: ModuleManifest = {
    ...BOX,
    type: 'card',
    displayName: '数值卡',
    isContainer: false,
  }
  /**
   * 按类型查找演示模块清单。
   * @param type 目标模块类型标识
   */
  const getManifest = (type: string) =>
    type === 'box' ? BOX : type === 'card' ? CARD : undefined

  /**
   * 构造测试用大屏节点载荷。
   * @param id 节点标识
   * @param over 需要覆盖的节点字段
   */
  function node(
    id: string,
    over: Partial<DashboardNodePayload> = {},
  ): DashboardNodePayload {
    return {
      id,
      dashboardId: 'd1',
      parentId: null,
      clientKey: null,
      moduleType: 'card',
      x: 0,
      y: 0,
      w: 100,
      h: 50,
      zIndex: 0,
      isVisible: true,
      configJson: {},
      createdAt: '',
      updatedAt: '',
      bindings: [],
      ...over,
    }
  }

  /** 验证画布态展示画布名称与设计尺寸且不显示返回按钮。 */
  it('画布态显示当前画布与设计尺寸，不出返回画布按钮', () => {
    const wrapper = mount(RightRail, {
      props: {
        selectedIds: [],
        selected: null,
        nodes: [],
        getManifest,
        rules: [],
        draft: {
          name: '一号屏',
          description: null,
          designWidth: 1920,
          designHeight: 1080,
          themeJson: {},
          chromeJson: {},
        },
        snap: { enabled: true, mode: 'px' as const, step: 8, guides: true },
        grid: { cols: 24, rows: 30, marginX: 8, marginY: 8 },
        alignReady: false,
        distributeReady: false,
      },
      global: { stubs: STUBS },
    })

    expect(wrapper.get('[data-test="rail-current"]').text()).toContain('画布')
    expect(wrapper.get('[data-test="rail-context"]').text()).toContain(
      '1920 × 1080',
    )
    expect(wrapper.find('[data-test="rail-select-canvas"]').exists()).toBe(
      false,
    )
  })

  /** 验证嵌套单选节点展示层级路径并支持点击跳转选中。 */
  it('单选嵌套节点时展示画布 › 父容器 › 当前节点，点击画布或父容器分别抛 select', async () => {
    const parent = node('box1', {
      moduleType: 'box',
      configJson: { __label: '主区容器' },
    })
    const child = node('card1', {
      parentId: 'box1',
      configJson: { __label: '出水温度' },
    })
    const wrapper = mount(RightRail, {
      props: {
        selectedIds: ['card1'],
        selected: child,
        nodes: [parent, child],
        getManifest,
        rules: [],
        draft: null,
        snap: { enabled: true, mode: 'px' as const, step: 8, guides: true },
        grid: { cols: 24, rows: 30, marginX: 8, marginY: 8 },
        alignReady: false,
        distributeReady: false,
      },
      global: { stubs: STUBS },
    })

    expect(wrapper.get('[data-test="rail-current"]').text()).toBe('出水温度')
    const ancestor = wrapper.get('[data-test="rail-select-ancestor"]')
    expect(ancestor.text()).toBe('主区容器')

    await ancestor.trigger('click')
    await wrapper.get('[data-test="rail-select-canvas"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([['box1'], [null]])
  })

  /** 验证多选态显示选中数量并支持一键切回画布。 */
  it('多选时路径显示已选个数并支持一键返回画布', async () => {
    const wrapper = render(['n1', 'n2'])

    expect(wrapper.get('[data-test="rail-current"]').text()).toBe(
      '已选 2 个节点',
    )
    await wrapper.get('[data-test="rail-select-canvas"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([[null]])
  })
})
