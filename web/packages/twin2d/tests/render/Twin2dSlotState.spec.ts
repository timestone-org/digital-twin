/**
 * @fileoverview 校验逐槽取数四档状态在画布上的文本与视觉样式区分、按节点与槽键隔离、非槽位文本隔离及标题提示优先级。
 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { normalizeTwin2dConfig } from '../../src/normalize'
import Twin2dStage from '../../src/render/Twin2dStage.vue'
import type { Twin2dFitMode } from '../../src/kinds'
import type { Twin2dSlotRead, Twin2dSlotState } from '../../src/paintText'

enableAutoUnmount(afterEach)

const MUTED = 'color: var(--text-disabled)' // 未配与等待状态字色
const DANGER = 'color: var(--state-danger)' // 错误状态字色
const FADED = 'opacity: 0.45' // 等待状态透明度
const BREATHE = 't2-anim-breathe' // 等待状态呼吸动画类名

const BOX = { w: 800, h: 400 } // 测试用显式容器尺寸

// 测试用舞台视图配置
const VIEW = {
  fitMode: 'contain' as Twin2dFitMode,
  fitPadding: 4,
  animateFlow: false,
  flowSpeed: 1,
}

// 仅包含单个读数文本图元的测试样式
const PROBE_STYLE = {
  id: 'probe',
  name: '探针',
  size: { w: 120, h: 60 },
  slots: [{ key: 'temp', label: '温度', unit: '°C', precision: 1 }],
  prims: [{ id: 'reading', kind: 'txt', src: { kind: 'slot', slot: 'temp' } }],
}

// 测试用槽位格式口径
const SLOT_FORMAT = {
  precision: 1,
  format: 'auto' as const,
  unit: '°C',
  enumMap: {},
  placeholder: '--',
}

/**
 * 构造指定状态的槽位读取结果。
 * @param state 槽位取数状态
 * @param patch 可选覆盖字段
 */
function readOf(
  state: Twin2dSlotState,
  patch: Partial<Twin2dSlotRead> = {},
): Twin2dSlotRead {
  return { slot: SLOT_FORMAT, value: null, state, reason: '', ...patch }
}

const OK = readOf('ok', { value: 36.5 }) // 正常读数夹具
const UNBOUND = readOf('unbound') // 未绑定读数夹具
const PENDING = readOf('pending') // 等待首帧读数夹具
const ERROR = readOf('error', { reason: '通道断了' }) // 取数错误夹具

/** 测试场景节点与样式覆盖项。 */
interface Scene {
  styles?: readonly unknown[]
  nodes?: readonly unknown[]
}

/**
 * 挂载带指定槽位读取函数的舞台组件。
 * @param read 槽位读取回调
 * @param scene 可选场景配置覆盖
 */
function render(
  read: (nodeId: string, key: string) => Twin2dSlotRead | null,
  scene: Scene = {},
) {
  const doc = normalizeTwin2dConfig({
    canvas: { width: 400, height: 200 },
    styles: scene.styles ?? [PROBE_STYLE],
    nodes: scene.nodes ?? [{ id: 'n1', styleId: 'probe', x: 20, y: 20 }],
  })
  return mount(Twin2dStage, {
    props: {
      canvas: doc.canvas,
      nodes: doc.nodes,
      edges: doc.edges,
      marks: doc.marks,
      nodeStyles: doc.styles,
      edgeStyles: doc.edgeStyles,
      view: VIEW,
      live: { readSlot: read },
      containerSize: BOX,
    },
  })
}

/** 舞台组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 读取读数图元的内联样式字符串。
 * @param wrapper 舞台挂载包装器
 */
function cellStyle(wrapper: Wrapper): string {
  return wrapper.get('.t2-prim').attributes('style') ?? ''
}

/**
 * 读取读数图元的类名列表。
 * @param wrapper 舞台挂载包装器
 */
function cellClasses(wrapper: Wrapper): readonly string[] {
  return wrapper.get('.t2-prim').classes()
}

/**
 * 按给定读数挂载舞台并提取文本、样式与类名。
 * @param read 槽位读取结果
 */
function cellOf(read: Twin2dSlotRead) {
  const wrapper = render(() => read)
  return {
    text: wrapper.get('.t2-prim').text(),
    style: cellStyle(wrapper),
    classes: cellClasses(wrapper),
  }
}

/** 验证四种槽位取数状态各自输出对应的文本、颜色、动画与提示。 */
describe('逐槽取数四档各自出色', () => {
  /** 验证正常状态输出格式化读数且不附加异常样式。 */
  it('有值那一档画读数与单位，档位一条样式都不改', () => {
    const cell = cellOf(OK)

    expect(cell.text).toBe('36.5°C')
    expect(cell.style).not.toContain(MUTED)
    expect(cell.style).not.toContain(DANGER)
    expect(cell.classes).not.toContain(BREATHE)
  })

  /** 验证未绑定状态输出占位符与禁用字色。 */
  it('未配来源那一档出槽位自己的占位符，压成三级正文', () => {
    const cell = cellOf(UNBOUND)

    expect(cell.text).toBe('--')
    expect(cell.style).toContain(MUTED)
  })

  /** 验证等待首帧状态输出占位符、半透明与呼吸动画类。 */
  it('等首帧那一档在占位符之外还加透明度与一次呼吸', () => {
    const cell = cellOf(PENDING)

    expect(cell.text).toBe('--')
    expect(cell.style).toContain(MUTED)
    expect(cell.style).toContain(FADED)
    expect(cell.classes).toContain(BREATHE)
  })

  /** 验证等待首帧状态同时注入呼吸动画时长变量。 */
  it('呼吸那一档连时长一起给，不让 animation 整条报废', () => {
    expect(cellOf(PENDING).style).toContain('--t2-anim-dur: 1600ms')
  })

  /** 验证错误状态输出危险色并将错误原因挂在 title 属性。 */
  it('取不到那一档变色，并把原因挂在这一格自己的 title 上', () => {
    const wrapper = render(() => ERROR)
    const cell = wrapper.get('.t2-prim')

    expect(cell.text()).toBe('--')
    expect(cell.attributes('style')).toContain(DANGER)
    expect(cell.attributes('title')).toBe('通道断了')
  })

  /** 验证错误原因为空时不挂载 title 属性。 */
  it('说不出原因时不挂 title', () => {
    const wrapper = render(() => readOf('error'))

    expect(wrapper.get('.t2-prim').attributes('title')).toBeUndefined()
  })

  /** 验证非正常状态一律显示占位符而不保留旧值。 */
  it('非有值三档一律不把读数留在墙上', () => {
    const stale = { value: 36.5 }
    const texts = [
      cellOf(readOf('unbound', stale)).text,
      cellOf(readOf('pending', stale)).text,
      cellOf(readOf('error', stale)).text,
    ]

    expect(texts).toEqual(['--', '--', '--'])
  })
})

/** 验证等待首帧与未绑定状态在视觉样式上彼此可区分。 */
describe('等首帧与未配来源只靠观感分得开', () => {
  /** 验证等待首帧与未绑定状态显示相同的占位文本。 */
  it('两档的字一模一样', () => {
    expect(cellOf(PENDING).text).toBe(cellOf(UNBOUND).text)
  })

  /** 验证仅等待首帧状态包含透明与呼吸动画样式。 */
  it('两档的样式不一样：透明度与呼吸只有等首帧有', () => {
    const pending = cellOf(PENDING)
    const unbound = cellOf(UNBOUND)

    expect(pending.style).not.toBe(unbound.style)
    expect(unbound.style).not.toContain(FADED)
    expect(unbound.classes).not.toContain(BREATHE)
  })

  /** 验证错误状态与未绑定、等待状态使用不同字色。 */
  it('取不到那一档与它们俩也不是同一个颜色', () => {
    expect(cellOf(ERROR).style).not.toContain(MUTED)
  })
})

/** 验证槽位状态按节点标识与槽键独立映射。 */
describe('档位按节点 id 与槽键各查各的', () => {
  const TWO_NODES = [
    { id: 'a', styleId: 'probe', x: 20, y: 20 },
    { id: 'b', styleId: 'probe', x: 200, y: 20 },
  ]

  /** 验证不同节点之间的错误状态互不影响。 */
  it('只有坏掉的那个节点变色，隔壁那一格照旧', () => {
    const wrapper = render((nodeId) => (nodeId === 'b' ? ERROR : OK), {
      nodes: TWO_NODES,
    })
    const cells = wrapper.findAll('.t2-prim')

    expect(cells[0]?.attributes('style')).not.toContain(DANGER)
    expect(cells[1]?.attributes('style')).toContain(DANGER)
  })

  /** 验证同一节点下不同槽位独立应用状态样式。 */
  it('同一个节点上两个槽位各出各的档', () => {
    const style = {
      ...PROBE_STYLE,
      slots: [
        { key: 'temp', label: '温度', unit: '°C', precision: 1 },
        { key: 'flow', label: '流量', unit: 't/h', placeholder: '未接' },
      ],
      prims: [
        { id: 'a', kind: 'txt', src: { kind: 'slot', slot: 'temp' } },
        { id: 'b', kind: 'txt', src: { kind: 'slot', slot: 'flow' } },
      ],
    }

    const wrapper = render((_nodeId, key) => (key === 'flow' ? ERROR : OK), {
      styles: [style],
    })
    const cells = wrapper.findAll('.t2-prim')

    expect(cells[0]?.attributes('style')).not.toContain(DANGER)
    expect(cells[1]?.attributes('style')).toContain(DANGER)
  })
})

/** 验证非槽位来源文本不受取数状态影响。 */
describe('不是槽位来源的文字一概不吃档位', () => {
  const LABEL_STYLE = {
    ...PROBE_STYLE,
    prims: [{ id: 'name', kind: 'txt', src: { kind: 'label' } }],
  }

  /** 验证节点显示名称不应用错误状态色与原因提示。 */
  it('显示名那一档不出档位色', () => {
    const wrapper = render(() => ERROR, {
      styles: [LABEL_STYLE],
      nodes: [{ id: 'n1', styleId: 'probe', label: '一号站' }],
    })
    const cell = wrapper.get('.t2-prim')

    expect(cell.text()).toBe('一号站')
    expect(cell.attributes('style')).not.toContain(DANGER)
    expect(cell.attributes('title')).toBeUndefined()
  })
})

/** 验证异常原因提示优先于省略文本标题提示。 */
describe('档位的 title 与省略提示抢同一个属性', () => {
  const ELLIPSIS_STYLE = {
    ...PROBE_STYLE,
    prims: [
      {
        id: 'reading',
        kind: 'txt',
        src: { kind: 'slot', slot: 'temp' },
        titleAttr: true,
      },
    ],
  }

  /** 验证取数错误时 title 显示错误原因。 */
  it('取不到时 title 是原因，不是被省略的那段字', () => {
    const wrapper = render(() => ERROR, { styles: [ELLIPSIS_STYLE] })

    expect(wrapper.get('.t2-prim').attributes('title')).toBe('通道断了')
  })

  /** 验证正常取数时 title 显示完整格式化读数。 */
  it('有值时 title 照旧是完整读数', () => {
    const wrapper = render(() => OK, { styles: [ELLIPSIS_STYLE] })

    expect(wrapper.get('.t2-prim').attributes('title')).toBe('36.5°C')
  })
})

/** 验证无取数结果返回时不输出任何状态样式色。 */
describe('没有注入取数通道时一格都不上色', () => {
  /** 验证读取回调返回空值时不附加禁用或危险字色。 */
  it('未注入 readSlot 时那一格不出任何档位色', () => {
    const wrapper = render(() => null)
    const cell = wrapper.get('.t2-prim')

    expect(cell.text()).toBe('—')
    expect(cell.attributes('style')).not.toContain(MUTED)
    expect(cell.attributes('style')).not.toContain(DANGER)
  })
})
