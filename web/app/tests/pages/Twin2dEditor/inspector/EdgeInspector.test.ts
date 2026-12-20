/** @fileoverview EdgeInspector 连线检查器组件单元测试，验证外观、端点端口、反转方向、拐点、标签与撤销分段契约。 */
import {
  TWIN_2D_EDGE_ROUTES,
  normalizeTwin2dConfig,
  edgeRowFieldKey,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEdge } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import EdgeInspector from '@/pages/Twin2dEditor/components/inspector/EdgeInspector.vue'

// 示例连线检查器配置夹具
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  version: 1,
  canvas: { width: 800, height: 600, grid: 20 },
  edgeStyles: [{ id: 'water', name: '改过名的水流' }],
  nodes: [
    { id: 'n1', styleId: 'circuit-resistor', x: 0, y: 0, label: '电阻' },
    { id: 'n2', styleId: 'circuit-ground', x: 200, y: 0 },
    { id: 'n3', styleId: 'circuit-capacitor', x: 400, y: 0, label: '电容' },
    { id: 'n4', styleId: 'no-such-style', x: 600, y: 0, label: '悬空样式' },
  ],
  edges: [
    {
      id: 'e0',
      styleId: 'steam',
      from: { nodeId: 'n1' },
      to: { nodeId: 'n3' },
    },
    {
      id: 'e1',
      styleId: 'water',
      from: { nodeId: 'n1', portId: '2' },
      to: { nodeId: 'n2', portId: '1' },
      route: 'bezier',
      waypoints: [
        { x: 100, y: 40 },
        { x: 140, y: 80 },
      ],
      label: '母线',
      labelAt: 0.25,
    },
  ],
})

/**
 * 按 id 取一条连线。
 * @param id 连线 id
 * @param config 从哪份配置里取
 */
function edgeOf(id: string, config: Twin2dConfig = CONFIG): Twin2dEdge {
  const edge = config.edges.find((item) => item.id === id)
  if (edge === undefined) throw new Error(`没有 ${id} 这条线`)
  return edge
}

const E1 = edgeOf('e1') // 默认测试连线 e1

/**
 * 挂载 EdgeInspector 测试实例。
 * @param edge 目标连线对象
 * @param config 所属完整配置
 */
function mountInspector(edge: Twin2dEdge, config: Twin2dConfig = CONFIG) {
  return mount(EdgeInspector, { props: { edge, config } })
}

/** EdgeInspector 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取最近一次 change 事件输出的完整配置。
 * @param wrapper 组件挂载封装
 */
function lastChange(wrapper: Wrapper): Twin2dConfig {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有一步一帧的写入')
  return events[events.length - 1]?.[0] as Twin2dConfig
}

/**
 * 读取最近一次 merge 事件输出的完整配置与合并键。
 * @param wrapper 组件挂载封装
 */
function lastMerge(wrapper: Wrapper): [Twin2dConfig, string] {
  const events = wrapper.emitted('merge')
  if (!events?.length) throw new Error('没有并成一帧的写入')
  const last = events[events.length - 1]
  return [last?.[0] as Twin2dConfig, last?.[1] as string]
}

/**
 * 从最近一次 change 输出中读取指定连线。
 * @param wrapper 组件挂载封装
 * @param id 连线标识
 */
function changedEdge(wrapper: Wrapper, id = 'e1'): Twin2dEdge {
  return edgeOf(id, lastChange(wrapper))
}

/**
 * 按 data-test 查找下拉组件。
 * @param wrapper 组件挂载封装
 * @param test 目标下拉 data-test 标识
 */
function selectBy(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/**
 * 提取指定下拉组件的所有选项值。
 * @param wrapper 组件挂载封装
 * @param test 目标下拉 data-test 标识
 */
function valuesOf(wrapper: Wrapper, test: string): readonly string[] {
  const options: readonly { value: string }[] = selectBy(wrapper, test).props(
    'options',
  )
  return options.map((option) => option.value)
}

/** 验证连线样式、走线模式与主色编辑契约。 */
describe('外观', () => {
  /** 验证样式下拉合并文档与预置样式且优先采用文档定义。 */
  it('样式下拉是文档里的并上预置库，同 id 以文档那一份为准', () => {
    const wrapper = mountInspector(E1)
    const options: readonly { value: string; label: string }[] = selectBy(
      wrapper,
      'edge-style',
    ).props('options')

    expect(options.filter((item) => item.value === 'water')).toHaveLength(1)
    expect(options[0]).toEqual({ value: 'water', label: '改过名的水流' })
  })

  /** 验证引用不存在的样式 ID 仍保留在下拉选项中。 */
  it('样式指到不存在的 id 时原样列出来，不被抹掉', () => {
    const wrapper = mountInspector({ ...E1, styleId: 'gone' })

    expect(valuesOf(wrapper, 'edge-style')).toContain('gone')
  })

  /** 验证切换连线样式触发单步改动事件。 */
  it('换样式落成一步一帧', () => {
    const wrapper = mountInspector(E1)

    selectBy(wrapper, 'edge-style').vm.$emit('update:modelValue', 'steam')

    expect(changedEdge(wrapper).styleId).toBe('steam')
  })

  /** 验证走线下拉排除冗余阶梯档并保留其余档位。 */
  it('走线除了与正交同路的阶梯一档，其余一档不少', () => {
    expect(valuesOf(mountInspector(E1), 'edge-route')).toEqual(
      TWIN_2D_EDGE_ROUTES.filter((route) => route !== 'step'),
    )
  })

  /** 验证已有阶梯走线连线在下拉中仍正确回显。 */
  it('存量的阶梯档照样显示出来，不被下拉抹成空白', () => {
    expect(
      valuesOf(mountInspector({ ...E1, route: 'step' }), 'edge-route'),
    ).toContain('step')
  })

  /** 验证切换走线模式触发单步改动事件。 */
  it('换走线档落成一步一帧', () => {
    const wrapper = mountInspector(E1)

    selectBy(wrapper, 'edge-route').vm.$emit('update:modelValue', 'straight')

    expect(changedEdge(wrapper).route).toBe('straight')
  })

  /** 验证未知走线模式不触发改动事件。 */
  it('认不出的走线档不写回', () => {
    const wrapper = mountInspector(E1)

    selectBy(wrapper, 'edge-route').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证存在拐点时走线下拉提示走线档不生效。 */
  it('有拐点时写明走线档不生效', () => {
    const withPoints = selectBy(mountInspector(E1), 'edge-route')
    const clean = selectBy(mountInspector(edgeOf('e0')), 'edge-route')

    expect(withPoints.props('hint')).toContain('不生效')
    expect(clean.props('hint')).not.toContain('不生效')
  })

  /** 验证修改主色触发带独立合并键的合并改动事件。 */
  it('主色逐键写入并成一帧，键钉在这条线的这一格上', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.find('.dt-t2-color input[type="text"]').setValue('tomato')

    const [config, key] = lastMerge(wrapper)
    expect(edgeOf('e1', config).accent).toBe('tomato')
    expect(key).toBe('edge:e1:accent')
  })
})

/** 验证连线起止节点、端口与周长参数编辑契约。 */
describe('两端', () => {
  /** 验证端口下拉包含自动选项与目标节点全部引脚。 */
  it('端口下拉带一档自动，其余是这个节点上的引脚', () => {
    const wrapper = mountInspector(E1)

    expect(valuesOf(wrapper, 'edge-port-from')).toEqual(['', '1', '2'])
    expect(valuesOf(wrapper, 'edge-port-to')).toEqual(['', '1'])
  })

  /** 验证节点缺失时端口下拉仅保留自动项。 */
  it('节点寻不到时端口只剩自动那一档', () => {
    const edge: Twin2dEdge = {
      ...E1,
      from: { nodeId: 'gone', portId: '', t: null },
    }

    expect(valuesOf(mountInspector(edge), 'edge-port-from')).toEqual([''])
  })

  /** 验证样式悬空的节点不列出引脚选项。 */
  it('样式悬空的节点上一个引脚都摆不出来', () => {
    const edge: Twin2dEdge = {
      ...E1,
      from: { nodeId: 'n4', portId: '', t: null },
    }

    expect(valuesOf(mountInspector(edge), 'edge-port-from')).toEqual([''])
  })

  /** 验证切换端点节点时清空原端口与周长参数。 */
  it('换节点时把端口与周长参数一起清掉', () => {
    const wrapper = mountInspector({
      ...E1,
      from: { nodeId: 'n1', portId: '2', t: 0.3 },
    })

    selectBy(wrapper, 'edge-node-from').vm.$emit('update:modelValue', 'n3')

    expect(changedEdge(wrapper).from).toEqual({
      nodeId: 'n3',
      portId: '',
      t: null,
    })
  })

  /** 验证切换单端端口不影响另一端配置。 */
  it('换端口只动这一端，另一端原样不动', () => {
    const wrapper = mountInspector(E1)

    selectBy(wrapper, 'edge-port-from').vm.$emit('update:modelValue', '1')

    const edge = changedEdge(wrapper)
    expect(edge.from.portId).toBe('1')
    expect(edge.to).toEqual(E1.to)
  })

  /** 验证引用不存在的端口 ID 仍原样保留在选项中。 */
  it('端口指到不存在的引脚时原样列出来', () => {
    const edge: Twin2dEdge = {
      ...E1,
      from: { nodeId: 'n1', portId: 'gone', t: null },
    }

    expect(valuesOf(mountInspector(edge), 'edge-port-from')).toContain('gone')
  })

  /** 验证切换周长钉住按钮设置默认位置或清除。 */
  it('钉上周长参数给一个看得见的落点，取消就回到不钉', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-pin-from"]').trigger('click')
    expect(changedEdge(wrapper).from.t).toBe(0.5)

    const pinned = mountInspector({
      ...E1,
      from: { nodeId: 'n1', portId: '2', t: 0.5 },
    })
    await pinned.get('[data-test="edge-pin-from"]').trigger('click')
    expect(changedEdge(pinned).from.t).toBeNull()
  })

  /** 验证未钉住周长参数时隐藏对应滑块。 */
  it('没钉周长参数时不摆那个滑块', () => {
    const wrapper = mountInspector(E1)

    expect(wrapper.find('[data-test="edge-t-from"]').exists()).toBe(false)
  })

  /** 验证拖动两端周长滑块分别使用独立合并键。 */
  it('拖周长参数并成一帧，两端各是一个键', async () => {
    const wrapper = mountInspector({
      ...E1,
      from: { nodeId: 'n1', portId: '2', t: 0.5 },
      to: { nodeId: 'n2', portId: '1', t: 0.5 },
    })

    await wrapper.get('[data-test="edge-t-from"]').setValue('0.35')
    expect(lastMerge(wrapper)[1]).toBe('edge:e1:t:from')

    await wrapper.get('[data-test="edge-t-to"]').setValue('0.8')
    const [config, key] = lastMerge(wrapper)
    expect(key).toBe('edge:e1:t:to')
    expect(edgeOf('e1', config).to.t).toBe(0.8)
  })
})

/** 验证连线方向反转操作。 */
describe('反转方向', () => {
  /** 验证反转操作互换端点、反序拐点并同步翻转标签位置。 */
  it('两端互换、拐点整体反序、标签跟着换到另一头', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-reverse"]').trigger('click')

    const edge = changedEdge(wrapper)
    expect(edge.from).toEqual(E1.to)
    expect(edge.to).toEqual(E1.from)
    expect(edge.waypoints).toEqual([
      { x: 140, y: 80 },
      { x: 100, y: 40 },
    ])
    expect(edge.labelAt).toBeCloseTo(0.75)
  })
})

/** 验证连线拐点的空态、新增、删除与坐标编辑。 */
describe('拐点', () => {
  /** 验证无拐点时显示空态说明并隐藏坐标框。 */
  it('一个拐点都没有时说明这条线按走线档走', () => {
    const wrapper = mountInspector(edgeOf('e0'))

    expect(wrapper.find('[data-test="edge-waypoints-empty"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="edge-wp-x-0"]').exists()).toBe(false)
  })

  /** 验证新增首个拐点位于画布中心。 */
  it('第一个拐点落在画布中心', async () => {
    const wrapper = mountInspector(edgeOf('e0'))

    await wrapper.get('[data-test="edge-wp-add"]').trigger('click')

    expect(changedEdge(wrapper, 'e0').waypoints).toEqual([{ x: 400, y: 300 }])
  })

  /** 验证后续拐点按网格偏移追加至末点外侧。 */
  it('再加一个落在末一个外一格，并且吸在网格上', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-wp-add"]').trigger('click')

    expect(changedEdge(wrapper).waypoints).toEqual([
      { x: 100, y: 40 },
      { x: 140, y: 80 },
      { x: 160, y: 100 },
    ])
  })

  /** 验证删除指定拐点后保留其余拐点顺序。 */
  it('删中间一个，其余保持原序', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-wp-remove-0"]').trigger('click')

    expect(changedEdge(wrapper).waypoints).toEqual([{ x: 140, y: 80 }])
  })

  /** 验证修改拐点坐标触发带独立键的合并改动事件。 */
  it('改一格坐标并成一帧，每一格各是一个键', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-wp-x-1"]').setValue('220')
    expect(lastMerge(wrapper)[1]).toBe('edge:e1:wp:1:x')

    await wrapper.get('[data-test="edge-wp-y-0"]').setValue('60')
    const [config, key] = lastMerge(wrapper)
    expect(key).toBe('edge:e1:wp:0:y')
    expect(edgeOf('e1', config).waypoints).toEqual([
      { x: 100, y: 60 },
      { x: 140, y: 80 },
    ])
  })

  /** 验证清空拐点坐标输入框时回写零值。 */
  it('坐标清空当 0，不留一个解析不出的空位', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-wp-x-0"]').setValue('')

    expect(lastMerge(wrapper)[0].edges[1]?.waypoints[0]).toEqual({
      x: 0,
      y: 40,
    })
  })
})

/** 验证连线标签、位置滑块与数据绑定提示。 */
describe('标签', () => {
  /** 验证输入标签文本触发合并改动事件。 */
  it('字面量逐键写入并成一帧', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-label"]').setValue('L1')

    const [config, key] = lastMerge(wrapper)
    expect(edgeOf('e1', config).label).toBe('L1')
    expect(key).toBe('edge:e1:label')
  })

  /** 验证调整标签沿线位置触发合并改动事件。 */
  it('沿线位置拖动并成一帧', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-label-at"]').setValue('0.8')

    const [config, key] = lastMerge(wrapper)
    expect(edgeOf('e1', config).labelAt).toBe(0.8)
    expect(key).toBe('edge:e1:labelAt')
  })

  /** 验证数据行提示按文档顺序展示三个子槽键名。 */
  it('数据行提示按文档序给出三个子槽的 fieldKey', () => {
    const text = mountInspector(E1)
      .get('[data-test="edge-binding-hint"]')
      .text()

    expect(text).toContain(edgeRowFieldKey(1, 'active'))
    expect(text).toContain(edgeRowFieldKey(1, 'direction'))
    expect(text).toContain(edgeRowFieldKey(1, 'value'))
  })

  /** 验证连线不在配置中时隐藏数据行提示。 */
  it('这条线不在配置里时不摆数据行提示', () => {
    const wrapper = mountInspector({ ...E1, id: 'ghost' })

    expect(wrapper.find('[data-test="edge-binding-hint"]').exists()).toBe(false)
  })
})

/** 验证失焦时触发撤销合并断段事件。 */
describe('撤销分段', () => {
  /** 验证任意输入失焦触发 endMerge 事件。 */
  it('任何一格失焦都断掉这一段连续输入', async () => {
    const wrapper = mountInspector(E1)

    await wrapper.get('[data-test="edge-label"]').trigger('focusout')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })
})

/** 验证起止两端均独立提供端口定位帮助说明。 */
it('两端独立提供端口定位说明，交代周长优先与自动回退', async () => {
  const wrapper = mountInspector(E1)
  const ends = wrapper
    .findAll('[role="group"]')
    .filter((group) => group.find('button[aria-label="端口说明"]').exists())
  expect(ends).toHaveLength(2)
  for (const end of ends) {
    const help = end.get('[aria-label="端口说明"]')
    await help.trigger('click')
    const explanation =
      document.querySelector('.dt-help-tip__text')?.textContent
    expect(explanation).toContain('固定在指定的轮廓位置')
    expect(explanation).toContain('端口不存在')
    await help.trigger('click')
  }
  wrapper.unmount()
})

/** 验证点击可视化编辑样式按钮抛出当前连线样式标识。 */
it('点击「可视化编辑此连线样式」按当前连线 styleId 抛出 editEdgeStyle', async () => {
  const wrapper = mountInspector(E1)

  await wrapper.get('[data-test="edge-edit-style"]').trigger('click')
  expect(wrapper.emitted('editEdgeStyle')).toEqual([['water']])
})
