/**
 * @fileoverview 验证批量配置表单的交集字段筛选、混合状态标识、
 * 预设切换、嵌套对象子字段更新与空态展示契约。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { DtTooltip } from '@dt/ui'

import type { BatchFieldState } from '@/features/dashboard/batchConfig'
import { installConfigControls } from '@/features/dashboard/configControls'
import BatchConfigForm from '@/pages/DashboardEditor/components/BatchConfigForm.vue'
import BatchFieldRow from '@/pages/DashboardEditor/components/BatchFieldRow.vue'

// 默认批量配置演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [
    { key: 'title', label: '标题', type: 'string' },
    { key: 'showUnit', label: '显示单位', type: 'boolean', default: true },
    {
      key: 'unit',
      label: '单位',
      type: 'string',
      when: { key: 'showUnit', in: [true] },
    },
  ],
  configPresets: [
    { id: 'plain', label: '朴素', config: { title: '朴' } },
    { id: 'fancy', label: '花哨', config: { title: '花' } },
  ],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用大屏节点。
 * @param id 节点标识
 * @param configJson 节点配置对象
 */
function node(
  id: string,
  configJson: Record<string, unknown> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson,
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 挂载批量配置表单测试组件。
 * @param nodes 参与批量配置的节点列表
 * @param over 可选的模块清单覆盖项
 */
function mountForm(
  nodes: DashboardNodePayload[],
  over: { manifest?: ModuleManifest | undefined } = {},
) {
  const manifest = 'manifest' in over ? over.manifest : MANIFEST
  return mount(BatchConfigForm, {
    props: { nodes, primary: nodes[nodes.length - 1] ?? null, manifest },
  })
}

/**
 * 读取当前表单渲染的字段键顺序。
 * @param wrapper 已挂载的表单包装器
 */
function rowKeys(wrapper: ReturnType<typeof mountForm>): string[] {
  return wrapper
    .findAllComponents(BatchFieldRow)
    .map((row) => (row.props('state') as BatchFieldState).field.key)
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 验证交集字段表的筛选、变更转发与混合态标记。 */
describe('交集字段表', () => {
  /** 验证全部选中节点共同可见的字段均被渲染。 */
  it('两个节点都可见的字段各占一行', () => {
    expect(rowKeys(mountForm([node('a'), node('b')]))).toEqual([
      'title',
      'showUnit',
      'unit',
    ])
  })

  /** 验证任一节点不满足显示条件的字段被剔除。 */
  it('任一节点上 when 不可见的字段不出现', () => {
    expect(
      rowKeys(mountForm([node('a'), node('b', { showUnit: false })])),
    ).toEqual(['title', 'showUnit'])
  })

  /** 验证字段修改原样向上抛出配置变更事件。 */
  it('字段一改把 config 事件原样转上去', async () => {
    const wrapper = mountForm([node('a'), node('b')])

    await wrapper.find('.dt-input__el').setValue('统一标题')

    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['title'],
      '统一标题',
      true,
    ])
  })

  /** 验证节点间取值不同的字段显示混合徽标。 */
  it('值不一致的字段挂「混合」徽标，展示主选中的值', () => {
    const wrapper = mountForm([
      node('a', { title: '甲' }),
      node('b', { title: '乙' }),
    ])

    expect(wrapper.find('[data-test="batch-mixed"]').exists()).toBe(true)
    const mixedBool = mountForm([
      node('a', { showUnit: true }),
      node('b', { showUnit: false }),
    ])
    expect(mixedBool.find('[data-test="batch-mixed"]').exists()).toBe(true)
  })
})

/** 验证配置预设条的提示展示、触发事件与激活判定。 */
describe('预设条', () => {
  /** 验证预设说明使用提示组件而非原生属性。 */
  it('预设说明使用设计系统提示，不写原生 title', () => {
    const wrapper = mountForm([node('a')], {
      manifest: {
        ...MANIFEST,
        configPresets: [
          {
            id: 'plain',
            label: '朴素',
            hint: '移除装饰效果。',
            config: { title: '朴' },
          },
        ],
      },
    })

    expect(
      wrapper.get('[data-test="batch-preset-plain"]').attributes('title'),
    ).toBeUndefined()
    const tip = wrapper
      .findAllComponents(DtTooltip)
      .find((item) => item.props('content') === '移除装饰效果。')
    expect(tip).toBeDefined()
    expect(
      wrapper
        .get('[data-test="batch-preset-plain"]')
        .attributes('aria-describedby'),
    ).toBe(tip?.attributes('aria-describedby'))
  })

  /** 验证点击预设按钮抛出对应预设事件。 */
  it('每个预设一个按钮，点了抛 preset', async () => {
    const wrapper = mountForm([node('a'), node('b')])

    await wrapper.find('[data-test="batch-preset-fancy"]').trigger('click')

    expect(wrapper.emitted('preset')).toEqual([
      [{ id: 'fancy', label: '花哨', config: { title: '花' } }],
    ])
  })

  /** 验证预设激活状态依据主选中节点判定。 */
  it('「生效中」按主选中的 resolved 判定', () => {
    const wrapper = mountForm([
      node('a', { title: '朴' }),
      node('b', { title: '花' }),
    ])

    expect(
      wrapper
        .find('[data-test="batch-preset-fancy"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    expect(
      wrapper
        .find('[data-test="batch-preset-plain"]')
        .attributes('aria-pressed'),
    ).toBe('false')
  })
})

/** 验证缺少主选中节点时的激活判定回退行为。 */
describe('主选中缺席', () => {
  /** 验证无主选中节点时以首个节点判定生效预设。 */
  it('没有主选中时「生效中」退回首个节点判定', () => {
    const nodes = [node('a', { title: '朴' }), node('b', { title: '花' })]
    const wrapper = mount(BatchConfigForm, {
      props: { nodes, primary: null, manifest: MANIFEST },
    })

    expect(
      wrapper
        .find('[data-test="batch-preset-plain"]')
        .attributes('aria-pressed'),
    ).toBe('true')
  })
})

/** 验证无可用字段与预设时的空态提示。 */
describe('空态', () => {
  /** 验证无字段且无预设时展示空态说明。 */
  it('没有可批量的字段也没有预设时给一句空态', () => {
    const bare: ModuleManifest = {
      ...MANIFEST,
      configSchema: [],
      configPresets: [],
    }

    expect(
      mountForm([node('a'), node('b')], { manifest: bare }).text(),
    ).toContain('这一类模块没有可批量修改的配置项')
  })

  /** 验证模块清单缺失时展示空态说明。 */
  it('清单缺失（模块没注册）同样落到空态而不是炸', () => {
    expect(
      mountForm([node('a'), node('b')], { manifest: undefined }).text(),
    ).toContain('这一类模块没有可批量修改的配置项')
  })
})

/** 验证嵌套对象子字段的批量筛选、编辑与清空行为。 */
describe('批量修改对象子字段', () => {
  const configSchema: ModuleManifest['configSchema'] = [
    {
      key: 'panel',
      label: '面板',
      type: 'object',
      fields: [
        { key: 'visible', label: '可见', type: 'boolean', default: true },
        {
          key: 'secret',
          label: '可见时设置',
          type: 'string',
          when: { key: 'visible', in: [true] },
        },
        { key: 'caption', label: '标题', type: 'string' },
        {
          key: 'look',
          label: '样式',
          type: 'object',
          fields: [
            { key: 'width', label: '宽度', type: 'number' },
            {
              key: 'rows',
              label: '列表',
              type: 'array',
              itemSchema: [{ key: 'name', label: '名称', type: 'string' }],
            },
            { key: 'font', label: '字体', type: 'font' },
          ],
        },
      ],
    },
  ]
  const nodes = [
    node('a', {
      panel: {
        visible: false,
        secret: '甲',
        caption: '原名',
        look: {
          width: 6,
          font: { size: 14, color: 'red' },
          rows: [{ name: 'A' }],
        },
      },
    }),
    node('b', {
      panel: {
        visible: true,
        secret: '乙',
        caption: '原名',
        look: {
          width: 7,
          font: { size: 16, color: 'blue' },
          rows: [{ name: 'B' }],
        },
      },
    }),
  ]
  /** 挂载使用嵌套对象表单结构的测试组件。 */
  const render = () =>
    mountForm(nodes, { manifest: { ...MANIFEST, configSchema } })

  /** 验证嵌套条件取交集并标记存在差异的叶子字段。 */
  it('嵌套条件取交集，共同字段显示原值，有差异的叶子有混合标识', () => {
    const wrapper = render()
    expect(wrapper.find('[data-config-key="secret"]').exists()).toBe(false)
    expect(
      wrapper.get<HTMLInputElement>('[data-config-key="caption"] input').element
        .value,
    ).toBe('原名')
    expect(
      wrapper
        .find('[data-config-key="width"] [data-test="batch-mixed"]')
        .exists(),
    ).toBe(true)
  })

  /** 验证编辑或清空多级数值仅发出对应路径变更。 */
  it('编辑与清空多级数值只向文档写相应路径', async () => {
    const wrapper = render()
    const control = wrapper.get('[data-config-key="width"] input')
    await control.setValue('24')
    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['panel', 'look', 'width'],
      24,
      true,
    ])
    await control.setValue('')
    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['panel', 'look', 'width'],
      undefined,
      true,
    ])
  })

  /** 验证清空字体子键仅移除对应属性路径。 */
  it('清空字体子键仅移除该键', async () => {
    const wrapper = render()
    const fontSize = wrapper.get('[data-config-key="font"] [role="spinbutton"]')
    await fontSize.setValue('')
    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['panel', 'look', 'font', 'size'],
      undefined,
      true,
    ])
  })

  /** 验证新增列表行以整份替换方式抛出列表路径变更。 */
  it('列表维持整份替换，修改列表不会重写外层对象', async () => {
    const wrapper = render()
    const button = wrapper
      .get('[data-config-key="rows"]')
      .findAll('button')
      .find(
        (item) => item.text().includes('新增') || item.text().includes('添加'),
      )
    if (!button) throw new Error('缺少新增列表行入口')
    await button.trigger('click')
    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['panel', 'look', 'rows'],
      [{}],
      false,
    ])
  })
})
