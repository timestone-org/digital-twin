/**
 * @fileoverview 节点检查器契约测试，覆盖身份与样式、显示名与位姿、朝向状态及子列表事件分派。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_LABEL_POSITIONS,
  TWIN_2D_NODE_ROTATIONS,
  TWIN_2D_STATUSES,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNode } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodeInspector from '@/pages/Twin2dEditor/components/inspector/NodeInspector.vue'

// 包含预置样式覆盖节点与悬空样式节点的配置夹具
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  version: 1,
  canvas: { width: 800, height: 600, grid: 20 },
  styles: [
    {
      id: 'circuit-resistor',
      name: '改过名的电阻',
      category: '',
      ports: [
        { id: '1', name: '进' },
        { id: '2', name: '出' },
      ],
      prims: [{ id: 'body', kind: 'vec', shape: { kind: 'rect' } }],
    },
  ],
  nodes: [
    {
      id: 'n1',
      styleId: 'circuit-resistor',
      x: 40,
      y: 60,
      label: '电阻',
      tags: { subtype: 'solar' },
    },
    { id: 'n2', styleId: 'no-such-style', x: 200, y: 0 },
  ],
})

/**
 * 按 id 取一个节点。
 * @param id 节点 id
 * @param config 从哪份配置里取
 */
function nodeOf(id: string, config: Twin2dConfig = CONFIG): Twin2dNode {
  const node = config.nodes.find((item) => item.id === id)
  if (node === undefined) throw new Error(`没有 ${id} 这个节点`)
  return node
}

const N1 = nodeOf('n1') // 默认测试节点夹具

/**
 * 挂载节点检查器组件。
 * @param node 当前编辑的节点
 * @param config 整份配置
 */
function mountInspector(node: Twin2dNode, config: Twin2dConfig = CONFIG) {
  return mount(NodeInspector, { props: { node, config } })
}

/** 检查器挂载包装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 获取最后一次 change 事件提交的整份配置。
 * @param wrapper 挂好的检查器
 */
function lastChange(wrapper: Wrapper): Twin2dConfig {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有一步一帧的写入')
  return events[events.length - 1]?.[0] as Twin2dConfig
}

/**
 * 获取最后一次 merge 事件提交的配置与合并键。
 * @param wrapper 挂好的检查器
 */
function lastMerge(wrapper: Wrapper): [Twin2dConfig, string] {
  const events = wrapper.emitted('merge')
  if (!events?.length) throw new Error('没有并成一帧的写入')
  const last = events[events.length - 1]
  return [last?.[0] as Twin2dConfig, last?.[1] as string]
}

/**
 * 获取最后一次单步变更后的指定节点。
 * @param wrapper 挂好的检查器
 * @param id 目标节点标识
 */
function changedNode(wrapper: Wrapper, id = 'n1'): Twin2dNode {
  return nodeOf(id, lastChange(wrapper))
}

/**
 * 按 data-test 查找下拉控件实例。
 * @param wrapper 挂好的检查器
 * @param test 目标下拉的 data-test
 */
function selectBy(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/**
 * 获取指定下拉控件的全部选项。
 * @param wrapper 挂好的检查器
 * @param test 目标下拉的 data-test
 */
function optionsOf(
  wrapper: Wrapper,
  test: string,
): readonly { value: string; label: string; disabled?: boolean }[] {
  return selectBy(wrapper, test).props('options')
}

/** 验证节点标识展示与样式下拉选择行为。 */
describe('身份与样式', () => {
  /** 验证节点标识正确展示。 */
  it('把节点 id 亮出来', () => {
    expect(mountInspector(N1).find('[data-test="node-id"]').text()).toContain(
      'n1',
    )
  })

  /** 验证样式下拉按分栏分组且组标题不可选。 */
  it('样式下拉按分栏分组，组标题选不中', () => {
    const options = optionsOf(mountInspector(N1), 'node-style')
    const headers = options.filter((option) => option.disabled === true)

    expect(headers.length).toBeGreaterThan(1)
    expect(headers.map((header) => header.label)).toContain('热源')
  })

  /** 验证分组标题位于各自分组之前。 */
  it('组标题排在它那一组的前头', () => {
    const options = optionsOf(mountInspector(N1), 'node-style')
    const first = options[0]

    expect(first?.disabled).toBe(true)
  })

  /** 验证样式下拉包含全部预置样式。 */
  it('预置库里的样式一个不少', () => {
    const values = optionsOf(mountInspector(N1), 'node-style').map(
      (option) => option.value,
    )

    for (const style of TWIN_2D_BUILTIN_NODE_STYLES) {
      expect(values).toContain(style.id)
    }
  })

  /** 验证同 id 样式以文档定义为准且不重复出现。 */
  it('同 id 的样式以文档那一份为准，且只出现一次', () => {
    const options = optionsOf(mountInspector(N1), 'node-style').filter(
      (option) => option.value === 'circuit-resistor',
    )

    expect(options).toEqual([
      { value: 'circuit-resistor', label: '改过名的电阻' },
    ])
  })

  /** 验证编辑样式按钮抛送样式标识且悬空时禁用。 */
  it('点样式旁的编辑样式键把当前 styleId 抛给工作台，样式悬空时禁用', async () => {
    const valid = mountInspector(N1)
    await valid.get('[data-test="node-edit-style"]').trigger('click')
    expect(valid.emitted('editStyle')).toEqual([['circuit-resistor']])

    const dangling = mountInspector(nodeOf('n2'))
    expect(
      dangling.get('[data-test="node-edit-style"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证未登记分栏名直接作为组标题显示。 */
  it('没登记的分栏名原样当组标题', () => {
    const config = normalizeTwin2dConfig({
      version: 1,
      canvas: { width: 800, height: 600, grid: 20 },
      styles: [{ id: 'mine', name: '自建件', category: '工艺' }],
      nodes: [{ id: 'n1', styleId: 'mine' }],
    })
    const labels = optionsOf(
      mountInspector(nodeOf('n1', config), config),
      'node-style',
    )
      .filter((option) => option.disabled === true)
      .map((header) => header.label)

    expect(labels).toContain('工艺')
  })

  /** 验证未分栏的自建样式归入未分类分组。 */
  it('没分栏的自建样式归「未分类」，与调色板同名', () => {
    const labels = optionsOf(mountInspector(N1), 'node-style')
      .filter((option) => option.disabled === true)
      .map((header) => header.label)

    expect(labels).toContain('未分类')
  })

  /** 验证切换样式提交单步变更。 */
  it('换样式落成一步一帧', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-style').vm.$emit(
      'update:modelValue',
      'circuit-ground',
    )

    expect(changedNode(wrapper).styleId).toBe('circuit-ground')
  })

  /** 验证重选当前样式不提交变更。 */
  it('重选当前这一个不写回', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-style').vm.$emit(
      'update:modelValue',
      'circuit-resistor',
    )

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证选择组标题值不写回。 */
  it('组标题那一行的取值不写回', () => {
    const wrapper = mountInspector(N1)
    const header = optionsOf(wrapper, 'node-style').find(
      (option) => option.disabled === true,
    )

    selectBy(wrapper, 'node-style').vm.$emit(
      'update:modelValue',
      header?.value ?? '',
    )

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证样式不存在时显示悬空提示。 */
  it('样式悬空时明说图上画不出它', () => {
    const wrapper = mountInspector(nodeOf('n2'))

    expect(wrapper.text()).toContain('不存在')
  })

  /** 验证样式存在时不显示悬空提示。 */
  it('样式在册时不报那一句', () => {
    expect(mountInspector(N1).text()).not.toContain('不存在')
  })

  /** 验证编辑不存在于配置的节点时不抛出写回事件。 */
  it('节点不在这份配置里就一个字都不写', () => {
    const wrapper = mountInspector({ ...N1, id: 'gone' })

    selectBy(wrapper, 'node-style').vm.$emit(
      'update:modelValue',
      'circuit-ground',
    )

    expect(wrapper.emitted('change')).toBeUndefined()
    expect(wrapper.emitted('merge')).toBeUndefined()
  })
})

/** 验证显示名、位置与位姿尺寸字段行为。 */
describe('显示名与位姿', () => {
  /** 验证输入显示名走合并通道并携带节点标识。 */
  it('显示名逐键写入并成一帧，键钉在这个节点这一格上', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('input[data-test="node-label"]').setValue('电阻 R1')

    const [config, key] = lastMerge(wrapper)
    expect(nodeOf('n1', config).label).toBe('电阻 R1')
    expect(key).toBe('node:n1:label')
  })

  /** 验证切换节点后显示名合并键随之变更。 */
  it('换个节点改名，合并键跟着换', async () => {
    const wrapper = mountInspector(nodeOf('n2'))

    await wrapper.find('input[data-test="node-label"]').setValue('接地')

    expect(lastMerge(wrapper)[1]).toBe('node:n2:label')
  })

  /** 验证显示名保留首尾空白不裁剪。 */
  it('显示名不 trim', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('input[data-test="node-label"]').setValue('电阻 ')

    expect(nodeOf('n1', lastMerge(wrapper)[0]).label).toBe('电阻 ')
  })

  /** 验证根节点失焦触发合并段结束。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="node-inspector"]').trigger('focusout')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })

  /** 验证显示名位置下拉包含全部预设位置。 */
  it('显示名位置六档一档不少', () => {
    const values = optionsOf(mountInspector(N1), 'node-label-pos').map(
      (option) => option.value,
    )

    expect(values).toEqual([...TWIN_2D_LABEL_POSITIONS])
  })

  /** 验证切换显示名位置提交单步变更。 */
  it('换显示名位置落成一步一帧', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-label-pos').vm.$emit('update:modelValue', 'inside')

    expect(changedNode(wrapper).labelPos).toBe('inside')
  })

  /** 验证重选当前位置与无效位置不写回。 */
  it('重选当前这一档与认不出的档位都不写回', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-label-pos').vm.$emit('update:modelValue', 'bottom')
    selectBy(wrapper, 'node-label-pos').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证各几何字段修改共用同一合并段键。 */
  it.each([
    ['node-x', 'x', 120],
    ['node-y', 'y', 90],
    ['node-w', 'w', 64],
    ['node-h', 'h', 48],
  ] as const)('位姿的 %s 一格写回并成同一段', async (test, field, value) => {
    const wrapper = mountInspector(N1)

    await wrapper.find(`input[data-test="${test}"]`).setValue(String(value))

    const [config, key] = lastMerge(wrapper)
    expect(nodeOf('n1', config)[field]).toBe(value)
    expect(key).toBe('node:n1:geometry')
  })

  /** 验证清空各几何字段按 0 写回。 */
  it.each([
    ['node-x', 'x'],
    ['node-y', 'y'],
    ['node-w', 'w'],
    ['node-h', 'h'],
  ] as const)('位姿的 %s 清空按 0 处理', async (test, field) => {
    const wrapper = mountInspector({ ...N1, x: 5, y: 5, w: 5, h: 5 })

    await wrapper.find(`input[data-test="${test}"]`).setValue('')

    expect(nodeOf('n1', lastMerge(wrapper)[0])[field]).toBe(0)
  })
})

/** 验证旋转、翻转、静态状态与强调色行为。 */
describe('朝向与状态', () => {
  /** 验证全部旋转角度按钮均已渲染。 */
  it('旋转四档一档不少', () => {
    const wrapper = mountInspector(N1)

    for (const deg of TWIN_2D_NODE_ROTATIONS) {
      expect(wrapper.find(`[data-test="node-rotate-${deg}"]`).exists()).toBe(
        true,
      )
    }
  })

  /** 验证当前旋转角度按钮标记按下态。 */
  it('当前那一档按下去', () => {
    const wrapper = mountInspector({ ...N1, rotate: 180 })

    expect(
      wrapper.find('[data-test="node-rotate-180"]').attributes('aria-pressed'),
    ).toBe('true')
  })

  /** 验证点击旋转角度按钮提交单步变更。 */
  it('点一档落成一步一帧', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="node-rotate-270"]').trigger('click')

    expect(changedNode(wrapper).rotate).toBe(270)
  })

  /** 验证点击当前旋转角度按钮不写回。 */
  it('点当前那一档不写回', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="node-rotate-0"]').trigger('click')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证水平与垂直翻转分别提交单步变更。 */
  it('两向翻转各自落成一步一帧', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="node-flip-x"] input').setValue(true)
    expect(changedNode(wrapper).flipX).toBe(true)

    await wrapper.find('[data-test="node-flip-y"] input').setValue(true)
    expect(changedNode(wrapper).flipY).toBe(true)
  })

  /** 验证静态状态下拉包含按样式及全部状态值。 */
  it('静态状态四档加一档「按样式」', () => {
    const values = optionsOf(mountInspector(N1), 'node-status').map(
      (option) => option.value,
    )

    expect(values).toEqual(['', ...TWIN_2D_STATUSES])
  })

  /** 验证切换静态状态提交单步变更。 */
  it('换静态状态落成一步一帧', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-status').vm.$emit('update:modelValue', 'alarm')

    expect(changedNode(wrapper).status).toBe('alarm')
  })

  /** 验证无效静态状态值归一化为空串。 */
  it('认不出的状态一律当「按样式」', () => {
    const wrapper = mountInspector({ ...N1, status: 'alarm' })

    selectBy(wrapper, 'node-status').vm.$emit('update:modelValue', 'nope')

    expect(changedNode(wrapper).status).toBe('')
  })

  /** 验证重选当前静态状态不写回。 */
  it('重选当前这一档不写回', () => {
    const wrapper = mountInspector(N1)

    selectBy(wrapper, 'node-status').vm.$emit('update:modelValue', '')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证修改强调色通过合并事件写回。 */
  it('强调色逐键写入并成一帧', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('.dt-t2-color input[type="text"]').setValue('tomato')

    const [config, key] = lastMerge(wrapper)
    expect(nodeOf('n1', config).accent).toBe('tomato')
    expect(key).toBe('node:n1:accent')
  })
})

/** 验证标签、传感器、引脚与图元覆盖子列表的事件分派。 */
describe('分派给四段列表', () => {
  /** 验证标签列表写入落到节点 tags 字段。 */
  it('标签那一段的写入落到节点的 tags 上', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="tag-remove-subtype"]').trigger('click')

    expect(changedNode(wrapper).tags).toEqual({})
  })

  /** 验证标签逐键输入合并键携带节点标识。 */
  it('标签那一段的逐键输入带上节点 id 后并成一帧', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('input[data-test="tag-value-subtype"]').setValue('steam')

    const [config, key] = lastMerge(wrapper)
    expect(nodeOf('n1', config).tags).toEqual({ subtype: 'steam' })
    expect(key).toBe('node:n1:tag:subtype')
  })

  /** 验证传感器开关写入同步更新节点 layers 与 slots。 */
  it('传感器那一段的写入同时落到 layers 与 slots 上', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="sensor-toggle-TT"] input').setValue(true)

    const node = changedNode(wrapper)
    expect(node.layers.map((prim) => prim.id)).toEqual(['sensor-tt-pill'])
    expect(node.slots.map((slot) => slot.key)).toEqual(['temperature_c'])
  })

  /** 验证引脚列表写入落到节点 ports 字段。 */
  it('引脚那一段的写入落到节点的 ports 上', async () => {
    const wrapper = mountInspector(N1)

    await wrapper.find('[data-test="port-add"]').trigger('click')

    expect(changedNode(wrapper).ports).toHaveLength(1)
  })

  /** 验证样式在册时引脚列表获得样式引脚。 */
  it('引脚那一段拿得到样式里的引脚', () => {
    const wrapper = mountInspector(N1)

    expect(wrapper.find('[data-test="port-override"]').exists()).toBe(true)
  })

  /** 验证样式悬空时引脚与图元覆盖列表接收空集合。 */
  it('样式悬空时引脚与图元覆盖两段都拿到空表', () => {
    const wrapper = mountInspector(nodeOf('n2'))

    expect(wrapper.find('[data-test="port-override"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="patch-add"]').exists()).toBe(false)
  })

  /** 验证图元覆盖列表写入落到节点 patch 字段。 */
  it('图元覆盖那一段的写入落到节点的 patch 上', () => {
    const wrapper = mountInspector(N1)
    const target = optionsOf(wrapper, 'patch-add')[0]?.value ?? ''

    selectBy(wrapper, 'patch-add').vm.$emit('update:modelValue', target)

    expect(Object.keys(changedNode(wrapper).patch)).toEqual([target])
  })
})
