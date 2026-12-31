/**
 * @fileoverview 节点样式预览组件契约测试，覆盖真实渲染复用、交互态与状态切换、尺寸控制与渐变 ID 隔离。
 */
import {
  TWIN_2D_STATES,
  Twin2dNodeBox,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { DtSegmented, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import Twin2dStylePreview from '@/pages/Twin2dEditor/components/Twin2dStylePreview.vue'

/** 夹具样式未通过归一化时抛出错误。 */
function throwMissing(): never {
  throw new Error('夹具样式没通过归一化')
}

/**
 * 构造仅含单行文字的测试节点样式。
 * @param text 显示文字内容
 * @param size 节点默认尺寸
 */
function styleOf(text: string, size = { w: 120, h: 80 }): Twin2dNodeStyle {
  return (
    normalizeTwin2dConfig({
      styles: [
        {
          id: 'st',
          name: '换热器',
          size,
          defaultStatus: 'online',
          prims: [{ id: 't1', kind: 'txt', src: { kind: 'lit', text } }],
        },
      ],
    }).styles[0] ?? throwMissing()
  )
}

/**
 * 挂载样式预览组件。
 * @param nodeStyle 传入的节点样式
 */
function mountPreview(nodeStyle: Twin2dNodeStyle = styleOf('原样')) {
  return mount(Twin2dStylePreview, { props: { nodeStyle } })
}

/** 样式预览组件包装器类型。 */
type Wrapper = ReturnType<typeof mountPreview>

/**
 * 获取内部节点渲染组件当前收到的 props。
 * @param wrapper 已挂载的组件包装器
 */
function boxProps(wrapper: Wrapper) {
  return wrapper.getComponent(Twin2dNodeBox).props()
}

/**
 * 向指定测试标识的数字输入框填入值并触发 change 事件。
 * @param wrapper 已挂载的组件包装器
 * @param test 输入框的 data-test 属性值
 * @param text 待输入的字符串
 */
async function typeNumber(
  wrapper: Wrapper,
  test: string,
  text: string,
): Promise<void> {
  const input = wrapper.get(`input[data-test="${test}"]`)
  await input.setValue(text)
  await input.trigger('change')
}

/**
 * 将尺寸模式切换为自定义档位。
 * @param wrapper 已挂载的组件包装器
 */
async function switchToCustom(wrapper: Wrapper): Promise<void> {
  wrapper.getComponent(DtSegmented).vm.$emit('update:modelValue', 'custom')
  await wrapper.vm.$nextTick()
}

/** 验证样式预览直接复用节点渲染组件并响应属性更新。 */
describe('画的是真渲染件', () => {
  /** 验证预览内部渲染 Twin2dNodeBox 组件。 */
  it('复用 Twin2dNodeBox，不另画一份示意图', () => {
    const wrapper = mountPreview()

    expect(wrapper.findComponent(Twin2dNodeBox).exists()).toBe(true)
    expect(boxProps(wrapper).nodeStyle).toMatchObject({ id: 'st' })
  })

  /** 验证样式属性更新后预览文本同步刷新。 */
  it('样式一改画面跟着变', async () => {
    const wrapper = mountPreview(styleOf('改之前'))
    expect(wrapper.text()).toContain('改之前')

    await wrapper.setProps({ nodeStyle: styleOf('改之后') })

    expect(wrapper.text()).toContain('改之后')
    expect(wrapper.text()).not.toContain('改之前')
  })

  /** 验证预览使用本地槽位读取器而不连接实时数据源。 */
  it('槽位读数按示例值填，一处实时数据都不接', () => {
    const wrapper = mountPreview()

    expect(boxProps(wrapper).readSlot).toBeTypeOf('function')
    expect(boxProps(wrapper).slotValues).toBeInstanceOf(Map)
  })

  /** 验证预览显示当前渲染尺寸文本。 */
  it('框上写着当下这一格画的是多大', () => {
    const wrapper = mountPreview(styleOf('原样', { w: 240, h: 60 }))

    expect(wrapper.get('[data-test="style-preview-size"]').text()).toBe(
      '240 × 60',
    )
  })
})

/** 验证预览交互态开关清单与多选传递行为。 */
describe('交互态那排开关', () => {
  /** 验证交互态开关与共享状态清单一致。 */
  it('五档一个不少，与包里那份清单同源', () => {
    const wrapper = mountPreview()
    const keys = wrapper
      .findAll('[data-test^="style-preview-state-"]')
      .map((node) => node.attributes('data-test'))

    expect(keys).toEqual(
      TWIN_2D_STATES.map((state) => `style-preview-state-${state}`),
    )
  })

  /** 验证未开启任何交互态时传递空状态数组。 */
  it('一档都没开时渲染件收到空表', () => {
    expect(boxProps(mountPreview()).states).toEqual([])
  })

  /** 验证点击交互态按钮可切换开启与关闭。 */
  it('按一下就把那一档喂给渲染件，再按一下摘掉', async () => {
    const wrapper = mountPreview()
    const key = '[data-test="style-preview-state-hover"]'

    await wrapper.get(key).trigger('click')
    expect(boxProps(wrapper).states).toEqual(['hover'])

    await wrapper.get(key).trigger('click')
    expect(boxProps(wrapper).states).toEqual([])
  })

  /** 验证支持同时激活多个交互态。 */
  it('几档能一起开，变体叠着的样子才看得出来', async () => {
    const wrapper = mountPreview()

    await wrapper
      .get('[data-test="style-preview-state-hover"]')
      .trigger('click')
    await wrapper
      .get('[data-test="style-preview-state-alarm"]')
      .trigger('click')

    expect(boxProps(wrapper).states).toEqual(['hover', 'alarm'])
  })

  /** 验证开启镜像态时同步设置节点水平翻转。 */
  it('镜像那一档连节点自己也翻过来，不是只喂一档变体', async () => {
    const wrapper = mountPreview()

    await wrapper
      .get('[data-test="style-preview-state-flipped"]')
      .trigger('click')

    expect(boxProps(wrapper).node).toMatchObject({ flipX: true })
  })
})

/** 验证预览状态下拉框对渲染状态参数的影响。 */
describe('状态四档', () => {
  /** 验证默认档位向渲染组件传入 null。 */
  it('缺省那一档喂 null，样式自己的 defaultStatus 不被盖掉', () => {
    expect(boxProps(mountPreview()).status).toBeNull()
  })

  /** 验证选择具体状态后透传对应状态值。 */
  it('切到具体一档就把它当数据线上的覆盖喂下去', async () => {
    const wrapper = mountPreview()

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'alarm')
    await wrapper.vm.$nextTick()

    expect(boxProps(wrapper).status).toBe('alarm')
  })

  /** 验证非法状态值回退至默认 null。 */
  it('认不出的取值退回缺省那一档', async () => {
    const wrapper = mountPreview()

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'nope')
    await wrapper.vm.$nextTick()

    expect(boxProps(wrapper).status).toBeNull()
  })
})

/** 验证默认与自定义两种预览尺寸模式。 */
describe('尺寸两档', () => {
  /** 验证默认模式按样式自带尺寸渲染。 */
  it('缺省按样式自己的 size 画', () => {
    const wrapper = mountPreview(styleOf('原样', { w: 200, h: 100 }))

    expect(boxProps(wrapper).node).toMatchObject({ w: 0, h: 0 })
    expect(wrapper.get('[data-test="style-preview-size"]').text()).toBe(
      '200 × 100',
    )
  })

  /** 验证仅在自定义档位下显示宽高输入框。 */
  it('切到自定义那一档才出两个尺寸框', async () => {
    const wrapper = mountPreview()
    expect(wrapper.find('[data-test="style-preview-w"]').exists()).toBe(false)

    await switchToCustom(wrapper)

    expect(wrapper.find('[data-test="style-preview-w"]').exists()).toBe(true)
  })

  /** 验证修改自定义宽度后节点尺寸与展示文本同步更新。 */
  it('自定义尺寸真的把节点拉过去，好验容器族跟不跟得住', async () => {
    const wrapper = mountPreview(styleOf('原样', { w: 120, h: 80 }))

    await switchToCustom(wrapper)
    await typeNumber(wrapper, 'style-preview-w', '320')

    expect(boxProps(wrapper).node).toMatchObject({ w: 320, h: 80 })
    expect(wrapper.get('[data-test="style-preview-size"]').text()).toBe(
      '320 × 80',
    )
  })

  /** 验证切换为其他样式时自定义尺寸重置为新样式默认尺寸。 */
  it('换一份样式时自定义尺寸回到新样式的缺省', async () => {
    const wrapper = mountPreview(styleOf('原样', { w: 120, h: 80 }))
    await switchToCustom(wrapper)

    await wrapper.setProps({
      nodeStyle: {
        ...styleOf('另一份', { w: 60, h: 40 }),
        id: 'st2',
      },
    })

    expect(wrapper.get('[data-test="style-preview-size"]').text()).toBe(
      '60 × 40',
    )
  })
})

/** 验证缩略模式隐藏交互控制栏。 */
describe('缩略档', () => {
  /** 验证 compact 模式下仅渲染节点图形而隐藏状态开关。 */
  it('compact 时那排开关整个不出，只留一张图', () => {
    const wrapper = mount(Twin2dStylePreview, {
      props: { nodeStyle: styleOf('原样'), compact: true },
    })

    expect(wrapper.findComponent(Twin2dNodeBox).exists()).toBe(true)
    expect(wrapper.find('[data-test="style-preview-states"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="style-preview-status"]').exists()).toBe(
      false,
    )
  })
})

// 包含局部渐变定义的测试节点样式
const GRADIENT_STYLE: Twin2dNodeStyle =
  normalizeTwin2dConfig({
    styles: [
      {
        id: 'grad',
        name: '带渐变的',
        size: { w: 120, h: 80 },
        prims: [
          {
            id: 'v1',
            kind: 'vec',
            shape: { kind: 'rect', x: 0, y: 0, w: 10, h: 10, r: 0 },
            fill: { kind: 'gradient', ref: 'g1' },
            gradients: [
              {
                id: 'g1',
                kind: 'linear',
                stops: [
                  { at: 0, color: '#0ff' },
                  { at: 1, color: '#f0f' },
                ],
              },
            ],
          },
        ],
      },
    ],
  }).styles[0] ?? throwMissing()

// 同应用内并排渲染两份样式预览的宿主组件
const TwoPreviews = defineComponent({
  /** 渲染两份使用相同渐变样式的预览组件。 */
  setup() {
    return () =>
      h('div', [
        h(Twin2dStylePreview, { nodeStyle: GRADIENT_STYLE }),
        h(Twin2dStylePreview, { nodeStyle: GRADIENT_STYLE }),
      ])
  },
})

/** 验证同应用内多个预览实例的渐变 ID 互不冲突。 */
describe('两张预览同时在场', () => {
  /** 验证两个预览实例生成的 linearGradient ID 各自唯一。 */
  it('渐变的 DOM id 不撞号，否则第二张取到第一张那份渐变', () => {
    const wrapper = mount(TwoPreviews)
    const ids = wrapper
      .findAll('linearGradient')
      .map((node) => node.attributes('id'))

    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })
})

/** 验证同一样式修改默认尺寸后切换自定义档位采用最新值。 */
describe('自定义尺寸的种子', () => {
  /** 验证样式默认尺寸变更后再次切入自定义档位会初始化为新尺寸。 */
  it('同一份样式改了缺省尺寸，再切到自定义时种的是新的那个数', async () => {
    const wrapper = mountPreview(styleOf('原样', { w: 120, h: 80 }))

    await wrapper.setProps({ nodeStyle: styleOf('原样', { w: 300, h: 200 }) })
    await switchToCustom(wrapper)

    expect(boxProps(wrapper).node).toMatchObject({ w: 300, h: 200 })
  })
})
