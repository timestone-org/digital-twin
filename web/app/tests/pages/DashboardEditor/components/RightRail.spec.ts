/**
 * @fileoverview 契约：右栏永远有内容。
 * ⚠ 三选一写成两选一时不会报错，只会在某个选中数下留一块空白栏——
 * 而空白栏看起来像「这个模块没有可配的东西」。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import RightRail from '@/pages/DashboardEditor/components/RightRail.vue'

/** 只留一处 defineComponent：写成三处会撞 `one-component-per-file`。 */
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
const STUBS = {
  MultiSelectPanel: MultiStub,
  InspectorPane: InspectorStub,
  ChromePanel: ChromeStub,
}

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

describe('按选中的个数三选一', () => {
  it('没选中时落到页面面板，而不是留一块空白栏', () => {
    const wrapper = render([])

    expect(wrapper.find('[data-test="chrome"]').exists()).toBe(true)
  })

  it('选中一个时是属性面板', () => {
    const wrapper = render(['n1'])

    expect(wrapper.find('[data-test="inspector"]').exists()).toBe(true)
  })

  it('选中多个时是多选面板', () => {
    const wrapper = render(['n1', 'n2'])

    expect(wrapper.find('[data-test="multi"]').exists()).toBe(true)
  })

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

describe('多选面板的批量事件逐个转发', () => {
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

  it('批量显隐并进单选的 visible 出口——页面侧本就写整个选中集', () => {
    const wrapper = render(['n1', 'n2'])

    wrapper.findComponent(MultiStub).vm.$emit('visible-batch', false)

    expect(wrapper.emitted('visible')).toEqual([[false]])
  })
})

describe('两个面板的联动改动走同一个出口', () => {
  it('页面主题变更透传预设 id 和跟随系统的 null', () => {
    const wrapper = render([])
    const chrome = wrapper.getComponent(ChromeStub)
    chrome.vm.$emit('set-theme', 'light')
    chrome.vm.$emit('set-theme', null)

    expect(wrapper.emitted('set-theme')).toEqual([['light'], [null]])
    wrapper.unmount()
  })

  it('属性面板与页面面板的联动都抛成 interactions', () => {
    const single = render(['n1'])
    single.findComponent(InspectorStub).vm.$emit('interactions', [])
    const none = render([])
    none.findComponent(ChromeStub).vm.$emit('set-interactions', [])

    expect(single.emitted('interactions')).toHaveLength(1)
    expect(none.emitted('interactions')).toHaveLength(1)
  })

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
  const getManifest = (type: string) =>
    type === 'box' ? BOX : type === 'card' ? CARD : undefined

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

  it('多选时路径显示已选个数并支持一键返回画布', async () => {
    const wrapper = render(['n1', 'n2'])

    expect(wrapper.get('[data-test="rail-current"]').text()).toBe(
      '已选 2 个节点',
    )
    await wrapper.get('[data-test="rail-select-canvas"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([[null]])
  })
})
