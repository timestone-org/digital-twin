/** @fileoverview 验证专属属性面板的表单渲染、预设状态、配置事件与子编辑器入口行为。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import type {
  DashboardNodePayload,
  ModuleManifest,
  ModuleSubEditor,
} from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { DtHelpTip, DtTooltip } from '@dt/ui'

import { installConfigControls } from '@/features/dashboard/configControls'
import { EDITOR_SUB_EDITOR_KEY } from '@/features/dashboard/editorContext'
import PropertyPanel from '@/pages/DashboardEditor/components/PropertyPanel.vue'

// 演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 100 },
  configSchema: [
    {
      key: 'title',
      label: '标题',
      type: 'string',
      group: '标题',
      default: '缺省标题',
    },
    { key: 'showBar', label: '显示条', type: 'boolean', group: '标题' },
    {
      key: 'note',
      label: '备注',
      type: 'string',
      group: '标题',
      when: { key: 'showBar', in: [true] },
    },
    { key: 'accent', label: '强调色', type: 'color', group: '外观' },
  ],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

// 演示节点载荷
const NODE: DashboardNodePayload = {
  id: 'n1',
  dashboardId: 'd1',
  parentId: null,
  clientKey: null,
  moduleType: 'demo',
  x: 12,
  y: 34,
  w: 56,
  h: 78,
  zIndex: 0,
  isVisible: true,
  configJson: {},
  createdAt: '',
  updatedAt: '',
  bindings: [],
}

/**
 * 校验区间终点是否大于起点。
 * @param config 当前节点配置对象
 */
function validateRange(config: Record<string, unknown>): readonly string[] {
  return Number(config.end) > Number(config.start) ? [] : ['终点必须大于起点']
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 验证缺少专属配置时的空态展示。 */
describe('没有专属配置的模块', () => {
  /** 验证未提供清单时显示无专属配置空态提示。 */
  it('给一句能看的空态，而不是一片空白', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: undefined },
    })

    expect(wrapper.text()).toContain('无专属配置')
  })
})

/** 验证基于模块清单的专属表单动态渲染行为。 */
describe('泛型渲染', () => {
  /** 验证分组较多时支持搜索、展开并聚焦目标分组且不触发配置改动。 */
  it('超过四个可见分组时支持搜索、展开并聚焦，跳转不写配置', async () => {
    const groups = ['数据', '布局', '样式', '刻度', '目标轨道']
    const manifest: ModuleManifest = {
      ...MANIFEST,
      configSchema: groups.map((group) => ({
        key: group,
        label: group,
        type: 'string',
        group,
      })),
    }
    const wrapper = mount(PropertyPanel, {
      attachTo: document.body,
      props: { node: NODE, manifest },
    })
    try {
      const target = wrapper
        .findAll('summary')
        .find((one) => one.text() === '目标轨道')
      if (!target) throw new Error('缺少目标轨道分组')
      expect(target.attributes('aria-expanded')).toBe('false')
      const scroll = vi.fn()
      wrapper.get<HTMLDivElement>('.dt-prop').element.scrollTo = scroll
      await wrapper
        .get('[role="combobox"][aria-label="跳到配置分组"]')
        .trigger('click')
      const menu = new DOMWrapper(document.body)
      await menu.get('input[placeholder="搜索分组名称"]').setValue('轨道')
      const options = menu.findAll('[role="option"]')
      expect(options.map((one) => one.text())).toEqual(['目标轨道'])
      await options[0]?.trigger('click')
      await flushPromises()
      expect(target.attributes('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(target.element)
      expect(scroll).toHaveBeenCalledOnce()
      expect(wrapper.emitted('config')).toBeUndefined()
      await target.trigger('click')
      expect(target.attributes('aria-expanded')).toBe('false')
      await wrapper.setProps({
        manifest: {
          ...manifest,
          configSchema: manifest.configSchema.slice(0, 4),
        },
      })
      expect(wrapper.find('[aria-label="跳到配置分组"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
  /** 验证字段帮助文案仅通过按需帮助入口展示。 */
  it('字段帮助只保留标签旁的按需入口', () => {
    const wrapper = mount(PropertyPanel, {
      props: {
        node: NODE,
        manifest: {
          ...MANIFEST,
          configSchema: [
            {
              key: 'title',
              label: '标题',
              type: 'string',
              help: '留空则不显示标题栏。',
            },
          ],
        },
      },
    })

    expect(wrapper.text()).not.toContain('留空则不显示标题栏。')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '标题说明',
      text: '留空则不显示标题栏。',
    })
  })

  /** 验证字段标签与对应输入控件正确关联。 */
  it('字段的可见标签关联到该行的原生输入', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })
    const input = wrapper.get('input.dt-input__el')
    expect(
      wrapper
        .findAll('label')
        .some(
          (label) =>
            label.text() === '标题' &&
            label.attributes('for') === input.attributes('id'),
        ),
    ).toBe(true)
  })

  /** 验证跨字段校验失败时呈现错误提示。 */
  it('跨字段配置无效时使用错误提示明确说明', () => {
    const wrapper = mount(PropertyPanel, {
      props: {
        node: { ...NODE, configJson: { start: 20, end: 10 } },
        manifest: {
          ...MANIFEST,
          configSchema: [
            { key: 'start', label: '起点', type: 'number' },
            { key: 'end', label: '终点', type: 'number' },
          ],
          validateConfig: validateRange,
        },
      },
    })

    expect(wrapper.find('[role="alert"]').text()).toContain('终点必须大于起点')
  })

  /** 验证面板按清单分组与标签渲染配置项。 */
  it('按清单声明摆出分段与字段标签', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })

    expect(wrapper.text()).toContain('标题')
    expect(wrapper.text()).toContain('外观')
    expect(wrapper.text()).toContain('强调色')
  })

  /** 验证带显示条件的字段随配置值变化动态显隐。 */
  it('条件不满足的字段不出现，满足了才出现', () => {
    const off = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })
    expect(off.text()).not.toContain('备注')

    const on = mount(PropertyPanel, {
      props: {
        node: { ...NODE, configJson: { showBar: true } },
        manifest: MANIFEST,
      },
    })
    expect(on.text()).toContain('备注')
  })

  /** 验证控件初始值采用清单声明的默认值。 */
  it('清单缺省铺进控件的当前值', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })
    const input = wrapper.find('.dt-input__el')

    expect((input.element as HTMLInputElement).value).toBe('缺省标题')
  })

  /** 验证预设按钮展示提示并在点击时抛送预设对象。 */
  it('清单声明了预设就摆出预设按钮，点一下整套抛上去', async () => {
    const preset = {
      id: 'p1',
      label: '极简',
      hint: '精简装饰并保留内容。',
      config: { title: 'x' },
    }
    const wrapper = mount(PropertyPanel, {
      props: {
        node: NODE,
        manifest: { ...MANIFEST, configPresets: [preset] },
      },
    })

    const pill = wrapper
      .findAll('button.dt-btn')
      .find((button) => button.text() === '极简')
    expect(pill).toBeDefined()
    expect(pill?.attributes('title')).toBeUndefined()
    expect(wrapper.findComponent(DtTooltip).props('content')).toBe(
      '精简装饰并保留内容。',
    )
    expect(pill?.attributes('aria-describedby')).toBe(
      wrapper.findComponent(DtTooltip).attributes('aria-describedby'),
    )
    await pill?.trigger('click')

    expect(wrapper.emitted('preset')?.[0]).toEqual([preset])
  })

  /** 验证命中的预设按钮显示激活按压态，未命中项保持普通态。 */
  it('命中的预设走 DtButton 按压态（aria-pressed + soft），未命中的是 ghost', () => {
    const wrapper = mount(PropertyPanel, {
      props: {
        node: { ...NODE, configJson: { title: '缺省标题', showBar: true } },
        manifest: {
          ...MANIFEST,
          configPresets: [
            {
              id: 'hit-default',
              label: '默认标题',
              config: { title: '缺省标题' },
            },
            { id: 'hit-set', label: '开条', config: { showBar: true } },
            { id: 'miss', label: '别的', config: { title: '完全不同' } },
          ],
        },
      },
    })

    const stateOf = new Map(
      wrapper.findAll('button[aria-pressed]').map((button) => [
        button.text(),
        {
          pressed: button.attributes('aria-pressed'),
          active: button.classes('dt-btn--soft'),
        },
      ]),
    )

    expect(stateOf.get('默认标题')).toEqual({ pressed: 'true', active: true })
    expect(stateOf.get('开条')).toEqual({ pressed: 'true', active: true })
    expect(stateOf.get('别的')).toEqual({ pressed: 'false', active: false })
  })

  /** 验证半宽与整宽配置项在双列栅格中的占位表现。 */
  it('span:half 的字段带半行占位类、其余整行，分组是两列栅格', () => {
    const wrapper = mount(PropertyPanel, {
      props: {
        node: NODE,
        manifest: {
          ...MANIFEST,
          configSchema: [
            { key: 'a', label: '甲', type: 'string', span: 'half' },
            { key: 'b', label: '乙', type: 'string', span: 'full' },
            { key: 'c', label: '丙', type: 'string' },
          ],
        },
      },
    })

    const grid = wrapper.find('.dt-config-grid')
    expect(grid.exists()).toBe(true)
    expect(grid.findAll('.dt-config-grid__wide')).toHaveLength(2)
    expect(grid.get('[data-config-key="a"]').classes()).not.toContain(
      'dt-config-grid__wide',
    )
  })

  /** 验证专属配置面板不包含几何与显隐控件。 */
  it('不再画几何与显隐', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })

    expect(wrapper.text()).not.toContain('初始可见')
    expect(wrapper.findAll('.dt-number__el')).toHaveLength(0)
  })
})

/** 验证配置变更事件的抛出载荷。 */
describe('抛出的改动', () => {
  /** 验证输入修改抛出带路径与连续输入标记的配置事件。 */
  it('改配置抛 config，带路径与「是不是连续输入」', async () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: MANIFEST },
    })

    await wrapper.find('.dt-input__el').setValue('新标题')

    expect(wrapper.emitted('config')?.[0]).toEqual([['title'], '新标题', true])
  })
})

/** 验证声明子编辑器的字段在面板中的入口展示与交互。 */
describe('子编辑器入口', () => {
  const WITH_SUB: ModuleManifest = {
    ...MANIFEST,
    configSchema: [
      { key: 'title', label: '标题', type: 'string', group: '标题' },
      { key: 'scene', label: '场景', type: 'object', group: '场景' },
    ],
    subEditor: {
      configKey: 'scene',
      routeName: 'demo-editor',
      label: '打开场景编辑器',
      hint: '模型与锚点在那里配。',
    },
  }

  /** 验证子编辑器接管的字段渲染为入口按钮而非通用控件。 */
  it('被接管的字段画成入口按钮，不再画通用控件', () => {
    const opened: ModuleSubEditor[] = []
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: WITH_SUB },
      global: {
        provide: {
          [EDITOR_SUB_EDITOR_KEY as symbol]: (sub: ModuleSubEditor) => {
            opened.push(sub)
          },
        },
      },
    })

    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === '打开场景编辑器')
    expect(button).toBeDefined()
    expect(wrapper.text()).not.toContain('模型与锚点在那里配')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '打开场景编辑器说明',
      text: '模型与锚点在那里配。',
    })
    expect(
      wrapper.findAll('.dt-field__label').map((label) => label.text().trim()),
    ).not.toContain('场景')
    expect(wrapper.text()).toContain('尚未配置')
  })

  /** 验证未注入打开回调时不渲染子编辑器入口按钮。 */
  it('没人下发入口时不画按钮', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: WITH_SUB },
    })

    expect(
      wrapper
        .findAll('button')
        .some((item) => item.text() === '打开场景编辑器'),
    ).toBe(false)
  })

  /** 验证点击子编辑器入口按钮时传递完整子编辑器声明。 */
  it('点入口把这份声明原样交上去', async () => {
    const opened: ModuleSubEditor[] = []
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: WITH_SUB },
      global: {
        provide: {
          [EDITOR_SUB_EDITOR_KEY as symbol]: (sub: ModuleSubEditor) => {
            opened.push(sub)
          },
        },
      },
    })

    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === '打开场景编辑器')
    await button?.trigger('click')

    expect(opened).toEqual([WITH_SUB.subEditor])
  })

  /** 验证未被接管的其余字段继续使用通用控件渲染。 */
  it('其余字段照旧走通用控件', () => {
    const wrapper = mount(PropertyPanel, {
      props: { node: NODE, manifest: WITH_SUB },
    })

    expect(wrapper.find('input').exists()).toBe(true)
  })

  /** 验证子编辑器字段有配置内容时入口文案反映已配置状态。 */
  it('配过之后入口上说得出来', () => {
    const wrapper = mount(PropertyPanel, {
      props: {
        node: { ...NODE, configJson: { scene: { anchors: [] } } },
        manifest: WITH_SUB,
      },
    })

    expect(wrapper.text()).toContain('已配置')
  })
})
