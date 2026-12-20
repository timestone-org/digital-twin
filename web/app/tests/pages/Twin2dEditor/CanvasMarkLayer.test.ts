/** @fileoverview CanvasMarkLayer 组件的标注分层、拖动、缩放与端点交互契约测试。 */
import {
  Twin2dMarkShape,
  Twin2dStage,
  normalizeCanvas,
  normalizeMark,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Pt, Twin2dMark } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, shallowRef } from 'vue'

import CanvasMarkLayer from '@/pages/Twin2dEditor/components/CanvasMarkLayer.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import type {
  Twin2dGuideLine,
  Twin2dSnapBox,
} from '@/pages/Twin2dEditor/scripts/snapping'
import { useCanvasPointer } from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type {
  Twin2dCanvasPointer,
  Twin2dGestureSpec,
} from '@/pages/Twin2dEditor/scripts/useCanvasPointer'
import type { Twin2dClientPoint } from '@/pages/Twin2dEditor/scripts/viewportOps'

const CANVAS = normalizeCanvas({ width: 800, height: 600 }) // 测试用画布配置

/**
 * 创建并校验归一化后的标注测试对象。
 * @param raw 原始标注配置对象
 */
function markOf(raw: Record<string, unknown>): Twin2dMark {
  const mark = normalizeMark(raw)
  if (mark === null) throw new Error('标注造不出来')
  return mark
}

/** 生成包含上下两层标注的测试夹具列表。 */
function fixtureMarks(): readonly Twin2dMark[] {
  return [
    markOf({ id: 'a', kind: 'rect', x: 100, y: 100, w: 200, h: 100 }),
    markOf({ id: 'b', kind: 'rect', x: 400, y: 100, w: 100, h: 100 }),
    markOf({
      id: 'c',
      kind: 'line',
      x: 100,
      y: 400,
      x2: 300,
      y2: 400,
      zOrder: 'above',
    }),
  ]
}

/** 记录标注层上抛事件的对象接口。 */
interface Recorder {
  changes: (readonly Twin2dMark[])[]
  picks: { id: string; additive: boolean }[]
  guides: (readonly Twin2dGuideLine[])[]
}

/** 指针手势总线测试句柄接口。 */
interface Bus {
  wrapper: ReturnType<typeof mount>
  start: (spec: Twin2dGestureSpec) => boolean
}

let rec: Recorder
let bus: Bus

/**
 * 将客户端坐标直接作为设计坐标返回。
 * @param at 客户端指针坐标
 */
function identity(at: Twin2dClientPoint): Pt {
  return { x: at.clientX, y: at.clientY }
}

/** 挂载共用指针手势总线宿主并返回句柄。 */
function mountBus(): Bus {
  const holder = shallowRef<Twin2dCanvasPointer | null>(null)
  const host = defineComponent({
    /** 初始化指针手势总线实例。 */
    setup() {
      holder.value = useCanvasPointer({ toDesign: identity })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  const pointer = holder.value
  if (pointer === null) throw new Error('指针总线没装上')
  return { wrapper, start: pointer.start }
}

beforeEach(() => {
  rec = { changes: [], picks: [], guides: [] }
  bus = mountBus()
})

/**
 * 挂载标注层组件并接入事件记录器。
 * @param patch 需要覆盖的组件 props
 */
function mountLayer(patch: Record<string, unknown> = {}) {
  return mount(CanvasMarkLayer, {
    props: {
      canvas: CANVAS,
      marks: fixtureMarks(),
      layer: 'below',
      selectedIds: [],
      snap: { ...TWIN_2D_DEFAULT_SNAP },
      scale: 1,
      startGesture: bus.start,
      editable: true,
      onChange: (next: readonly Twin2dMark[]) => {
        rec.changes.push(next)
      },
      onPick: (id: string, additive: boolean) => {
        rec.picks.push({ id, additive })
      },
      onGuides: (lines: readonly Twin2dGuideLine[]) => {
        rec.guides.push(lines)
      },
      ...patch,
    },
  })
}

/**
 * 构造 pointerdown 测试事件。
 * @param x 横坐标
 * @param y 纵坐标
 * @param init 附加事件选项
 */
function down(x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent('pointerdown', { clientX: x, clientY: y, ...init })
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
 * 在指定标注的命中面上派发 pointerdown 事件。
 * @param wrapper 组件挂载包装器
 * @param id 标注标识
 * @param at 指针事件对象
 */
function grab(
  wrapper: ReturnType<typeof mountLayer>,
  id: string,
  at: PointerEvent,
): void {
  wrapper
    .find(`[data-test="mark-hit"][data-id="${id}"]`)
    .element.dispatchEvent(at)
}

/**
 * 从最近一次变更记录中获取指定标注。
 * @param id 标注标识
 */
function lastMark(id: string): Twin2dMark {
  const next = rec.changes.at(-1)
  const mark = next?.find((item) => item.id === id)
  if (mark === undefined) throw new Error('没有上抛这一条')
  return mark
}

/** 验证标注按 zOrder 分层渲染及只读状态契约。 */
describe('按 zOrder 分两层', () => {
  /** 验证单层仅渲染归属自身层级的标注。 */
  it('一层只画自己那一档', () => {
    const below = mountLayer()
    const above = mountLayer({ layer: 'above' })

    /**
     * 提取挂载标注层内所有标注标识。
     * @param wrapper 组件挂载包装器
     */
    const idsOf = (wrapper: ReturnType<typeof mountLayer>) =>
      wrapper.findAll('[data-test="mark"]').map((m) => m.attributes('data-id'))

    expect(idsOf(below)).toEqual(['a', 'b'])
    expect(idsOf(above)).toEqual(['c'])
    below.unmount()
    above.unmount()
  })

  /** 验证编辑层划分结果与运行态舞台一致。 */
  it('两层分出来的与运行态舞台那两层逐条相同', () => {
    const config = normalizeTwin2dConfig({
      canvas: { width: 800, height: 600 },
      marks: fixtureMarks(),
    })
    const stage = mount(Twin2dStage, {
      props: {
        canvas: config.canvas,
        nodes: config.nodes,
        edges: config.edges,
        marks: config.marks,
        nodeStyles: [],
        edgeStyles: [],
        containerSize: { w: 800, h: 600 },
      },
    })
    const root: Element = stage.element
    /**
     * 提取运行态舞台指定图层下的标注标识。
     * @param layer 目标图层名称
     */
    const stageIds = (layer: string) =>
      [
        ...root.querySelectorAll(`[data-layer="${layer}"] [data-test="mark"]`),
      ].map((el) => el.getAttribute('data-id'))
    /**
     * 提取编辑层组件内的标注标识。
     * @param wrapper 组件挂载包装器
     */
    const editorIds = (wrapper: ReturnType<typeof mountLayer>) =>
      wrapper.findAll('[data-test="mark"]').map((m) => m.attributes('data-id'))
    const below = mountLayer()
    const above = mountLayer({ layer: 'above' })

    expect(editorIds(below)).toEqual(stageIds('marks-below'))
    expect(editorIds(above)).toEqual(stageIds('marks-above'))
    below.unmount()
    above.unmount()
    stage.unmount()
  })

  /** 验证标注复用运行态形状渲染组件。 */
  it('形状件与运行态是同一个组件，编辑器不另留一份', () => {
    const wrapper = mountLayer()
    const shape = wrapper.getComponent(Twin2dMarkShape)

    expect(shape.props('mark')).toMatchObject({ id: 'a' })
    wrapper.unmount()
  })

  /** 验证只读模式下隐藏命中面与交互把手。 */
  it('只读时不出命中面也不出把手', () => {
    const wrapper = mountLayer({ editable: false, selectedIds: ['a'] })

    expect(wrapper.findAll('[data-test="mark-hit"]')).toHaveLength(0)
    expect(wrapper.find('[data-test="mark-handles"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证一次完整手势仅提交一次变更的契约。 */
describe('一手势一步撤销', () => {
  /** 验证连续拖动多帧仅在松手时上抛一次变更。 */
  it('拖过几十帧也只在松手那一下上抛一次', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    for (let step = 1; step <= 50; step += 1) {
      fire('pointermove', 150 + step, 150 + step)
    }

    expect(rec.changes).toHaveLength(0)

    fire('pointerup', 200, 200)

    expect(rec.changes).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证点击未拖动仅触发选中而不提交变更。 */
  it('点一下不拖不上抛任何改动', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointerup', 150, 150)

    expect(rec.changes).toHaveLength(0)
    expect(rec.picks).toEqual([{ id: 'a', additive: false }])
    wrapper.unmount()
  })

  /** 验证指针取消时放弃本次拖动变更。 */
  it('系统抢走指针时整段作废', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170)
    fire('pointercancel', 180, 170)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证拖动中途宿主卸载时补交一次最终变更。 */
  it('拖到一半画布宿主走了也补上那一次', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170)
    bus.wrapper.unmount()

    expect(rec.changes).toHaveLength(1)
    expect(lastMark('a')).toMatchObject({ x: 140, y: 120 })
    wrapper.unmount()
  })

  /** 验证宿主卸载后忽略后续全局指针事件。 */
  it('宿主走了之后 window 上再动指针一声不响', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    bus.wrapper.unmount()
    fire('pointermove', 400, 400)
    fire('pointerup', 400, 400)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证标注拖动、吸附、多选与辅助线联动契约。 */
describe('拖动', () => {
  /** 验证松手后按网格吸附并提交完整标注列表。 */
  it('松手落在网格上，整份标注一起交出去', async () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170)
    await nextTick()

    expect(wrapper.find('[data-id="a"]').exists()).toBe(true)

    fire('pointerup', 180, 170)

    expect(rec.changes[0]).toHaveLength(3)
    expect(lastMark('a')).toMatchObject({ x: 140, y: 120 })
    expect(lastMark('b')).toMatchObject({ x: 400, y: 100 })
    wrapper.unmount()
  })

  /** 验证关闭吸附后保留原始位移坐标。 */
  it('关掉吸附之后一个像素都不吸', () => {
    const wrapper = mountLayer({
      snap: { ...TWIN_2D_DEFAULT_SNAP, enabled: false },
    })

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 183, 167)
    fire('pointerup', 183, 167)

    expect(lastMark('a')).toMatchObject({ x: 133, y: 117 })
    wrapper.unmount()
  })

  /** 验证按住 Alt 键时禁用当帧吸附。 */
  it('按住 Alt 这一帧一点都不吸', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170, { altKey: true })
    fire('pointerup', 180, 170, { altKey: true })

    expect(lastMark('a')).toMatchObject({ x: 130, y: 120 })
    wrapper.unmount()
  })

  /** 验证多选拖动时全部选中标注同步平移。 */
  it('多选时整批同走一个偏移，不各吸各的', () => {
    const wrapper = mountLayer({ selectedIds: ['a', 'b'] })

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170)
    fire('pointerup', 180, 170)

    expect(lastMark('a')).toMatchObject({ x: 140, y: 120 })
    expect(lastMark('b')).toMatchObject({ x: 440, y: 120 })
    wrapper.unmount()
  })

  /** 验证拖动辅助线时两个端点同步位移。 */
  it('辅助线整条走，两个端点一起挪', () => {
    const wrapper = mountLayer({ layer: 'above' })

    grab(wrapper, 'c', down(200, 400))
    fire('pointermove', 240, 460)
    fire('pointerup', 240, 460)

    expect(lastMark('c')).toMatchObject({ x: 140, y: 460, x2: 340, y2: 460 })
    wrapper.unmount()
  })

  /** 验证吸附外部目标时输出参考线并在松手后清空。 */
  it('吸住层外的盒时交出参考线，松手即收', () => {
    const peers: readonly Twin2dSnapBox[] = [{ x: 500, y: 300, w: 100, h: 100 }]
    const wrapper = mountLayer({ peers })

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 548, 150)

    expect(rec.guides.at(-1)).toEqual([
      { axis: 'x', at: 500 },
      { axis: 'y', at: 100 },
    ])

    fire('pointerup', 548, 150)

    expect(rec.guides.at(-1)).toEqual([])
    expect(lastMark('a')).toMatchObject({ x: 500 })
    wrapper.unmount()
  })
})

/** 验证标注点选、加选与把手显示规则。 */
describe('选中', () => {
  /** 验证按下未选中标注时触发单选事件。 */
  it('抓住没选中的那一条时交代一次选中', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'b', down(450, 150))
    fire('pointerup', 450, 150)

    expect(rec.picks).toEqual([{ id: 'b', additive: false }])
    wrapper.unmount()
  })

  /** 验证按下已选中标注时不重复触发单选。 */
  it('抓住已经选中的那一条时不再交代，整批才拖得走', () => {
    const wrapper = mountLayer({ selectedIds: ['a', 'b'] })

    grab(wrapper, 'a', down(150, 150))
    fire('pointerup', 150, 150)

    expect(rec.picks).toEqual([])
    wrapper.unmount()
  })

  /** 验证按住 Ctrl 点击仅切换选中状态而不启动拖动。 */
  it('按住 Ctrl 点只切换去留，不起拖动', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    grab(wrapper, 'a', down(150, 150, { ctrlKey: true }))
    fire('pointermove', 180, 170)
    fire('pointerup', 180, 170)

    expect(rec.picks).toEqual([{ id: 'a', additive: true }])
    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证 Meta 键与 Ctrl 键具有相同的加选语义。 */
  it('⌘ 与 Ctrl 同档', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150, { metaKey: true }))
    fire('pointerup', 150, 150)

    expect(rec.picks).toEqual([{ id: 'a', additive: true }])
    wrapper.unmount()
  })

  /** 验证仅在对应层级单选时渲染标注把手。 */
  it('把手只在单选时出，且只出在它自己那一层', () => {
    const single = mountLayer({ selectedIds: ['a'] })
    const many = mountLayer({ selectedIds: ['a', 'b'] })
    const other = mountLayer({ selectedIds: ['c'] })

    expect(single.find('[data-test="mark-handles"]').exists()).toBe(true)
    expect(many.find('[data-test="mark-handles"]').exists()).toBe(false)
    expect(other.find('[data-test="mark-handles"]').exists()).toBe(false)
    single.unmount()
    many.unmount()
    other.unmount()
  })
})

/** 验证矩形标注八向缩放交互契约。 */
describe('八向缩放', () => {
  /** 验证拖动右下角仅改变宽高。 */
  it('拖右下角只动宽高，左上角钉住', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper.find('[data-dir="1,1"]').element.dispatchEvent(down(300, 200))
    fire('pointermove', 337, 212)
    fire('pointerup', 337, 212)

    expect(lastMark('a')).toMatchObject({ x: 100, y: 100, w: 240, h: 120 })
    wrapper.unmount()
  })

  /** 验证拖动左上角同时更新原点与尺寸且固定右下角。 */
  it('拖左上角同时挪起点与尺寸，右下角钉住', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper.find('[data-dir="-1,-1"]').element.dispatchEvent(down(100, 100))
    fire('pointermove', 67, 92)
    fire('pointerup', 67, 92)

    expect(lastMark('a')).toMatchObject({ x: 60, y: 100, w: 240, h: 100 })
    wrapper.unmount()
  })

  /** 验证拖动边手柄仅调整单轴尺寸。 */
  it('拖边上那一枚只动一条轴', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper.find('[data-dir="1,0"]').element.dispatchEvent(down(300, 150))
    fire('pointermove', 341, 260)
    fire('pointerup', 341, 260)

    expect(lastMark('a')).toMatchObject({ x: 100, y: 100, w: 240, h: 100 })
    wrapper.unmount()
  })

  /** 验证关闭吸附后缩放按原始偏移计算。 */
  it('关掉吸附时缩放也一个像素都不吸', () => {
    const wrapper = mountLayer({
      selectedIds: ['a'],
      snap: { ...TWIN_2D_DEFAULT_SNAP, enabled: false },
    })

    wrapper.find('[data-dir="1,1"]').element.dispatchEvent(down(300, 200))
    fire('pointermove', 307, 203)
    fire('pointerup', 307, 203)

    expect(lastMark('a')).toMatchObject({ w: 207, h: 103 })
    wrapper.unmount()
  })

  /** 验证缩放至极小时受最小尺寸限制。 */
  it('缩到反过去时被最小边长挡住，不翻面', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper.find('[data-dir="1,1"]').element.dispatchEvent(down(300, 200))
    fire('pointermove', -700, -700)
    fire('pointerup', -700, -700)

    expect(lastMark('a')).toMatchObject({ x: 100, y: 100, w: 8, h: 8 })
    wrapper.unmount()
  })
})

/** 验证辅助线端点拖动契约。 */
describe('端点', () => {
  /** 验证拖动终点仅修改终点坐标。 */
  it('拖终点只改那一端，起点不动', () => {
    const wrapper = mountLayer({ layer: 'above', selectedIds: ['c'] })
    const second = wrapper.findAll('[data-test="mark-endpoint"]')[1]

    second?.element.dispatchEvent(down(300, 400))
    fire('pointermove', 317, 404)
    fire('pointerup', 317, 404)

    expect(lastMark('c')).toMatchObject({ x: 100, y: 400, x2: 320, y2: 400 })
    wrapper.unmount()
  })

  /** 验证端点位置对齐当前落点而不累计抓取偏移。 */
  it('端点跟着落点走，抓偏了也不会一路累计', () => {
    const wrapper = mountLayer({ layer: 'above', selectedIds: ['c'] })
    const first = wrapper.findAll('[data-test="mark-endpoint"]')[0]

    first?.element.dispatchEvent(down(104, 398))
    fire('pointermove', 141, 359)
    fire('pointerup', 141, 359)

    expect(lastMark('c')).toMatchObject({ x: 140, y: 360 })
    wrapper.unmount()
  })
})

/** 验证未超过起手阈值的轻微移动不触发修改。 */
describe('没越过起手阈值', () => {
  /** 验证轻微抖动的点击不上抛标注改动。 */
  it('点一下标注、手抖了一像素，不上抛改动', () => {
    const wrapper = mountLayer({
      marks: [markOf({ id: 'a', kind: 'rect', x: 103, y: 107, w: 50, h: 50 })],
    })

    grab(wrapper, 'a', down(120, 120))
    fire('pointermove', 121, 121)
    fire('pointerup', 121, 121)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证缩放把手的轻微点击不改变标注尺寸。 */
  it('点一下缩放把手不改尺寸', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper.find('[data-dir="1,1"]').element.dispatchEvent(down(300, 200))
    fire('pointermove', 302, 201)
    fire('pointerup', 302, 201)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证端点把手的轻微点击不改变端点位置。 */
  it('点一下端点把手不挪端点', () => {
    const wrapper = mountLayer({ layer: 'above', selectedIds: ['c'] })
    const second = wrapper.findAll('[data-test="mark-endpoint"]')[1]

    second?.element.dispatchEvent(down(301, 401))
    fire('pointermove', 303, 402)
    fire('pointerup', 303, 402)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证手势中途外部标注数据替换后的安全放弃行为。 */
describe('手势中途文档换了一份', () => {
  /** 验证文档引用更新后松手不再提交旧草稿。 */
  it('松手时不再交按旧文档算出来的草稿', async () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150))
    fire('pointermove', 180, 170)
    await wrapper.setProps({ marks: [...fixtureMarks()] })
    fire('pointerup', 180, 170)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证标注层仅响应主键交互。 */
describe('只认主键', () => {
  /** 验证右键点击标注不选中也不启动拖动。 */
  it('右键按在标注上既不选中也不起拖动', () => {
    const wrapper = mountLayer()

    grab(wrapper, 'a', down(150, 150, { button: 2 }))
    fire('pointermove', 190, 190, { button: 2 })
    fire('pointerup', 190, 190, { button: 2 })

    expect(rec.picks).toEqual([])
    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证右键点击缩放把手不触发尺寸修改。 */
  it('右键按在缩放把手上不改尺寸', () => {
    const wrapper = mountLayer({ selectedIds: ['a'] })

    wrapper
      .find('[data-dir="1,1"]')
      .element.dispatchEvent(down(300, 200, { button: 2 }))
    fire('pointermove', 340, 240)
    fire('pointerup', 340, 240)

    expect(rec.changes).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证松手提交采用 pointerup 事件所在帧的位置。 */
it('落库的是松手那一帧的位置，不是倒数第二帧', () => {
  const wrapper = mountLayer({
    snap: { ...TWIN_2D_DEFAULT_SNAP, enabled: false },
  })

  grab(wrapper, 'a', down(150, 150))
  fire('pointermove', 180, 170)
  fire('pointerup', 220, 200)

  expect(lastMark('a')).toMatchObject({ x: 170, y: 150 })
  wrapper.unmount()
})
