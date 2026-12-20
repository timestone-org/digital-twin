/**
 * @fileoverview 图元树组件契约测试，覆盖层级展示、选中联动、增删复制排序、拖拽校验与剪贴板事件转发。
 */
import { TWIN_2D_MAX_PRIM_DEPTH, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle, Twin2dPrim } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'

import PrimTree from '@/pages/Twin2dEditor/components/inspector/PrimTree.vue'
import { TWIN_2D_PRIM_MOVE_BLOCK_LABELS } from '@/pages/Twin2dEditor/scripts/primOps'

// 三层图元树夹具
const PRIMS: readonly Record<string, unknown>[] = [
  {
    id: 'a',
    kind: 'box',
    children: [
      { id: 'a1', kind: 'txt' },
      { id: 'a2', kind: 'box', children: [] },
    ],
  },
  { id: 'b', kind: 'vec' },
]

/**
 * 一串嵌 `levels` 层的盒；`levels` 为 1 时就是一枚没有子树的盒。
 * @param levels 层数
 */
function tower(levels: number): Record<string, unknown> {
  const children = levels > 1 ? [tower(levels - 1)] : []
  return { id: `t${levels}`, kind: 'box', children }
}

/**
 * 从一份配置里取那份样式。
 * @param config 整份配置
 */
function styleOf(config: Twin2dConfig): Twin2dNodeStyle {
  const found = config.styles.find((style) => style.id === 'sty')
  if (found === undefined) throw new Error('样式不见了')
  return found
}

/**
 * 挂载图元树组件。
 * @param prims 图元树数据
 * @param selected 当前选中图元标识
 */
function mountTree(
  prims: readonly Record<string, unknown>[] = PRIMS,
  selected = '',
) {
  const config = normalizeTwin2dConfig({ styles: [{ id: 'sty', prims }] })
  return mount(PrimTree, {
    props: { config, nodeStyle: styleOf(config), selected },
  })
}

/** 图元树挂载包装类型。 */
type Wrapper = ReturnType<typeof mountTree>

/**
 * 获取最后一次提交配置中的目标样式图元树。
 * @param wrapper 挂好的树
 */
function lastPrims(wrapper: Wrapper): readonly Twin2dPrim[] {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有抛出改动')
  return styleOf(events[events.length - 1]?.[0] as Twin2dConfig).prims
}

/**
 * 获取全部 pick 事件抛出的图元标识列表。
 * @param wrapper 挂好的树
 */
function picks(wrapper: Wrapper): string[] {
  return (wrapper.emitted('pick') ?? []).map((frame) => frame[0] as string)
}

/**
 * 构造带 dataTransfer 替身的拖拽事件。
 * @param kind 事件名称
 */
function dragEvent(kind: string): Event {
  const event = new Event(kind, { bubbles: true, cancelable: true })
  const transfer = { setData: () => undefined, effectAllowed: '' }
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  return event
}

/**
 * 执行拖拽并在允许放置时派发 drop 事件。
 * @param wrapper 挂好的树
 * @param from 被拖动的图元标识
 * @param to 目标落点的 data-test
 */
async function dragTo(
  wrapper: Wrapper,
  from: string,
  to: string,
): Promise<boolean> {
  const row = wrapper.get(`[data-test="prim-row-${from}"]`).element
  row.dispatchEvent(dragEvent('dragstart'))
  const over = dragEvent('dragover')
  const target = wrapper.get(`[data-test="${to}"]`).element
  target.dispatchEvent(over)
  if (over.defaultPrevented) target.dispatchEvent(dragEvent('drop'))
  await nextTick()
  return over.defaultPrevented
}

/**
 * 读取界面上的拖拽阻止提示文本。
 * @param wrapper 挂好的树
 */
function blockedText(wrapper: Wrapper): string {
  const notice = wrapper.find('[data-test="prim-block"]')
  return notice.exists() ? notice.text() : ''
}

/** 验证图元树的展示信息、层级结构与选中交互。 */
describe('树上摆什么', () => {
  /** 验证每行展示图元类型与标识。 */
  it('每一行都摆出 kind 与 id', () => {
    const row = mountTree().get('[data-test="prim-pick-a1"]')

    expect(row.text()).toContain('文本')
    expect(row.text()).toContain('a1')
  })

  /** 验证嵌套子图元随父盒渲染。 */
  it('子树跟着父盒一起摆出来', () => {
    const wrapper = mountTree()

    expect(wrapper.find('[data-test="prim-row-a2"]').exists()).toBe(true)
  })

  /** 验证空图元树渲染空态提示。 */
  it('一枚图元都没有时给一行空态', () => {
    expect(mountTree([]).find('[data-test="prim-empty"]').exists()).toBe(true)
  })

  /** 验证空盒内部保留拖拽放置落点。 */
  it('空盒里也留着一道落点，装得下拖进来的东西', () => {
    const wrapper = mountTree()

    expect(wrapper.find('[data-test="prim-gap-end:a2"]').exists()).toBe(true)
  })

  /** 验证当前选中行正确标记按下态。 */
  it('选中的那一行有可辨的标记', () => {
    const wrapper = mountTree(PRIMS, 'b')

    expect(
      wrapper.get('[data-test="prim-pick-b"]').attributes('aria-pressed'),
    ).toBe('true')
    expect(
      wrapper.get('[data-test="prim-pick-a"]').attributes('aria-pressed'),
    ).toBe('false')
  })

  /** 验证点击行抛出对应图元标识。 */
  it('点一行就把这一枚抛出去，画布照它高亮', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-pick-a2"]').trigger('click')

    expect(picks(wrapper)).toEqual(['a2'])
  })
})

/** 验证图元行上的复制、上移、下移、删除与显隐操作。 */
describe('行上那几枚键', () => {
  /** 验证复制操作连同子树创建新副本并选中副本。 */
  it('复制连子树一起，副本另发号且选中转到副本上', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-copy-a"]').trigger('click')
    const prims = lastPrims(wrapper)
    const copy = prims[1]

    expect(prims).toHaveLength(3)
    expect(copy?.id).not.toBe('a')
    expect(copy?.kind === 'box' && copy.children).toHaveLength(2)
    expect(picks(wrapper)).toEqual([copy?.id])
  })

  /** 验证上移操作将图元在文档序中前移一位。 */
  it('「在树上上移」把它在文档序里往前挪一格', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-up-b"]').trigger('click')

    expect(lastPrims(wrapper).map((prim) => prim.id)).toEqual(['b', 'a'])
  })

  /** 验证下移操作将图元在文档序中后移一位。 */
  it('「在树上下移」把它在文档序里往后挪一格', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-down-a"]').trigger('click')

    expect(lastPrims(wrapper).map((prim) => prim.id)).toEqual(['b', 'a'])
  })

  /** 验证首项继续上移不提交变更。 */
  it('已经在头一位还要上移时一帧都不记', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-up-a"]').trigger('click')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证删除图元同时移除其子树。 */
  it('删一枚连它的子树一起没', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-remove-a"]').trigger('click')

    expect(lastPrims(wrapper).map((prim) => prim.id)).toEqual(['b'])
  })

  /** 验证删除包含当前选中项的子树时清空选中状态。 */
  it('删掉的子树里有选中的那一枚时，选中跟着摘掉', async () => {
    const wrapper = mountTree(PRIMS, 'a1')

    await wrapper.get('[data-test="prim-remove-a"]').trigger('click')

    expect(picks(wrapper)).toEqual([''])
  })

  /** 验证删除无关图元时保留当前选中状态。 */
  it('删的是别处那一枚时不动选中', async () => {
    const wrapper = mountTree(PRIMS, 'a1')

    await wrapper.get('[data-test="prim-remove-b"]').trigger('click')

    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  /** 验证显隐按钮切换图元隐藏状态并输出新配置。 */
  it('一键眼睛按钮直接切换图元 hidden 状态并产出新配置', async () => {
    const wrapper = mountTree([
      { id: 'lbl', kind: 'txt', src: { kind: 'lit', text: '供水温度' } },
    ])

    expect(wrapper.get('[data-test="prim-summary-lbl"]').text()).toContain(
      '供水温度',
    )

    await wrapper.get('[data-test="prim-vis-lbl"]').trigger('click')

    expect(lastPrims(wrapper)[0]?.hidden).toBe(true)
  })
})

/** 验证新增图元的插入目标与深度上限禁用逻辑。 */
describe('新增', () => {
  /** 验证未选中任何图元时新增至根层末尾并选中。 */
  it('一枚都没选时落到根层末尾，选中转到新的那一枚上', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-add-txt"]').trigger('click')
    const prims = lastPrims(wrapper)

    expect(prims).toHaveLength(3)
    expect(prims[2]?.kind).toBe('txt')
    expect(picks(wrapper)).toEqual([prims[2]?.id])
  })

  /** 验证选中盒图元时新增至该盒内部。 */
  it('选中的是盒时落进那个盒里', async () => {
    const wrapper = mountTree(PRIMS, 'a')

    await wrapper.get('[data-test="prim-add-vec"]').trigger('click')
    const root = lastPrims(wrapper)[0]

    expect(
      root?.kind === 'box' && root.children.map((one) => one.kind),
    ).toEqual(['txt', 'box', 'vec'])
  })

  /** 验证插入位置提示显示目标容器标识。 */
  it('落点那一句把新的一枚落在哪说出来', () => {
    const wrapper = mountTree(PRIMS, 'a')

    expect(wrapper.get('[data-test="prim-add-at"]').text()).toContain('a')
  })

  /** 验证达到嵌套深度上限时禁用新增按钮并显示原因。 */
  it('落点已经满到上限时四枚键一起禁用，并说清为什么', () => {
    const wrapper = mountTree([tower(TWIN_2D_MAX_PRIM_DEPTH)], 't1')

    expect(
      wrapper.get('[data-test="prim-add-box"]').attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.get('[data-test="prim-add-at"]').text()).toBe(
      TWIN_2D_PRIM_MOVE_BLOCK_LABELS.depth,
    )
  })
})

/** 验证拖拽排序、移入盒内以及非法目标拦截行为。 */
describe('拖着搬家', () => {
  /** 验证拖拽至目标缝隙完成重排。 */
  it('拖到另一道缝上就搬过去了', async () => {
    const wrapper = mountTree()

    const took = await dragTo(wrapper, 'b', 'prim-gap-row:a')

    expect(took).toBe(true)
    expect(lastPrims(wrapper).map((prim) => prim.id)).toEqual(['b', 'a'])
  })

  /** 验证拖拽至盒图元行将其作为末尾子节点插入。 */
  it('拖到一行盒上就是当它的最后一个子', async () => {
    const wrapper = mountTree()

    await dragTo(wrapper, 'b', 'prim-row-a')
    const root = lastPrims(wrapper)[0]

    expect(root?.kind === 'box' && root.children.map((one) => one.id)).toEqual([
      'a1',
      'a2',
      'b',
    ])
  })

  /** 验证放回原位置不触发变更事件。 */
  it('拖起来又放回原处时一帧都不记', async () => {
    const wrapper = mountTree()

    const took = await dragTo(wrapper, 'b', 'prim-gap-row:b')

    expect(took).toBe(true)
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证拦截拖入自身子树并展示原因提示。 */
  it('拖进自己的子树里被拦住，并说清为什么', async () => {
    const wrapper = mountTree()

    const took = await dragTo(wrapper, 'a', 'prim-row-a2')

    expect(took).toBe(false)
    expect(blockedText(wrapper)).toBe(TWIN_2D_PRIM_MOVE_BLOCK_LABELS.cycle)
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证拦截超出深度上限的拖拽并展示原因提示。 */
  it('拖到再深一层就要被截断时拦住，并把上限说出来', async () => {
    const wrapper = mountTree([
      tower(TWIN_2D_MAX_PRIM_DEPTH),
      { id: 'solo', kind: 'txt' },
    ])

    const took = await dragTo(wrapper, 'solo', 'prim-gap-end:t1')

    expect(took).toBe(false)
    expect(blockedText(wrapper)).toBe(TWIN_2D_PRIM_MOVE_BLOCK_LABELS.depth)
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证拖离非法目标后清除阻止提示。 */
  it('拦住的那句话在拖走之后自己收回去', async () => {
    const wrapper = mountTree()
    await dragTo(wrapper, 'a', 'prim-row-a2')

    wrapper
      .get('[data-test="prim-row-a2"]')
      .element.dispatchEvent(dragEvent('dragleave'))
    await nextTick()

    expect(blockedText(wrapper)).toBe('')
  })

  /** 验证忽略非组件内部发起的拖拽悬停。 */
  it('没起手就悬上来的（别处拖进来的东西）一概不接', async () => {
    const wrapper = mountTree()
    const over = dragEvent('dragover')

    wrapper.get('[data-test="prim-gap-row:a"]').element.dispatchEvent(over)
    await nextTick()

    expect(over.defaultPrevented).toBe(false)
    expect(blockedText(wrapper)).toBe('')
  })

  /** 验证缺少 dataTransfer 对象时拖拽仍可正常工作。 */
  it('拿不到 dataTransfer 时照样拖得动，不炸', async () => {
    const wrapper = mountTree()
    const row = wrapper.get('[data-test="prim-row-b"]').element
    const bare = new Event('dragstart', { bubbles: true, cancelable: true })

    expect(() => row.dispatchEvent(bare)).not.toThrow()

    const over = dragEvent('dragover')
    const gap = wrapper.get('[data-test="prim-gap-row:a"]').element
    gap.dispatchEvent(over)
    if (over.defaultPrevented) gap.dispatchEvent(dragEvent('drop'))
    await nextTick()

    expect(lastPrims(wrapper).map((prim) => prim.id)).toEqual(['b', 'a'])
  })

  /** 验证放置完成后清空拖拽态。 */
  it('松手之后拖拽状态归零，下一次悬上来不会凭空搬东西', async () => {
    const wrapper = mountTree()
    await dragTo(wrapper, 'b', 'prim-gap-row:a')
    const over = dragEvent('dragover')

    wrapper.get('[data-test="prim-gap-row:a"]').element.dispatchEvent(over)
    await nextTick()

    expect(over.defaultPrevented).toBe(false)
  })
})

/** 验证剪贴板复制与粘贴按钮的事件转发及禁用态。 */
describe('剪贴板那一对', () => {
  /** 验证复制按钮仅抛出 copy 事件不修改配置。 */
  it('复制只上抛，一份配置都不自己改', async () => {
    const wrapper = mountTree(PRIMS, 'a')

    await wrapper.get('[data-test="prim-clip-copy"]').trigger('click')

    expect(wrapper.emitted('copy')).toHaveLength(1)
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证粘贴按钮仅抛出 paste 事件不修改配置。 */
  it('粘贴也只上抛', async () => {
    const wrapper = mountTree()

    await wrapper.get('[data-test="prim-clip-paste"]').trigger('click')

    expect(wrapper.emitted('paste')).toHaveLength(1)
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证未选中图元时禁用复制按钮。 */
  it('一枚都没选时复制那一枚按不下去', () => {
    const wrapper = mountTree()

    expect(
      wrapper.get('[data-test="prim-clip-copy"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证粘贴按钮始终保持可点击状态。 */
  it('粘贴那一枚一直按得下去：剪贴板里有没有东西本层不知道', () => {
    const wrapper = mountTree()

    expect(
      wrapper.get('[data-test="prim-clip-paste"]').attributes('disabled'),
    ).toBeUndefined()
  })
})
