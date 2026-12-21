/**
 * @fileoverview 校验节点容器组件的根位姿与变量注入、状态解析、悬停变体与翻转逻辑、覆盖优先级、子树上下文、槽位与图标解析以及字段条件求值。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import {
  TWIN_2D_SENSOR_DEFS,
  TWIN_2D_SENSOR_DEFAULT_AT,
  twin2dSensorIdPrefix,
  twin2dSensorPill,
  twin2dSensorSlot,
} from '../../src/presets/sensors'
import Twin2dNodeBox from '../../src/render/Twin2dNodeBox.vue'
import Twin2dPrimView from '../../src/render/Twin2dPrimView.vue'
import { pin } from '../../src/testing/layoutPin'
import type { Twin2dSlotValues } from '../../src/expr'
import type { Twin2dStatus } from '../../src/kinds'
import type { Twin2dIconResolver, Twin2dSlotRead } from '../../src/paintText'
import type {
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dVariant,
} from '../../src/types'
import type {
  Twin2dBorder,
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dLayout,
  Twin2dPrim as Twin2dPrimNode,
  Twin2dPrimBase,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../../src/typesPrim'

/** 按槽键读取口径与当前值的函数类型。 */
type SlotReader = (key: string) => Twin2dSlotRead | null

// 测试用图元基础属性
const BASE: Omit<Twin2dPrimBase, 'id'> = {
  at: { kind: 'flow' },
  size: { w: 40, h: 40 },
  minWidth: null,
  maxWidth: null,
  z: 0,
  opacity: 1,
  hidden: false,
  when: null,
  anim: null,
  transition: null,
  rotate: 0,
  scale: 1,
  transformOrigin: '50% 50%',
  pointerEvents: 'auto',
  keepUpright: false,
}

// 测试用容器布局配置
const LAYOUT: Twin2dLayout = {
  flow: 'row',
  gap: 6,
  align: 'center',
  justify: 'start',
  wrap: false,
  pad: [4, 8, 12, 16],
}

// 测试用默认无边框配置
const BORDER: Twin2dBorder = {
  width: 0,
  style: 'none',
  color: '',
  sides: { top: true, right: true, bottom: true, left: true },
}

/**
 * 构造测试用容器图元。
 * @param patch 可选覆盖字段
 */
function boxOf(patch: Partial<Twin2dBoxPrim> = {}): Twin2dBoxPrim {
  return {
    ...BASE,
    id: 'frame',
    kind: 'box',
    layout: LAYOUT,
    fills: [],
    border: BORDER,
    radius: 0,
    shadows: [],
    backdropBlur: 0,
    clip: false,
    cursor: 'default',
    children: [],
    ...patch,
  }
}

/**
 * 构造测试用文本图元。
 * @param patch 可选覆盖字段
 */
function txtOf(patch: Partial<Twin2dTxtPrim> = {}): Twin2dTxtPrim {
  return {
    ...BASE,
    id: 'label',
    kind: 'txt',
    src: { kind: 'label' },
    font: {},
    lineHeight: null,
    align: 'start',
    baseline: 'auto',
    nowrap: false,
    ellipsis: false,
    titleAttr: false,
    shadows: [],
    outline: null,
    ...patch,
  }
}

/**
 * 构造测试用图标图元。
 * @param patch 可选覆盖字段
 */
function icoOf(patch: Partial<Twin2dIcoPrim> = {}): Twin2dIcoPrim {
  return {
    ...BASE,
    id: 'glyph',
    kind: 'ico',
    src: { kind: 'sprite', id: 'ico-hx' },
    color: 'currentColor',
    ...patch,
  }
}

/**
 * 构造测试用矢量图元。
 * @param patch 可选覆盖字段
 */
function vecOf(patch: Partial<Twin2dVecPrim> = {}): Twin2dVecPrim {
  return {
    ...BASE,
    id: 'dot',
    kind: 'vec',
    coord: 'unit',
    shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1, rx: 0 },
    fill: { kind: 'none' },
    strokes: [],
    gradients: [],
    stretch: false,
    ...patch,
  }
}

/**
 * 构造非方形测试节点对象。
 * @param patch 可选覆盖字段
 */
function nodeOf(patch: Partial<Twin2dNode> = {}): Twin2dNode {
  return {
    id: 'n1',
    styleId: 's1',
    x: 40,
    y: 20,
    w: 200,
    h: 120,
    rotate: 0,
    flipX: false,
    flipY: false,
    label: '一号换热站',
    labelPos: 'bottom',
    status: '',
    accent: '',
    badge: '',
    badgeColor: '',
    badgeShape: 'round',
    tags: {},
    slots: [],
    layers: [],
    patch: {},
    ports: [],
    ...patch,
  }
}

/**
 * 构造测试用节点样式对象。
 * @param patch 可选覆盖字段
 */
function styleOf(patch: Partial<Twin2dNodeStyle> = {}): Twin2dNodeStyle {
  return {
    id: 's1',
    name: '换热站',
    category: 'device',
    accent: '',
    defaultStatus: 'online',
    size: { w: 160, h: 90 },
    prims: [boxOf({ children: [txtOf()] }), vecOf()],
    ports: [],
    slots: [],
    outline: { kind: 'rect', r: 0 },
    variants: [],
    ...patch,
  }
}

/** 构造包含局部线性渐变矢量图元的测试样式。 */
function gradientStyle(): Twin2dNodeStyle {
  return styleOf({
    prims: [
      vecOf({
        gradients: [
          {
            id: 'g1',
            kind: 'linear',
            x1: 0,
            y1: 0,
            x2: 1,
            y2: 1,
            stops: [
              { id: 's0', at: 0, color: 'var(--t2-fill-a)' },
              { id: 's1', at: 1, color: 'var(--t2-fill-b)' },
            ],
          },
        ],
      }),
    ],
  })
}

/**
 * 构造测试用悬停变体定义。
 * @param patch 可选覆盖字段
 */
function hoverVariant(patch: Partial<Twin2dVariant> = {}): Twin2dVariant {
  return {
    id: 'v-hover',
    when: { kind: 'state', state: 'hover' },
    patch: { frame: { opacity: 0.5 } },
    rootPatch: { z: 30 },
    ...patch,
  }
}

/** 节点容器组件挂载选项。 */
interface RenderOptions {
  node?: Twin2dNode
  nodeStyle?: Twin2dNodeStyle
  status?: Twin2dStatus | null
  slotValues?: Twin2dSlotValues
  readSlot?: SlotReader
  resolveIcon?: Twin2dIconResolver
  idPrefix?: string
}

/**
 * 挂载节点容器组件并按需传入可选插槽回调。
 * @param options 挂载属性选项
 */
function render(options: RenderOptions = {}) {
  const { readSlot, resolveIcon, ...rest } = options
  return mount(Twin2dNodeBox, {
    props: {
      node: rest.node ?? nodeOf(),
      nodeStyle: rest.nodeStyle ?? styleOf(),
      ...(rest.status === undefined ? {} : { status: rest.status }),
      ...(rest.slotValues === undefined ? {} : { slotValues: rest.slotValues }),
      ...(rest.idPrefix === undefined ? {} : { idPrefix: rest.idPrefix }),
      ...(readSlot === undefined ? {} : { readSlot }),
      ...(resolveIcon === undefined ? {} : { resolveIcon }),
    },
  })
}

/**
 * 读取节点根元素的内联样式字符串。
 * @param wrapper 组件挂载包装器
 */
function styleOfRoot(wrapper: ReturnType<typeof render>): string {
  return wrapper.get('[data-test="node"]').attributes('style') ?? ''
}

/**
 * 按图元标识获取子图元组件当前接收到的图元对象。
 * @param wrapper 组件挂载包装器
 * @param id 图元标识
 */
function primAt(
  wrapper: ReturnType<typeof render>,
  id: string,
): Twin2dPrimNode | undefined {
  return wrapper
    .findAllComponents(Twin2dPrimView)
    .map((child) => child.props('prim') as Twin2dPrimNode)
    .find((prim) => prim.id === id)
}

/** 验证节点根容器的类名、尺寸、定位变换与变量注入。 */
describe('根容器', () => {
  /** 验证根容器挂载基础类与当前生效状态修饰类。 */
  it('挂 .t2-node 与按生效状态的那个类', () => {
    const wrapper = render()

    expect(wrapper.classes()).toContain('t2-node')
    expect(wrapper.classes()).toContain('t2-node--online')
  })

  /** 验证根容器使用节点自身宽高。 */
  it('尺寸取节点自己的宽高', () => {
    const style = styleOfRoot(render())

    expect(style).toContain('width: 200px')
    expect(style).toContain('height: 120px')
  })

  /** 验证节点宽高为零时回退至样式默认尺寸。 */
  it('宽高为 0 时跟样式的 size 走', () => {
    const style = styleOfRoot(render({ node: nodeOf({ w: 0, h: 0 }) }))

    expect(style).toContain('width: 160px')
    expect(style).toContain('height: 90px')
  })

  /** 验证根容器左上定位固定为零并使用 transform 定位。 */
  it('left 与 top 恒为 0，位移全交给 transform', () => {
    const style = styleOfRoot(render())

    expect(style).toContain('left: 0')
    expect(style).toContain('top: 0')
  })

  /** 验证节点位姿变换按平移、旋转、缩放顺序组合。 */
  it('位姿是 translate → rotate → scale 三段', () => {
    const node = nodeOf({ rotate: 90, flipX: true })

    expect(styleOfRoot(render({ node }))).toContain(
      'transform: translate(40px, 20px) rotate(90deg) scale(-1, 1)',
    )
  })

  /** 验证根容器输出全部主题与运行时 CSS 变量。 */
  it('六个 --t2-* 都注在根上', () => {
    const style = styleOfRoot(render())

    for (const name of [
      '--t2-accent',
      '--t2-badge',
      '--t2-fill-a',
      '--t2-fill-b',
      '--t2-anim-dur',
      '--t2-status',
    ]) {
      expect(style).toContain(`${name}:`)
    }
  })
})

/** 验证节点状态三级解析优先级及各档位状态色映射。 */
describe('生效状态三级', () => {
  /** 验证运行时状态覆盖节点静态状态。 */
  it('数据线上的覆盖压过节点上的静态状态', () => {
    const node = nodeOf({ status: 'online' })

    const style = styleOfRoot(render({ node, status: 'alarm' }))

    expect(style).toContain('--t2-status: var(--state-danger)')
  })

  /** 验证运行时状态为空时使用节点静态状态。 */
  it('覆盖为 null 时用节点上的静态状态', () => {
    const node = nodeOf({ status: 'alarm' })

    const style = styleOfRoot(render({ node, status: null }))

    expect(style).toContain('--t2-status: var(--state-danger)')
  })

  /** 验证节点无静态状态时回退至样式默认状态。 */
  it('节点没给状态时用样式的缺省', () => {
    const nodeStyle = styleOf({ defaultStatus: 'warning' })

    const style = styleOfRoot(render({ nodeStyle }))

    expect(style).toContain('--t2-status: var(--state-warning)')
  })

  /** 验证各可见状态档位映射至对应的语义状态色变量。 */
  it.each([
    ['online', 'var(--state-success)'],
    ['warning', 'var(--state-warning)'],
    ['alarm', 'var(--state-danger)'],
    ['offline', 'var(--state-idle)'],
  ] as const)('%s 档的状态色是 %s', (status, color) => {
    const style = styleOfRoot(render({ status }))

    expect(style).toContain(`--t2-status: ${color}`)
  })

  /** 验证隐藏状态档位不输出状态色变量。 */
  it('hidden 档一条 --t2-status 都不产', () => {
    const nodeStyle = styleOf({ defaultStatus: 'hidden' })

    const style = styleOfRoot(render({ nodeStyle }))

    expect(style).not.toContain('--t2-status')
  })

  /** 验证根容器的 data-status 属性与生效状态一致。 */
  it('生效状态也落在 data 属性上', () => {
    const wrapper = render({ status: 'alarm' })

    expect(wrapper.attributes('data-status')).toBe('alarm')
  })
})

/** 验证节点悬停态检测、悬浮卡翻转、补丁应用与根节点样式覆盖。 */
describe('hover 自检', () => {
  /** 验证鼠标进入时将越出舞台底边的悬浮卡翻转至节点上方。 */
  it('进入时先把会越出舞台下沿的悬浮卡翻到节点上方', async () => {
    const stage = document.createElement('div')
    stage.className = 't2-stage'
    const viewport = document.createElement('div')
    viewport.className = 't2-stage__viewport'
    stage.append(viewport)
    document.body.append(stage)
    const tip = boxOf({
      id: 'tip',
      at: {
        kind: 'abs',
        left: '50%',
        right: null,
        top: null,
        bottom: -10,
        tx: '-50%',
        ty: '100%',
      },
      opacity: 0,
      pointerEvents: 'none',
    })
    const wrapper = mount(Twin2dNodeBox, {
      props: { node: nodeOf(), nodeStyle: styleOf({ prims: [tip] }) },
      attachTo: viewport,
    })
    const card = wrapper.get('.t2-prim').element
    if (!(card instanceof HTMLElement)) throw new Error('卡片不是 HTML 元素')
    pin(stage, 0, 600)
    pin(viewport, 0, 600)
    pin(wrapper.get('[data-test="node"]').element, 500, 60)
    pin(card, 570, 80)

    await wrapper.trigger('mouseenter')

    expect(card.style.getPropertyValue('translate')).toBe('0 -160px')
    wrapper.unmount()
    stage.remove()
  })

  /** 验证鼠标进入后悬停变体补丁生效到对应子图元。 */
  it('mouseenter 让 hover 变体的补丁落到对应子图元上', async () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = render({ nodeStyle })

    await wrapper.trigger('mouseenter')

    expect(primAt(wrapper, 'frame')?.opacity).toBe(0.5)
  })

  /** 验证未 hover 时那条补丁一点都不生效。 */
  it('未 hover 时那条补丁一点都不生效', () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })

    expect(primAt(render({ nodeStyle }), 'frame')?.opacity).toBe(1)
  })

  /** 验证关闭 trackHover 时指针移入不触发 hover 变体，显式传入 states 仍可预览。 */
  it('trackHover 为 false 时忽略指针 mouseenter，显式 states 仍生效', async () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = mount(Twin2dNodeBox, {
      props: { node: nodeOf(), nodeStyle, trackHover: false },
    })

    await wrapper.trigger('mouseenter')
    expect(primAt(wrapper, 'frame')?.opacity).toBe(1)

    await wrapper.setProps({ states: ['hover'] })
    expect(primAt(wrapper, 'frame')?.opacity).toBe(0.5)
  })

  /** 验证鼠标离开后悬停变体补丁撤回。 */
  it('mouseleave 之后补丁撤回', async () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = render({ nodeStyle })

    await wrapper.trigger('mouseenter')
    await wrapper.trigger('mouseleave')

    expect(primAt(wrapper, 'frame')?.opacity).toBe(1)
  })

  /** 验证悬停变体的层级属性输出至根容器 z-index。 */
  it('hover 变体的 z 抬到根的 z-index 上', async () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = render({ nodeStyle })

    await wrapper.trigger('mouseenter')

    expect(styleOfRoot(wrapper)).toContain('z-index: 30')
  })

  /** 验证未配置层级属性的变体不输出 z-index 声明。 */
  it('没配 z 的那一条不产 z-index，让层序留给 DOM 顺序', () => {
    const nodeStyle = styleOf({ variants: [hoverVariant({ rootPatch: {} })] })

    expect(styleOfRoot(render({ nodeStyle }))).not.toContain('z-index')
  })

  /** 验证悬停仅替换受补丁影响的图元引用而保持其余图元引用稳定。 */
  it('hover 只换被补丁碰到的那一枝，其余保持原引用', async () => {
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = render({ nodeStyle })
    const frameBefore = primAt(wrapper, 'frame')
    const dotBefore = primAt(wrapper, 'dot')

    await wrapper.trigger('mouseenter')

    expect(primAt(wrapper, 'dot')).toBe(dotBefore)
    expect(primAt(wrapper, 'frame')).not.toBe(frameBefore)
  })

  /** 验证悬停抬升与等比缩放在变换链中的顺序。 */
  it('抬升排在最左、等比缩放排在最右', async () => {
    const nodeStyle = styleOf({
      variants: [hoverVariant({ rootPatch: { lift: 3, scale: 1.025 } })],
    })
    const wrapper = render({ node: nodeOf({ rotate: 90 }), nodeStyle })

    await wrapper.trigger('mouseenter')

    expect(styleOfRoot(wrapper)).toContain(
      'transform: translateY(-3px) translate(40px, 20px) rotate(90deg) scale(1, 1) scale(1.025)',
    )
  })

  /** 验证内阴影配置输出 inset 前缀。 */
  it('内阴影带上 inset 前缀', async () => {
    const nodeStyle = styleOf({
      variants: [
        hoverVariant({
          rootPatch: {
            shadows: [
              {
                id: 'inner',
                x: 0,
                y: 2,
                blur: 18,
                spread: 0,
                color: 'var(--t2-accent)',
                inset: true,
              },
            ],
          },
        }),
      ],
    })
    const wrapper = render({ nodeStyle })

    await wrapper.trigger('mouseenter')

    expect(styleOfRoot(wrapper)).toContain(
      'box-shadow: inset 0px 2px 18px 0px var(--t2-accent)',
    )
  })

  /** 验证变体根补丁的强调色、边框色与阴影均正确输出至根样式。 */
  it('变体的三样根覆盖各自落到一条声明上', async () => {
    const nodeStyle = styleOf({
      variants: [
        hoverVariant({
          rootPatch: {
            accent: 'var(--state-danger)',
            borderColor: 'var(--state-danger)',
            shadows: [
              {
                id: 'glow',
                x: 0,
                y: 0,
                blur: 16,
                spread: 0,
                color: 'var(--state-danger)',
                inset: false,
              },
            ],
          },
        }),
      ],
    })
    const wrapper = render({ nodeStyle })

    await wrapper.trigger('mouseenter')

    const style = styleOfRoot(wrapper)
    expect(style).toContain(
      '--t2-accent: var(--state-danger, var(--accent-primary))',
    )
    expect(style).toContain('border-color: var(--state-danger)')
    expect(style).toContain('box-shadow: 0px 0px 16px 0px var(--state-danger)')
  })
})

/** 验证节点级补丁、追加图层与条件变体的生效顺序。 */
describe('节点级覆盖与变体的先后', () => {
  /** 验证节点级补丁无需命中变体即可生效。 */
  it('节点 patch 无条件生效，不需要任何变体命中', () => {
    const node = nodeOf({ patch: { label: { opacity: 0.25 } } })

    expect(primAt(render({ node }), 'label')?.opacity).toBe(0.25)
  })

  /** 验证节点追加图元渲染在样式图元之后。 */
  it('追加图元排在样式图元之后', () => {
    const node = nodeOf({
      layers: [txtOf({ id: 'extra', src: { kind: 'lit', text: '追加' } })],
    })

    const ids = render({ node })
      .findAllComponents(Twin2dPrimView)
      .map((child) => (child.props('prim') as Twin2dPrimNode).id)

    expect(ids).toEqual(['frame', 'label', 'dot', 'extra'])
  })

  /** 验证命中变体可覆盖节点级补丁的同名属性。 */
  it('变体盖得住节点自己的 patch', async () => {
    const node = nodeOf({ patch: { frame: { opacity: 0.25 } } })
    const nodeStyle = styleOf({ variants: [hoverVariant()] })
    const wrapper = render({ node, nodeStyle })

    await wrapper.trigger('mouseenter')

    expect(primAt(wrapper, 'frame')?.opacity).toBe(0.5)
  })

  /** 验证节点标签用于标签条件变体求值。 */
  it('节点上的自由标签喂给 tag 那一档条件', () => {
    const node = nodeOf({ tags: { subtype: 'solar' } })
    const nodeStyle = styleOf({
      variants: [
        {
          id: 'v-tag',
          when: { kind: 'tag', key: 'subtype', in: ['solar'] },
          patch: { dot: { opacity: 0.75 } },
          rootPatch: {},
        },
      ],
    })

    expect(primAt(render({ node, nodeStyle }), 'dot')?.opacity).toBe(0.75)
  })

  /** 验证槽位值用于槽位条件变体求值。 */
  it('槽读数喂给 slot 那一档条件', () => {
    const nodeStyle = styleOf({
      variants: [
        {
          id: 'v-slot',
          when: {
            kind: 'slot',
            slot: 'temp',
            op: 'gt',
            value: 40,
            value2: null,
          },
          patch: { dot: { opacity: 0.4 } },
          rootPatch: {},
        },
      ],
    })

    const hot = render({ nodeStyle, slotValues: new Map([['temp', 60]]) })
    const cold = render({ nodeStyle, slotValues: new Map([['temp', 20]]) })

    expect(primAt(hot, 'dot')?.opacity).toBe(0.4)
    expect(primAt(cold, 'dot')?.opacity).toBe(1)
  })
})

/** 验证传入图元子树的盒尺寸与局部渐变标识前缀隔离。 */
describe('图元树的上下文', () => {
  /** 验证子图元接收到的盒尺寸等于节点尺寸。 */
  it('子图元拿到的盒尺寸是节点盒', () => {
    const wrapper = render()

    expect(wrapper.get('svg').attributes('viewBox')).toBe('0 0 200 120')
  })

  /** 验证节点宽高为零时子图元回退使用样式尺寸。 */
  it('宽高为 0 的节点喂给子图元的是样式尺寸', () => {
    const wrapper = render({ node: nodeOf({ w: 0, h: 0 }) })

    expect(wrapper.get('svg').attributes('viewBox')).toBe('0 0 160 90')
  })

  /** 验证自定义实例前缀出现在局部渐变 DOM 标识中。 */
  it('实例前缀落到局部渐变的 DOM id 上', () => {
    const wrapper = render({ nodeStyle: gradientStyle(), idPrefix: 'stage7' })

    expect(wrapper.get('linearGradient').attributes('id')).toContain('stage7')
  })

  /** 验证同一节点内同名局部渐变生成互不冲突的标识。 */
  it('同一节点里两枚 vec 图元用同名渐变时 DOM id 各不相同', () => {
    const base = gradientStyle()
    const first = base.prims[0]
    if (first?.kind !== 'vec') throw new Error('夹具应是 vec 图元')
    const vec: Twin2dVecPrim = {
      ...first,
      fill: { kind: 'gradient', id: 'g1' },
    }
    const nodeStyle = styleOf({ prims: [vec, { ...vec, id: 'v2' }] })
    const wrapper = render({ nodeStyle, idPrefix: 'stage7' })

    const ids = wrapper
      .findAll('linearGradient')
      .map((el) => el.attributes('id'))
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    const fills = wrapper
      .findAll('svg.t2-vec')
      .map((el) => el.find('[fill^="url("]').attributes('fill'))
    expect(fills).toEqual(ids.map((id) => `url(#${id ?? ''})`))
  })

  /** 验证未传入前缀时同一应用中的多个节点仍获得独立渐变标识。 */
  it('不给实例前缀时同一应用里的两个节点各拿一个', () => {
    const nodeStyle = gradientStyle()
    const Pair = defineComponent({
      /** 返回两个共享同一样式的节点渲染函数。 */
      setup() {
        return () => [
          h(Twin2dNodeBox, { node: nodeOf(), nodeStyle }),
          h(Twin2dNodeBox, { node: nodeOf({ id: 'n2' }), nodeStyle }),
        ]
      },
    })

    const ids = mount(Pair)
      .findAll('linearGradient')
      .map((el) => el.attributes('id'))

    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })
})

/** 验证槽位读取函数与图标解析函数的透传及缺失回退行为。 */
describe('两个注入槽', () => {
  /** 验证槽位读取函数透传至文本图元并按槽位口径格式化。 */
  it('取数槽一路传到 txt 图元', () => {
    /** 返回固定功率读数。 */
    const read: SlotReader = () => ({
      slot: {
        precision: 1,
        format: 'auto',
        unit: 'kW',
        enumMap: {},
        placeholder: '',
      },
      value: 63.4,
      state: 'ok',
      reason: '',
    })
    const nodeStyle = styleOf({
      prims: [txtOf({ src: { kind: 'slot', slot: 'p' } })],
    })

    expect(render({ nodeStyle, readSlot: read }).text()).toBe('63.4 kW')
  })

  /** 验证传感器药丸存在独立单位片时读数不再重复拼接单位。 */
  it('预置传感器药丸有独立单位片时读数不再重复拼单位，单独 slot 文本仍带单位', () => {
    const tt = TWIN_2D_SENSOR_DEFS[0]
    const ft = TWIN_2D_SENSOR_DEFS[1]
    const slots = new Map<
      string,
      { slot: ReturnType<typeof twin2dSensorSlot>; value: number }
    >([
      [tt.slotKey, { slot: twin2dSensorSlot(tt), value: 65.2 }],
      [ft.slotKey, { slot: twin2dSensorSlot(ft), value: 12.5 }],
    ])
    /**
     * 按槽位键名读取传感器测试读数。
     * @param key 槽位键名
     */
    const read: SlotReader = (key) => {
      const hit = slots.get(key)
      return hit === undefined
        ? null
        : { slot: hit.slot, value: hit.value, state: 'ok', reason: '' }
    }
    const nodeStyle = styleOf({
      prims: [
        twin2dSensorPill(
          tt,
          TWIN_2D_SENSOR_DEFAULT_AT,
          twin2dSensorIdPrefix(tt),
        ),
        twin2dSensorPill(
          ft,
          TWIN_2D_SENSOR_DEFAULT_AT,
          twin2dSensorIdPrefix(ft),
        ),
        txtOf({ id: 'standalone-tt', src: { kind: 'slot', slot: tt.slotKey } }),
      ],
    })

    const wrapper = render({ nodeStyle, readSlot: read })
    const ttPieces = wrapper
      .get('[data-prim-id="sensor-tt-pill"]')
      .findAll('[data-prim-id]')
      .map((el) => el.text())
    const ftPieces = wrapper
      .get('[data-prim-id="sensor-ft-pill"]')
      .findAll('[data-prim-id]')
      .map((el) => el.text())

    expect(ttPieces).toEqual(['TT', '65.2', '℃'])
    expect(ftPieces).toEqual(['FT', '12.5', 'm³/h'])
    expect(wrapper.get('[data-prim-id="standalone-tt"]').text()).toBe('65.2℃')
  })

  /** 验证未提供槽位读取函数时文本图元显示默认占位符。 */
  it('未注入取数槽时 slot 档显示占位符', () => {
    const nodeStyle = styleOf({
      prims: [txtOf({ src: { kind: 'slot', slot: 'p' } })],
    })

    expect(render({ nodeStyle }).text()).toBe('—')
  })

  /** 验证 label 文本来源读取节点显示名称。 */
  it('label 档读的是节点显示名', () => {
    expect(render().text()).toBe('一号换热站')
  })

  /** 验证图标资源解析函数透传至图标图元。 */
  it('素材解析槽一路传到 ico 图元', () => {
    const nodeStyle = styleOf({
      prims: [icoOf({ src: { kind: 'asset', ref: 'asset:7f3a' } })],
    })

    const wrapper = render({ nodeStyle, resolveIcon: (ref) => `/oss/${ref}` })

    expect(wrapper.get('img').attributes('src')).toBe('/oss/asset:7f3a')
  })

  /** 验证未提供图标解析函数时不渲染图片元素。 */
  it('未注入素材解析槽时 asset 档不渲染', () => {
    const nodeStyle = styleOf({
      prims: [icoOf({ src: { kind: 'asset', ref: 'asset:7f3a' } })],
    })

    expect(render({ nodeStyle }).find('img').exists()).toBe(false)
  })
})

/** 验证 field 条件读取节点字段且不受同名标签干扰。 */
describe('field 一档的条件读到的是节点字段，不是 tags', () => {
  /**
   * 构造仅包含单个条件文本图元的测试节点样式。
   * @param when 文本图元显示条件
   */
  function labelStyle(when: Twin2dTxtPrim['when']): Twin2dNodeStyle {
    return styleOf({ prims: [txtOf({ id: 'outer', when })] })
  }

  /** 验证标签位置字段命中条件时显示而未命中时隐藏。 */
  it('labelPos 落在名单里才渲染，落在别档整枝不渲染', () => {
    const when: Twin2dTxtPrim['when'] = {
      kind: 'field',
      field: 'labelPos',
      test: 'in',
      in: ['left', 'right'],
    }

    expect(
      render({
        node: nodeOf({ labelPos: 'left' }),
        nodeStyle: labelStyle(when),
      }).text(),
    ).toBe('一号换热站')
    expect(
      render({
        node: nodeOf({ labelPos: 'bottom' }),
        nodeStyle: labelStyle(when),
      }).text(),
    ).toBe('')
  })

  /** 验证角标字段非空时显示并输出节点角标文本。 */
  it('badge 有值才渲染，且文本取的就是 node.badge', () => {
    const when: Twin2dTxtPrim['when'] = {
      kind: 'field',
      field: 'badge',
      test: 'present',
      in: [],
    }
    const nodeStyle = styleOf({
      prims: [txtOf({ id: 'badge-text', when, src: { kind: 'badge' } })],
    })

    expect(render({ node: nodeOf({ badge: 'A1' }), nodeStyle }).text()).toBe(
      'A1',
    )
    expect(render({ node: nodeOf({ badge: '' }), nodeStyle }).text()).toBe('')
  })

  /** 验证同名标签不会覆盖节点字段条件求值结果。 */
  it('同名 tag 顶不掉节点字段', () => {
    const when: Twin2dTxtPrim['when'] = {
      kind: 'field',
      field: 'labelPos',
      test: 'in',
      in: ['left'],
    }

    expect(
      render({
        node: nodeOf({ labelPos: 'bottom', tags: { labelPos: 'left' } }),
        nodeStyle: labelStyle(when),
      }).text(),
    ).toBe('')
  })
})
