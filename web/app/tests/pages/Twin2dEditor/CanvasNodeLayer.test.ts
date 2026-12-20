/** @fileoverview CanvasNodeLayer 组件的节点渲染、拖动、旋转、端口与草稿契约测试。 */
import {
  Twin2dNodeBox,
  normalizeNodeStyle,
  svgGradientDomId,
  svgPrimIdPrefix,
} from '@dt/twin2d'
import type {
  Twin2dIconResolver,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dPortAt,
  Twin2dSide,
} from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'

import CanvasNodeLayer from '@/pages/Twin2dEditor/components/CanvasNodeLayer.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import type { Twin2dSnapOptions } from '@/pages/Twin2dEditor/scripts/snapping'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'

const SIZE = { w: 40, h: 20 } // 测试节点设计尺寸

const FREE: Twin2dSnapOptions = { ...TWIN_2D_DEFAULT_SNAP, enabled: false } // 禁用吸附的测试配置

/**
 * 构造测试端口定义对象。
 * @param id 端口标识
 * @param at 端口位置参数
 * @param side 端口所在边
 */
function makePort(id: string, at: Twin2dPortAt, side: Twin2dSide): Twin2dPort {
  return {
    id,
    name: id.toUpperCase(),
    at,
    dir: 'passive',
    side,
    showName: false,
    marker: null,
  }
}

// 测试用基础节点样式
const STYLE: Twin2dNodeStyle = {
  id: 's1',
  name: '二极管',
  category: 'circuit',
  accent: 'var(--accent-primary)',
  defaultStatus: 'hidden',
  size: SIZE,
  prims: [],
  ports: [
    makePort('a', { kind: 'xy', x: 0, y: 0.5 }, 'left'),
    makePort('k', { kind: 'xy', x: 1, y: 0.5 }, 'right'),
  ],
  slots: [],
  outline: { kind: 'rect', r: 0 },
  variants: [],
}

// 测试用基础节点夹具
const BASE_NODE: Twin2dNode = {
  id: 'n1',
  styleId: 's1',
  x: 100,
  y: 50,
  w: 40,
  h: 20,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '',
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
}

/**
 * 基于基础节点夹具构造测试节点。
 * @param over 需要覆盖的节点字段
 */
function makeNode(over: Partial<Twin2dNode> = {}): Twin2dNode {
  return { ...BASE_NODE, ...over }
}

const NODE_B = makeNode({ id: 'n2', x: 300, y: 200 }) // 第二个独立测试节点

/** 节点层测试 props 参数接口。 */
interface LayerProps {
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  selectedIds: readonly string[]
  snap: Twin2dSnapOptions
  scale: number
  resolveIcon?: Twin2dIconResolver
}

/** 节点层事件与冒泡记录接口。 */
interface Seen {
  changes: (readonly Twin2dNode[])[]
  previews: (readonly Twin2dNode[] | null)[]
  picks: [string, boolean][]
  ports: [string, string][]
  bubbled: number
}

/** 节点层测试挂载句柄接口。 */
interface Harness {
  wrapper: VueWrapper
  seen: Seen
}

/**
 * 挂载节点层组件并返回事件记录句柄。
 * @param over 需要覆盖的 props 字段
 */
function mountLayer(over: Partial<LayerProps> = {}): Harness {
  const seen: Seen = {
    changes: [],
    previews: [],
    picks: [],
    ports: [],
    bubbled: 0,
  }
  const props: LayerProps = {
    nodes: [makeNode()],
    nodeStyles: [STYLE],
    selectedIds: [],
    snap: FREE,
    scale: 1,
    ...over,
  }
  const host = defineComponent({
    /** 初始化节点层宿主组件并绑定指针手势。 */
    setup() {
      const pointer = useCanvasPointer({
        toDesign: (at) => ({ x: at.clientX, y: at.clientY }),
      })
      return () =>
        h('div', [
          h(CanvasNodeLayer, {
            ...props,
            outlineAt: () => null,
            startGesture: pointer.start,
            onPick: (id: string, additive: boolean) => {
              seen.picks.push([id, additive])
            },
            onChange: (nodes: readonly Twin2dNode[]) => {
              seen.changes.push(nodes)
            },
            onPreview: (nodes: readonly Twin2dNode[] | null) => {
              seen.previews.push(nodes)
            },
            onPortGrab: (nodeId: string, portId: string) => {
              seen.ports.push([nodeId, portId])
            },
          }),
        ])
    },
  })
  const wrapper: VueWrapper = mount(host)
  wrapper
    .get('[data-test="node-layer"]')
    .element.addEventListener('pointerdown', () => {
      seen.bubbled += 1
    })
  return { wrapper, seen }
}

/**
 * 获取指定节点的 DOM 元素。
 * @param wrapper 组件挂载包装器
 * @param id 节点标识
 */
function nodeEl(wrapper: VueWrapper, id: string): Element {
  return wrapper.get(`[data-test="node"][data-id="${id}"]`).element
}

/**
 * 在目标元素上派发 pointerdown 事件。
 * @param el 目标 DOM 元素
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
 */
function down(
  el: Element,
  x: number,
  y: number,
  init: PointerEventInit = {},
): void {
  el.dispatchEvent(
    new PointerEvent('pointerdown', {
      clientX: x,
      clientY: y,
      bubbles: true,
      ...init,
    }),
  )
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
 */
function fire(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
  init: PointerEventInit = {},
): void {
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, ...init }),
  )
}

/**
 * 执行一次完整的拖动操作。
 * @param el 目标 DOM 元素
 * @param from 起点坐标元组
 * @param to 终点坐标元组
 * @param init 附加事件选项
 */
function dragBy(
  el: Element,
  from: readonly [number, number],
  to: readonly [number, number],
  init: PointerEventInit = {},
): void {
  down(el, from[0], from[1], init)
  fire('pointermove', to[0], to[1], init)
  fire('pointerup', to[0], to[1], init)
}

/** 验证节点层渲染、渐变隔离、选中态与图标解析透传。 */
describe('画节点', () => {
  /** 验证各节点均通过统一渲染组件输出并正确定位。 */
  it('每个节点画一次，复用同一个渲染件', () => {
    const { wrapper } = mountLayer({ nodes: [makeNode(), NODE_B] })

    expect(wrapper.findAll('[data-test="node"]')).toHaveLength(2)
    expect(nodeEl(wrapper, 'n1').getAttribute('style')).toContain(
      'translate(100px, 50px)',
    )
  })

  /** 验证缺少样式定义的节点不进行渲染。 */
  it('样式悬空的节点整个不画', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode(), makeNode({ id: 'n2', styleId: 'gone' })],
    })

    expect(wrapper.findAll('[data-test="node"]')).toHaveLength(1)
  })

  /** 验证节点盒与端口点位于不同容器以保持独立叠放。 */
  it('节点盒关在自己的叠放格里，引脚点不与它们同格', () => {
    const { wrapper } = mountLayer({ nodes: [makeNode()], selectedIds: ['n1'] })

    const boxes = wrapper.get('[data-test="node-boxes"]').element
    expect(boxes.contains(nodeEl(wrapper, 'n1'))).toBe(true)
    const port = wrapper.get('[data-test="node-port"]').element
    expect(boxes.contains(port)).toBe(false)
    expect(port.parentElement).toBe(boxes.parentElement)
  })

  /** 验证编辑层局部渐变标识与运行态舞台不冲突。 */
  it('局部渐变的 DOM id 与运行态舞台的那一份不撞', () => {
    const gradientStyle = normalizeNodeStyle({
      id: 's1',
      size: SIZE,
      prims: [
        {
          id: 'v1',
          kind: 'vec',
          shape: { kind: 'rect', x: 0, y: 0, w: 1, h: 1 },
          fill: { kind: 'gradient', id: 'g1' },
          gradients: [
            {
              id: 'g1',
              kind: 'linear',
              stops: [
                { id: 'a', at: 0, color: '#000' },
                { id: 'b', at: 1, color: '#fff' },
              ],
            },
          ],
        },
      ],
    })
    if (gradientStyle === null) throw new Error('夹具样式归一化失败')
    const { wrapper } = mountLayer({ nodeStyles: [gradientStyle] })

    const id = wrapper.get('linearGradient').attributes('id')
    expect(id).toBeDefined()
    expect(id).not.toBe(svgGradientDomId(svgPrimIdPrefix('n1', 'v1'), 'g1'))
  })

  /** 验证仅选中节点附加选中样式类。 */
  it('选中的节点带选中类，没选中的不带', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1'],
    })

    expect(nodeEl(wrapper, 'n1').classList.contains('t2e-node--picked')).toBe(
      true,
    )
    expect(nodeEl(wrapper, 'n2').classList.contains('t2e-node--picked')).toBe(
      false,
    )
  })

  /** 验证图标解析函数原样透传给节点渲染组件。 */
  it('把素材解析槽原样递给渲染件', () => {
    /**
     * 将图标引用映射为测试地址。
     * @param ref 图标引用标识
     */
    const resolveIcon: Twin2dIconResolver = (ref) => `/oss/${ref}`

    const { wrapper } = mountLayer({ resolveIcon })

    expect(wrapper.findComponent(Twin2dNodeBox).props('resolveIcon')).toBe(
      resolveIcon,
    )
  })

  /** 验证交互控制点尺寸变量按缩放倍率反向缩放。 */
  it('选中框与手柄按倍率反着缩，缩小时不跟着变成一个点', () => {
    const { wrapper } = mountLayer({ scale: 3 })

    expect(
      wrapper.get('[data-test="node-layer"]').attributes('style'),
    ).toContain('--t2e-dot: 3px')
  })
})

/** 验证节点层不重复挂载图标精灵宿主。 */
describe('sprite 宿主', () => {
  /** 验证节点层内不存在图标精灵宿主元素。 */
  it('一份都不在这一层', () => {
    const { wrapper } = mountLayer()

    expect(wrapper.findAll('.twin2d-icon-sprite')).toHaveLength(0)
  })
})

/** 验证单次节点手势仅提交一次变更的契约。 */
describe('一手势一步撤销', () => {
  /** 验证连续拖动仅在松手时提交一次变更。 */
  it('拖过几十帧也只在松手那一下落一次 commit', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    for (let step = 1; step <= 30; step += 1)
      fire('pointermove', 100 + step, 60)

    expect(seen.changes).toHaveLength(0)

    fire('pointerup', 130, 60)

    expect(seen.changes).toHaveLength(1)
    expect(seen.changes[0]?.[0]).toMatchObject({ x: 130, y: 50 })
  })

  /** 验证拖动期间画面同步更新但尚未提交变更。 */
  it('手势期间画面上已经是新位置，落库还一次都没有', async () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 130, 60)
    await nextTick()

    expect(nodeEl(wrapper, 'n1').getAttribute('style')).toContain(
      'translate(130px, 50px)',
    )
    expect(seen.changes).toHaveLength(0)
  })

  /** 验证拖动中途卸载时补交一次最终变更。 */
  it('拖到一半被卸载，补落一次 commit', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 140, 60)

    expect(seen.changes).toHaveLength(0)

    wrapper.unmount()

    expect(seen.changes).toHaveLength(1)
    expect(seen.changes[0]?.[0]).toMatchObject({ x: 140, y: 50 })
  })

  /** 验证手势结束后忽略后续全局指针事件。 */
  it('松手之后再来的指针事件不再改这张图', async () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60])
    fire('pointermove', 200, 60)
    fire('pointerup', 200, 60)
    await nextTick()

    expect(seen.changes).toHaveLength(1)
    expect(nodeEl(wrapper, 'n1').getAttribute('style')).toContain(
      'translate(100px, 50px)',
    )
  })

  /** 验证取消手势时恢复节点位置且不提交变更。 */
  it('被取消的手势退回去，一次 commit 都不落', async () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 140, 60)
    fire('pointercancel', 140, 60)
    await nextTick()

    expect(seen.changes).toHaveLength(0)
    expect(nodeEl(wrapper, 'n1').getAttribute('style')).toContain(
      'translate(100px, 50px)',
    )
  })

  /** 验证未越过移动阈值的操作不提交变更。 */
  it('没越过起手阈值的一下不落库', () => {
    const { wrapper, seen } = mountLayer({ snap: TWIN_2D_DEFAULT_SNAP })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [102, 60])

    expect(seen.changes).toHaveLength(0)
  })
})

/** 验证节点拖动与旋转期间的草稿上抛契约。 */
describe('草稿上抛', () => {
  /** 验证拖动每帧输出草稿且暂不提交最终变更。 */
  it('每一帧把草稿交上去，落库还一次都没有', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 130, 60)
    fire('pointermove', 140, 60)

    expect(seen.previews.map((nodes) => nodes?.[0]?.x)).toEqual([130, 140])
    expect(seen.changes).toHaveLength(0)
  })

  /** 验证手势结束时发送 null 清空上层草稿。 */
  it('收场那一下交一次 null，上层跟着回到文档态', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60])

    expect(seen.previews.at(-1)).toBeNull()
    expect(seen.changes).toHaveLength(1)
  })

  /** 验证手势取消时发送 null 且不提交变更。 */
  it('被取消的手势同样交一次 null，且一次 commit 都不落', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 140, 60)
    fire('pointercancel', 140, 60)

    expect(seen.previews.at(-1)).toBeNull()
    expect(seen.changes).toHaveLength(0)
  })

  /** 验证未发生有效移动时不抛出草稿。 */
  it('点一下没挪动，一次草稿都不交', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [102, 60])

    expect(seen.previews).toHaveLength(0)
  })

  /** 验证拖动期间端口点与旋转手柄跟随草稿移动。 */
  it('端口点与旋转手柄在拖动过程中一起跟手', async () => {
    const { wrapper } = mountLayer({ selectedIds: ['n1'] })

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 140, 60)
    await nextTick()

    expect(
      wrapper.get('[data-test="node-port"][data-id="a"]').attributes('style'),
    ).toContain('left: 140px')
    expect(
      wrapper.get('[data-test="node-rotate"]').attributes('style'),
    ).toContain('left: 160px')
  })

  /** 验证草稿仅替换被拖动节点对象并复用未变节点引用。 */
  it('没被拖的那些节点在草稿里还是文档里的同一份对象', () => {
    const nodes = [makeNode(), NODE_B]
    const { wrapper, seen } = mountLayer({ nodes })

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 140, 60)

    expect(seen.previews.at(-1)?.[1]).toBe(nodes[1])
    expect(seen.previews.at(-1)?.[0]).not.toBe(nodes[0])
  })

  /** 验证旋转过程每帧抛出草稿且不立即提交。 */
  it('旋转的每一帧也交草稿，转过的那一档立刻见得着', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    down(wrapper.get('[data-test="node-rotate"]').element, 120, 28)
    fire('pointermove', 152, 60)

    expect(seen.previews.at(-1)?.[0]).toMatchObject({ rotate: 90 })
    expect(seen.changes).toHaveLength(0)
  })
})

/** 验证节点多选拖动、轴向约束、吸附与对齐参考线。 */
describe('拖动', () => {
  /** 验证多选节点拖动时同步应用相同位移。 */
  it('多选时整批一起挪同一个差值', () => {
    const { wrapper, seen } = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1', 'n2'],
    })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 70])

    expect(seen.changes[0]).toMatchObject([
      { id: 'n1', x: 140, y: 60 },
      { id: 'n2', x: 340, y: 210 },
    ])
  })

  /** 验证按住 Shift 水平拖动时锁定纵轴。 */
  it('按住 Shift 只走位移大的那根轴', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 65], { shiftKey: true })

    expect(seen.changes[0]?.[0]).toMatchObject({ x: 140, y: 50 })
  })

  /** 验证按住 Shift 垂直拖动时锁定横轴。 */
  it('按住 Shift 竖着拖就只走竖轴', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [105, 100], { shiftKey: true })

    expect(seen.changes[0]?.[0]).toMatchObject({ x: 100, y: 90 })
  })

  /** 验证按住 Alt 键时禁用当帧吸附。 */
  it('按住 Alt 的那一帧不吸附', () => {
    const { wrapper, seen } = mountLayer({ snap: TWIN_2D_DEFAULT_SNAP })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [107, 60], { altKey: true })

    expect(seen.changes[0]?.[0]).toMatchObject({ x: 107 })
  })

  /** 验证吸附后回到原位置时不提交空变更。 */
  it('吸回原来那一格的一下不落库', () => {
    const { wrapper, seen } = mountLayer({
      nodes: [makeNode({ x: 100, y: 40 })],
      snap: TWIN_2D_DEFAULT_SNAP,
    })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [105, 60])

    expect(seen.changes).toHaveLength(0)
  })

  /** 验证垂直对齐时显示垂直对齐参考线。 */
  it('竖着对齐时画的是一条竖线', async () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode(), makeNode({ id: 'n2', x: 100, y: 300 })],
      snap: TWIN_2D_DEFAULT_SNAP,
    })

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 105, 60)
    await nextTick()

    expect(
      wrapper.get('[data-test="node-guide"]').attributes('style'),
    ).toContain('left: 100px')
  })

  /** 验证对齐同级节点边缘时显示参考线并在松手后清除。 */
  it('吸到同级节点的边线上，并把这一帧的参考线画出来', async () => {
    const { wrapper, seen } = mountLayer({
      nodes: [makeNode(), makeNode({ id: 'n2', x: 300, y: 50 })],
      snap: TWIN_2D_DEFAULT_SNAP,
    })

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointermove', 127, 63)
    await nextTick()

    const guide = wrapper.get('[data-test="node-guide"]')
    expect(guide.attributes('style')).toContain('top: 50px')

    fire('pointerup', 127, 63)
    await nextTick()

    expect(seen.changes[0]?.[0]).toMatchObject({ x: 120, y: 50 })
    expect(wrapper.findAll('[data-test="node-guide"]')).toHaveLength(0)
  })
})

/** 验证节点层对不同鼠标按键事件的拦截与冒泡规则。 */
describe('这一按归谁', () => {
  /** 验证节点接管的主键按下不向上冒泡。 */
  it('接下的那一按停在本层，不冒到画布壳上', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60)

    expect(seen.bubbled).toBe(0)
    expect(seen.picks).toEqual([['n1', false]])
  })

  /** 验证中键按下不启动拖动并继续向上冒泡。 */
  it('中键照常冒上去给画布壳平移，也不起拖动', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60], { button: 1 })

    expect(seen.bubbled).toBe(1)
    expect(seen.picks).toEqual([])
    expect(seen.changes).toHaveLength(0)
  })

  /** 验证中键在旋转手柄与端口点上均不拦截。 */
  it('中键按在手柄与端口点上一样不接', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    down(wrapper.get('[data-test="node-rotate"]').element, 120, 28, {
      button: 1,
    })
    down(wrapper.get('[data-test="node-port"][data-id="a"]').element, 100, 60, {
      button: 1,
    })

    expect(seen.ports).toEqual([])
    expect(seen.bubbled).toBe(2)
  })

  /** 验证端口点接管的主键按下阻止向上冒泡。 */
  it('端口点接下的那一按同样不冒上去', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    down(wrapper.get('[data-test="node-port"][data-id="a"]').element, 100, 60)

    expect(seen.bubbled).toBe(0)
    expect(seen.ports).toEqual([['n1', 'a']])
  })
})

/** 验证节点单选、加选与多选拖动时的选中行为。 */
describe('点选', () => {
  /** 验证点击并拖动未选中节点时先选中再移动。 */
  it('点一个没选中的节点，先选中它再开拖', () => {
    const { wrapper, seen } = mountLayer({ nodes: [makeNode(), NODE_B] })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60])

    expect(seen.picks).toEqual([['n1', false]])
    expect(seen.changes).toHaveLength(1)
  })

  /** 验证 Ctrl 点击触发加选而不启动拖动。 */
  it('Ctrl 点是加选，不起拖动', () => {
    const { wrapper, seen } = mountLayer()

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60], { ctrlKey: true })

    expect(seen.picks).toEqual([['n1', true]])
    expect(seen.changes).toHaveLength(0)
  })

  /** 验证 Meta 点击同样触发加选。 */
  it('⌘ 点同样是加选', () => {
    const { wrapper, seen } = mountLayer()

    down(nodeEl(wrapper, 'n1'), 100, 60, { metaKey: true })
    fire('pointerup', 100, 60, { metaKey: true })

    expect(seen.picks).toEqual([['n1', true]])
  })

  /** 验证单击多选中的节点未拖动时在松手收窄为单选。 */
  it('点已选中的节点没挪动，松手才收窄成单选', () => {
    const { wrapper, seen } = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1', 'n2'],
    })

    down(nodeEl(wrapper, 'n1'), 100, 60)
    fire('pointerup', 100, 60)

    expect(seen.picks).toEqual([['n1', false]])
  })

  /** 验证拖动多选中的节点时保持原有选中集合。 */
  it('点已选中的节点并拖动，整批选中不动', () => {
    const { wrapper, seen } = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1', 'n2'],
    })

    dragBy(nodeEl(wrapper, 'n1'), [100, 60], [140, 60])

    expect(seen.picks).toEqual([])
    expect(seen.changes).toHaveLength(1)
  })
})

/** 验证节点旋转手柄的显示条件与步进旋转契约。 */
describe('旋转手柄', () => {
  /** 验证仅在单选节点时显示旋转手柄。 */
  it('只在单选时给，多选不给', () => {
    const single = mountLayer({ selectedIds: ['n1'] })
    const many = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1', 'n2'],
    })

    expect(single.wrapper.findAll('[data-test="node-rotate"]')).toHaveLength(1)
    expect(many.wrapper.findAll('[data-test="node-rotate"]')).toHaveLength(0)
  })

  /** 验证拖动旋转手柄按九十度档位提交一次变更。 */
  it('拖过一个直角只进一档，落一次 commit', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    dragBy(
      wrapper.get('[data-test="node-rotate"]').element,
      [120, 28],
      [152, 60],
    )

    expect(seen.changes).toHaveLength(1)
    expect(seen.changes[0]?.[0]).toMatchObject({ rotate: 90, x: 100, y: 50 })
  })

  /** 验证旋转回到初始档位时不提交变更。 */
  it('转回原来那一档就不落库，不在撤销栈上留空步', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    dragBy(
      wrapper.get('[data-test="node-rotate"]').element,
      [120, 28],
      [120, 18],
    )

    expect(seen.changes).toHaveLength(0)
  })

  /** 验证未转动旋转手柄时不提交变更。 */
  it('按一下手柄就松开，什么都不落', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    dragBy(
      wrapper.get('[data-test="node-rotate"]').element,
      [120, 28],
      [121, 28],
    )

    expect(seen.changes).toHaveLength(0)
  })

  /** 验证样式缺失的选中节点不显示旋转手柄。 */
  it('选中的那个节点样式悬空时也不给手柄', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode({ styleId: 'gone' })],
      selectedIds: ['n1'],
    })

    expect(wrapper.findAll('[data-test="node-rotate"]')).toHaveLength(0)
  })

  /** 验证旋转手柄位置随节点旋转角度同步更新。 */
  it('手柄跟着节点的位姿转到侧面去', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode({ rotate: 90 })],
      selectedIds: ['n1'],
    })

    expect(
      wrapper.get('[data-test="node-rotate"]').attributes('style'),
    ).toContain('left: 152px')
  })
})

/** 验证选中节点的端口点渲染与拉线起手事件。 */
describe('端口点', () => {
  /** 验证仅渲染当前选中节点的端口点。 */
  it('只画选中节点的端口', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode(), NODE_B],
      selectedIds: ['n1'],
    })

    const dots = wrapper.findAll('[data-test="node-port"]')
    expect(dots).toHaveLength(2)
    expect(dots.map((dot) => dot.attributes('data-node'))).toEqual(['n1', 'n1'])
  })

  /** 验证无选中节点时不渲染端口点。 */
  it('一个都没选中时不画端口', () => {
    const { wrapper } = mountLayer()

    expect(wrapper.findAll('[data-test="node-port"]')).toHaveLength(0)
  })

  /** 验证端口点坐标与朝向随节点旋转同步更新。 */
  it('端口点落在引脚上，朝向跟着节点转', () => {
    const { wrapper } = mountLayer({
      nodes: [makeNode({ rotate: 90 })],
      selectedIds: ['n1'],
    })

    const dot = wrapper.get('[data-test="node-port"][data-id="a"]')
    expect(dot.attributes('style')).toContain('left: 120px')
    expect(dot.attributes('data-side')).toBe('top')
  })

  /** 验证从端口点拖动时触发连线拉出事件而不移动节点。 */
  it('从端口点起手交给连线层，不当成拖节点', () => {
    const { wrapper, seen } = mountLayer({ selectedIds: ['n1'] })

    dragBy(
      wrapper.get('[data-test="node-port"][data-id="a"]').element,
      [100, 60],
      [180, 60],
    )

    expect(seen.ports).toEqual([['n1', 'a']])
    expect(seen.changes).toHaveLength(0)
  })
})
