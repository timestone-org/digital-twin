/** @fileoverview CanvasConnectPreview 组件的连线预览与提交契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dEndpoint } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, shallowRef } from 'vue'

import CanvasConnectPreview from '@/pages/Twin2dEditor/components/CanvasConnectPreview.vue'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type { Twin2dClientPoint } from '@/pages/Twin2dEditor/scripts/viewportOps'

// 含右侧引脚的测试节点样式
const NODE_STYLE = {
  id: 'ns',
  name: '方块',
  size: { w: 100, h: 60 },
  ports: [{ id: 'r', at: { kind: 'perim', t: 0.375 }, side: 'right' }],
}

// 含两个节点的基础测试文档
const DOC: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 400, grid: 20 },
  styles: [NODE_STYLE],
  nodes: [
    { id: 'a', styleId: 'ns', x: 0, y: 0, w: 100, h: 60 },
    { id: 'c', styleId: 'ns', x: 0, y: 200, w: 100, h: 60 },
  ],
})

/** 拉线起手参数接口。 */
interface Source {
  nodeId: string
  portId: string
  event: PointerEvent
}

/**
 * 将客户端坐标直接作为设计坐标返回。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/** 挂载预览组件的测试上下文。 */
interface Stand {
  wrapper: ReturnType<typeof mount>
  connects: [Twin2dEndpoint, Twin2dEndpoint][]
  counts: { done: number }
  start: (source: Source) => Promise<void>
  hide: () => Promise<void>
}

/**
 * 挂载连线预览组件并返回测试上下文。
 * @param toDesign 指针坐标到设计坐标的换算函数
 */
function mountPreview(
  toDesign: (at: Twin2dClientPoint) => Pt | null = identity,
): Stand {
  const shown = shallowRef(true)
  const source = shallowRef<Source | null>(null)
  const connects: [Twin2dEndpoint, Twin2dEndpoint][] = []
  const counts = { done: 0 }
  const stand: Omit<Stand, 'wrapper'> = {
    connects,
    counts,
    start: async (next) => {
      source.value = next
      await nextTick()
    },
    hide: async () => {
      shown.value = false
      await nextTick()
    },
  }
  const host = defineComponent({
    /** 初始化预览宿主组件并绑定指针手势。 */
    setup() {
      const pointer = useCanvasPointer({ toDesign })
      return () =>
        shown.value
          ? h(CanvasConnectPreview, {
              canvas: DOC.canvas,
              source: source.value,
              nodes: DOC.nodes,
              nodeStyles: DOC.styles,
              scale: 1,
              startGesture: pointer.start,
              cancelGesture: pointer.cancel,
              onConnect: (from: Twin2dEndpoint, to: Twin2dEndpoint) =>
                connects.push([from, to]),
              onDone: () => {
                counts.done += 1
                source.value = null
              },
            })
          : h('div')
    },
  })
  return { ...stand, wrapper: mount(host) }
}

/**
 * 构造 pointerdown 测试事件。
 * @param at 按下的坐标位置
 */
function down(at: Pt): PointerEvent {
  return new PointerEvent('pointerdown', { clientX: at.x, clientY: at.y })
}

/**
 * 在 window 上派发指针事件。
 * @param type 事件类型名称
 * @param at 事件坐标位置
 */
function fire(type: string, at: Pt): void {
  window.dispatchEvent(new PointerEvent(type, { clientX: at.x, clientY: at.y }))
}

/**
 * 从节点 a 的引脚发起拉线操作。
 * @param stand 预览组件测试上下文
 */
async function pull(stand: Stand): Promise<void> {
  await stand.start({
    nodeId: 'a',
    portId: 'r',
    event: down({ x: 100, y: 30 }),
  })
}

/**
 * 读取预览虚线元素的属性集合。
 * @param stand 预览组件测试上下文
 */
function lineOf(stand: Stand): Record<string, string> {
  return stand.wrapper.get('[data-test="connect-line"]').attributes()
}

/** 验证预览虚线的显示与跟随行为。 */
describe('预览虚线', () => {
  /** 验证预览虚线从起手引脚出发并随指针移动。 */
  it('从起手那个引脚画起，跟着指针走', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 300, y: 300 })
    await nextTick()

    expect(lineOf(stand)).toMatchObject({
      x1: '100',
      y1: '30',
      x2: '300',
      y2: '300',
    })
  })

  /** 验证吸附到目标引脚时线头对齐并显示落点圆点。 */
  it('吸到目标引脚时线头贴上去，并出一个落点圆点', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 96, y: 232 })
    await nextTick()

    expect(lineOf(stand)).toMatchObject({ x2: '100', y2: '230' })
    expect(stand.wrapper.find('[data-test="connect-dot"]').exists()).toBe(true)
  })

  /** 验证悬停于空白处时不显示落点圆点。 */
  it('落在空白处时只有虚线，没有落点圆点', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 600, y: 300 })
    await nextTick()

    expect(stand.wrapper.find('[data-test="connect-dot"]').exists()).toBe(false)
  })

  /** 验证未开始拉线时不渲染预览层。 */
  it('没在拉线时整层不画', () => {
    const stand = mountPreview()

    expect(stand.wrapper.find('[data-test="connect-preview"]').exists()).toBe(
      false,
    )
  })

  /** 验证预览期间不触发连线提交或结束回调。 */
  it('预览期间一条连线都不抛出去', async () => {
    const stand = mountPreview()
    await pull(stand)
    for (let step = 1; step <= 20; step += 1) {
      fire('pointermove', { x: 100 + step * 5, y: 30 + step * 5 })
    }

    expect(stand.connects).toEqual([])
    expect(stand.counts.done).toBe(0)
  })
})

/** 验证松手与取消手势时的连线提交契约。 */
describe('松手', () => {
  /** 验证松手在目标节点上时抛出两端连线信息。 */
  it('落到别的节点上才抛一条新连线的两端', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 96, y: 232 })
    fire('pointerup', { x: 96, y: 232 })

    expect(stand.connects).toEqual([
      [
        { nodeId: 'a', portId: 'r', t: null },
        { nodeId: 'c', portId: 'r', t: null },
      ],
    ])
    expect(stand.counts.done).toBe(1)
  })

  /** 验证松手在空白处时丢弃连线并结束预览。 */
  it('落在空白处整个丢弃，只收场不连线', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 600, y: 300 })
    fire('pointerup', { x: 600, y: 300 })
    await nextTick()

    expect(stand.connects).toEqual([])
    expect(stand.counts.done).toBe(1)
    expect(stand.wrapper.find('[data-test="connect-preview"]').exists()).toBe(
      false,
    )
  })

  /** 验证松手回起手节点时丢弃自环连线。 */
  it('落回起手那个节点也丢弃：自环两端会解析到同一处', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 50, y: 30 })
    fire('pointerup', { x: 50, y: 30 })

    expect(stand.connects).toEqual([])
    expect(stand.counts.done).toBe(1)
  })

  /** 验证指针被取消时丢弃本次连线并收场。 */
  it('被系统抢走指针时整个丢弃', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 96, y: 232 })
    fire('pointercancel', { x: 96, y: 232 })

    expect(stand.connects).toEqual([])
    expect(stand.counts.done).toBe(1)
  })
})

/** 验证拉线起手校验、重复触发防护与卸载收场行为。 */
describe('起手与收场', () => {
  /** 验证起手引脚不存在时立即收场且不渲染预览。 */
  it('引脚寻不到时当场收场，一条虚线都不画', async () => {
    const stand = mountPreview()
    await stand.start({
      nodeId: 'a',
      portId: 'nope',
      event: down({ x: 100, y: 30 }),
    })

    expect(stand.counts.done).toBe(1)
    expect(stand.wrapper.find('[data-test="connect-preview"]').exists()).toBe(
      false,
    )
  })

  /** 验证起手节点不存在时立即收场且不渲染预览。 */
  it('起手那个节点已经没了时当场收场', async () => {
    const stand = mountPreview()
    await stand.start({
      nodeId: 'gone',
      portId: 'r',
      event: down({ x: 100, y: 30 }),
    })

    expect(stand.counts.done).toBe(1)
    expect(stand.wrapper.find('[data-test="connect-preview"]').exists()).toBe(
      false,
    )
  })

  /** 验证坐标换算不可用时放弃起手并收场。 */
  it('舞台还没挂上时手势起不来，这一手当没发生过', async () => {
    const stand = mountPreview(() => null)
    await pull(stand)

    expect(stand.counts.done).toBe(1)
    expect(stand.wrapper.find('[data-test="connect-preview"]').exists()).toBe(
      false,
    )
  })

  /** 验证空闲状态卸载时不抛出任何事件。 */
  it('没在拉线时卸载不发任何事件', async () => {
    const stand = mountPreview()
    await stand.hide()

    expect(stand.connects).toEqual([])
    expect(stand.counts.done).toBe(0)
  })

  /** 验证同一 pointerdown 事件不会重复启动手势。 */
  it('同一下 pointerdown 只起一次手势', async () => {
    const stand = mountPreview()
    const event = down({ x: 100, y: 30 })
    await stand.start({ nodeId: 'a', portId: 'r', event })
    await stand.start({ nodeId: 'a', portId: 'r', event })
    fire('pointermove', { x: 96, y: 232 })
    fire('pointerup', { x: 96, y: 232 })

    expect(stand.connects).toHaveLength(1)
    expect(stand.counts.done).toBe(1)
  })

  /** 验证拉线中途卸载时按当前落点完成提交。 */
  it('拉到一半被卸载时按落定收，够得着目标就连上', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 96, y: 232 })
    await stand.hide()

    expect(stand.connects).toHaveLength(1)
    expect(stand.counts.done).toBe(1)
  })

  /** 验证卸载后不再响应后续全局指针事件。 */
  it('卸载之后 window 上再动指针一声不响', async () => {
    const stand = mountPreview()
    await pull(stand)
    fire('pointermove', { x: 96, y: 232 })
    await stand.hide()
    fire('pointermove', { x: 300, y: 300 })
    fire('pointerup', { x: 300, y: 300 })

    expect(stand.connects).toHaveLength(1)
    expect(stand.counts.done).toBe(1)
  })
})
