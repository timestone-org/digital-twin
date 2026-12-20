/**
 * @fileoverview 属性检查器面板的行名与行数转发、缺省配置计算、切节点重建与四页事件转发测试。
 */
import { defineComponent } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import BindingPanel from '@/components/binding/BindingPanel.vue'
import { installConfigControls } from '@/features/dashboard/configControls'
import type {
  BindingRowLabel,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'

import InspectorPane from '@/pages/DashboardEditor/components/InspectorPane.vue'

// 测试用数组绑定字段定义
const ARRAY_BINDING = {
  key: 'rows',
  label: '多行',
  dataType: 'number' as const,
  isArray: true,
  arrayFields: [{ key: 'value', label: '数值', dataType: 'number' as const }],
}

// 提供行名与行数声明的测试模块清单
const NAMED: ModuleManifest = {
  type: 'named',
  displayName: '会报行名的模块',
  category: '演示',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [ARRAY_BINDING],
  bindingRowLabels: (config) => {
    const names = Array.isArray(config.names) ? config.names : []
    const labels: Record<string, BindingRowLabel> = {}
    names.forEach((name, index) => {
      if (typeof name === 'string') {
        labels[`rows[${index}].value`] = { title: name, id: `unit-${index}` }
      }
    })
    return labels
  },
  bindingRowCounts: (config) => ({
    rows: Array.isArray(config.names) ? config.names.length : 0,
  }),
  component: () => Promise.resolve({ default: {} }),
}

// 未提供行名与行数声明的测试模块清单
const PLAIN: ModuleManifest = {
  type: 'plain',
  displayName: '不报行名的模块',
  category: '演示',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [ARRAY_BINDING],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用节点载荷。
 *
 * @param moduleType 模块类型。
 */
function node(moduleType: string): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    zIndex: 0,
    isVisible: true,
    configJson: { names: ['一号机组', '二号机组'] },
    createdAt: '',
    updatedAt: '',
    bindings: [
      {
        id: 'b1',
        nodeId: 'n1',
        fieldKey: 'rows[0].value',
        sourceKind: 'static',
        nodeKey: null,
        staticValueJson: 1,
        computeJson: null,
        detailJson: null,
        transformJson: null,
        createdAt: '',
        updatedAt: '',
      },
    ],
  }
}

/**
 * 按指定模块清单挂载 InspectorPane 组件。
 *
 * @param manifest 模块清单。
 */
function mountAt(manifest: ModuleManifest) {
  const selected = node(manifest.type)
  return mount(InspectorPane, {
    props: {
      selected,
      nodes: [selected],
      getManifest: () => manifest,
      rules: [],
    },
  })
}

/**
 * 点击并切换到绑定页签。
 *
 * @param wrapper 组件挂载包装器。
 */
async function openBindingTab(
  wrapper: ReturnType<typeof mountAt>,
): Promise<void> {
  const tab = wrapper
    .findAll('button')
    .find((item) => item.text().trim() === '绑定')
  await tab?.trigger('click')
}

/** 验证绑定行名称由模块清单转发或在缺失时使用默认行号。 */
describe('行名转发', () => {
  /** 验证清单声明行名时优先展示声明文案。 */
  it('清单自述了行名就用它，而不是让人数行号', async () => {
    const wrapper = mountAt(NAMED)

    await openBindingTab(wrapper)

    expect(wrapper.text()).toContain('一号机组')
    wrapper.unmount()
  })

  /** 验证清单未声明行名时回退展示默认行号标题。 */
  it('清单没自述时退回「第 N 行」，不是空标题', async () => {
    const wrapper = mountAt(PLAIN)

    await openBindingTab(wrapper)

    expect(wrapper.text()).toContain('第 1 行')
    expect(wrapper.text()).not.toContain('一号机组')
    wrapper.unmount()
  })
})

/** 验证清单声明绑定行数时隐藏手工增删按钮。 */
describe('行数转发', () => {
  /** 验证清单声明行数时不显示新增一行按钮。 */
  it('清单声明了行数就不摆手工增删键', async () => {
    const wrapper = mountAt(NAMED)

    await openBindingTab(wrapper)

    expect(
      wrapper
        .findAll('button')
        .some((item) => item.text().includes('新增一行')),
    ).toBe(false)
    wrapper.unmount()
  })

  /** 验证清单未声明行数时保留手工新增按钮。 */
  it('清单没声明时还是手工增删', async () => {
    const wrapper = mountAt(PLAIN)

    await openBindingTab(wrapper)

    expect(
      wrapper
        .findAll('button')
        .some((item) => item.text().includes('新增一行')),
    ).toBe(true)
    wrapper.unmount()
  })
})

/** 验证节点配置缺失数组字段时按清单默认值计算绑定行数。 */
describe('行数按铺过缺省的配置算', () => {
  const DEFAULTED: ModuleManifest = {
    ...NAMED,
    type: 'defaulted',
    configSchema: [
      { key: 'names', label: '实体', type: 'json', default: ['点位 1'] },
    ],
  }

  /** 验证落库配置未包含数组字段时仍使用清单默认值生成绑定行。 */
  it('落库配置里没有实体数组时，按清单缺省的那一个实体出行', async () => {
    const selected = { ...node('defaulted'), configJson: {}, bindings: [] }
    const wrapper = mount(InspectorPane, {
      props: {
        selected,
        nodes: [selected],
        getManifest: () => DEFAULTED,
        rules: [],
      },
    })

    await openBindingTab(wrapper)
    const panel = wrapper.getComponent(BindingPanel)

    expect(panel.props('rowCounts')).toEqual({ rows: 1 })
    expect(wrapper.text()).toContain('点位 1')
    wrapper.unmount()
  })
})

/** 验证切换选中节点时重新创建面板状态避免跨节点串味。 */
describe('换节点时面板重建', () => {
  const JSONY: ModuleManifest = {
    ...PLAIN,
    type: 'jsony',
    configSchema: [{ key: 'raw', label: '原始配置', type: 'json' }],
  }

  /** 验证切换同类节点时前一节点的非法 JSON 输入不会残留。 */
  it('上一个节点留下的坏 JSON 不带到下一个节点', async () => {
    installConfigControls()
    const first = {
      ...node('jsony'),
      id: 'a',
      configJson: { raw: { a: 1 } },
    }
    const second = {
      ...node('jsony'),
      id: 'b',
      configJson: { raw: { b: 2 } },
    }
    const wrapper = mount(InspectorPane, {
      props: {
        selected: first,
        nodes: [first, second],
        getManifest: () => JSONY,
        rules: [],
      },
    })
    const tab = wrapper
      .findAll('button')
      .find((item) => item.text().trim() === '专属')
    await tab?.trigger('click')
    await wrapper.get('textarea').setValue('{ 坏掉的')

    await wrapper.setProps({ selected: second })

    expect(wrapper.get('textarea').element.value).toContain('"b"')
    expect(wrapper.text()).not.toContain('不是合法的 JSON')
    wrapper.unmount()
  })
})

/**
 * 创建用于验证事件转发的子面板桩组件。
 *
 * @param name 桩组件标识名。
 * @param emits 声明的事件列表。
 */
function paneStub(name: string, emits: string[]) {
  return defineComponent({ emits, template: `<div data-pane="${name}" />` })
}

/** 验证空选态提示、四页签事件转发与失配页签自动回退行为。 */
describe('四页事件转发与空选态', () => {
  const CommonStub = paneStub('common', [
    'config',
    'geometry',
    'visible',
    'rename',
    'order',
  ])
  const PropStub = paneStub('prop', ['config', 'preset'])
  const BindStub = paneStub('bind', [
    'write',
    'drop',
    'bind',
    'pick',
    'add-row',
    'remove-row',
  ])
  const InterStub = paneStub('inter', ['update:rules'])

  /** 验证未选中时显示空态、各页签事件完整转发且页签失效时回退通用页。 */
  it('未选中节点显示空态，四页签转发全部事件且失配页签自动回退通用页', async () => {
    const empty = mount(InspectorPane, {
      props: {
        selected: null,
        nodes: [],
        getManifest: () => undefined,
        rules: [],
      },
    })
    expect(empty.text()).toContain('未选中节点')
    empty.unmount()

    const fullManifest: ModuleManifest = {
      ...NAMED,
      configSchema: [{ key: 'k', label: 'K', type: 'string' }],
    }
    const sel = node(fullManifest.type)
    const wrapper = mount(InspectorPane, {
      props: {
        selected: sel,
        nodes: [sel],
        getManifest: () => fullManifest,
        rules: [],
      },
      global: {
        stubs: {
          NodeCommonPanel: CommonStub,
          PropertyPanel: PropStub,
          BindingPanel: BindStub,
          InteractionEditor: InterStub,
        },
      },
    })

    const common = wrapper.getComponent(CommonStub)
    common.vm.$emit('config', ['a'], 1, false)
    common.vm.$emit('geometry', { x: 1, y: 2, w: 3, h: 4 }, true)
    common.vm.$emit('visible', false)
    common.vm.$emit('rename', '重命名')
    common.vm.$emit('order', 'back')

    /**
     * 点击指定文案的页签按钮。
     *
     * @param label 页签按钮文案。
     */
    const clickTab = async (label: string) => {
      await wrapper
        .findAll('button')
        .find((b) => b.text().trim() === label)
        ?.trigger('click')
    }

    await clickTab('专属')
    const prop = wrapper.getComponent(PropStub)
    prop.vm.$emit('config', ['b'], 2, false)
    prop.vm.$emit('preset', { id: 'p', label: 'P', config: {} })

    await clickTab('绑定')
    const bind = wrapper.getComponent(BindStub)
    bind.vm.$emit('write', sel.bindings[0])
    bind.vm.$emit('drop', 'rows[0].value')
    bind.vm.$emit('bind', 'rows[0].value')
    bind.vm.$emit('pick', 'rows[0].value')
    bind.vm.$emit('add-row', 'rows')
    bind.vm.$emit('remove-row', 'rows', 0)

    await clickTab('联动')
    wrapper.getComponent(InterStub).vm.$emit('update:rules', [])

    await clickTab('专属')
    await wrapper.setProps({ getManifest: () => PLAIN })
    expect(wrapper.findComponent(CommonStub).exists()).toBe(true)

    expect(wrapper.emitted('config')).toHaveLength(2)
    expect(wrapper.emitted('geometry')).toHaveLength(1)
    expect(wrapper.emitted('visible')).toEqual([[false]])
    expect(wrapper.emitted('rename')).toEqual([['重命名']])
    expect(wrapper.emitted('order')).toEqual([['back']])
    expect(wrapper.emitted('preset')).toHaveLength(1)
    expect(wrapper.emitted('write')).toHaveLength(1)
    expect(wrapper.emitted('drop')).toEqual([['rows[0].value']])
    expect(wrapper.emitted('bind')).toEqual([['rows[0].value']])
    expect(wrapper.emitted('pick')).toEqual([['rows[0].value']])
    expect(wrapper.emitted('addRow')).toEqual([['rows']])
    expect(wrapper.emitted('removeRow')).toEqual([['rows', 0]])
    expect(wrapper.emitted('interactions')).toEqual([[[]]])
    wrapper.unmount()
  })
})
